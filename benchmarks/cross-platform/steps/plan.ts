import type { Transport } from "../../core/calls/http";
import { liveTransport } from "../../core/calls/http";
import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { keyFingerprint } from "../../core/execution/spend";
import { tregAccount } from "../../core/steps/balances";
import { CONTENDER_CATALOG } from "../providers/catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  loadBenchmarkSecrets,
  readCrossPlatformConfig,
  type CrossPlatformConfig,
} from "../providers/outcome";
import { loadFrozenDataset, type FreezeStep } from "../setup/freeze";
import { PROVIDER_IDS, type ProviderId } from "../setup/schema";

export type ProviderBalanceCheck = Readonly<{
  accountKey: string;
  keySet: boolean;
  keyFingerprint: string | null;
  unit: "usd" | "credits" | "unknown";
  available: number | null;
  status: "ok" | "missing_key" | "unsupported" | "error";
  note: string;
}>;

export type ContenderPlanLine = Readonly<{
  contenderId: ProviderId;
  displayName: string;
  category: string;
  personCalls: number;
  companyCalls: number;
  totalCalls: number;
  estimatedWorstCredits: number | null;
  estimatedWorstUsd: number | null;
  pricingBasis: string;
  sufficient: boolean | null;
  warning: string | null;
}>;

export type CrossPlatformPlan = Readonly<{
  step: FreezeStep;
  generatedAt: string;
  datasetDigest: string;
  entityCount: number;
  personCount: number;
  companyCount: number;
  config: CrossPlatformConfig;
  balances: readonly ProviderBalanceCheck[];
  contenders: readonly ContenderPlanLine[];
  totalEstimatedWorstUsd: number;
  warnings: readonly string[];
  approvalRequiredTemplate: Readonly<{
    step: FreezeStep;
    approvedAt: string;
    maxUsdByProvider: Readonly<Partial<Record<ProviderId, number>>>;
    maxTotalUsd: number;
  }>;
}>;

async function safeGetJson(
  transport: Transport,
  step: string,
  url: string,
  secretHeaders: Readonly<Record<string, string>>
): Promise<{ status: number; body: Record<string, unknown> | null } | null> {
  try {
    const ex = await transport({
      step,
      method: "GET",
      url,
      secretHeaders,
      timeoutMs: 15_000,
    });
    const status = ex.response.status;
    // A balance in an error response is not a reading; report the failed check.
    const ok = status >= 200 && status < 300;
    return { status, body: ok ? asRecord(ex.response.body) : null };
  } catch {
    return null;
  }
}

async function readAllBalances(
  secrets: Readonly<Record<string, string>>,
  transport: Transport
): Promise<ProviderBalanceCheck[]> {
  const results: ProviderBalanceCheck[] = [];
  const checkKey = (envVar: string) => {
    const val = secrets[envVar]?.trim();
    return {
      keySet: Boolean(val),
      val: val ?? "",
      fp: val ? keyFingerprint(val) : null,
    };
  };

  // Happenstance (free GET /v1/usage)
  const hs = checkKey("HAPPENSTANCE_API_KEY");
  if (!hs.keySet) {
    results.push({
      accountKey: "happenstance",
      keySet: false,
      keyFingerprint: null,
      unit: "credits",
      available: null,
      status: "missing_key",
      note: "HAPPENSTANCE_API_KEY missing.",
    });
  } else {
    const res = await safeGetJson(
      transport,
      "plan.happenstance.usage",
      "https://api.happenstance.ai/v1/usage",
      { authorization: `Bearer ${hs.val}` }
    );
    const credits = res?.body ? asFiniteNumber(res.body.balance_credits) : null;
    results.push({
      accountKey: "happenstance",
      keySet: true,
      keyFingerprint: hs.fp,
      unit: "credits",
      available: credits,
      status: res && res.status === 200 && credits !== null ? "ok" : "error",
      note:
        credits !== null
          ? `${credits} research credits remaining`
          : `Usage check failed (HTTP ${res?.status ?? "err"}).`,
    });
  }

  // Treg (shared by treg & sixtyfour via tregAccount)
  const tr = checkKey("TREG_TOKEN");
  if (!tr.keySet) {
    results.push({
      accountKey: "treg",
      keySet: false,
      keyFingerprint: null,
      unit: "usd",
      available: null,
      status: "missing_key",
      note: "TREG_TOKEN missing (needed for both Treg Router and Sixtyfour).",
    });
  } else {
    try {
      const reading = await tregAccount(tr.val, transport).read();
      results.push({
        accountKey: "treg",
        keySet: true,
        keyFingerprint: tr.fp,
        unit: "usd",
        available: reading.available,
        status: "ok",
        note: `$${reading.available.toFixed(2)} USD available (covers Sixtyfour + Treg Router)`,
      });
    } catch (error) {
      results.push({
        accountKey: "treg",
        keySet: true,
        keyFingerprint: tr.fp,
        unit: "usd",
        available: null,
        status: "error",
        note:
          error instanceof Error ? error.message : "Treg balance read failed.",
      });
    }
  }

  // Context.dev (free GET /v1/org/usage)
  const ctx = checkKey("CONTEXT_DEV_API_KEY");
  if (!ctx.keySet) {
    results.push({
      accountKey: "context",
      keySet: false,
      keyFingerprint: null,
      unit: "credits",
      available: null,
      status: "missing_key",
      note: "CONTEXT_DEV_API_KEY missing.",
    });
  } else {
    const res = await safeGetJson(
      transport,
      "plan.context.usage",
      "https://api.context.dev/v1/org/usage",
      { authorization: `Bearer ${ctx.val}` }
    );
    const credits = res?.body
      ? asFiniteNumber(res.body.credits_remaining)
      : null;
    const planName = asString(asRecord(res?.body?.plan)?.name);
    results.push({
      accountKey: "context",
      keySet: true,
      keyFingerprint: ctx.fp,
      unit: "credits",
      available: credits,
      status: res && res.status === 200 && credits !== null ? "ok" : "error",
      note:
        credits !== null
          ? `${credits} credits remaining (${planName ?? "active"} plan)`
          : `Usage check failed (HTTP ${res?.status ?? "err"}).`,
    });
  }

  // Firecrawl (free GET /v2/team/credit-usage)
  const fc = checkKey("FIRECRAWL_API_KEY");
  if (!fc.keySet) {
    results.push({
      accountKey: "firecrawl",
      keySet: false,
      keyFingerprint: null,
      unit: "credits",
      available: null,
      status: "missing_key",
      note: "FIRECRAWL_API_KEY missing.",
    });
  } else {
    const res = await safeGetJson(
      transport,
      "plan.firecrawl.usage",
      "https://api.firecrawl.dev/v2/team/credit-usage",
      { authorization: `Bearer ${fc.val}` }
    );
    const data = asRecord(res?.body?.data);
    const credits = data ? asFiniteNumber(data.remainingCredits) : null;
    results.push({
      accountKey: "firecrawl",
      keySet: true,
      keyFingerprint: fc.fp,
      unit: "credits",
      available: credits,
      status: res && res.status === 200 && credits !== null ? "ok" : "error",
      note:
        credits !== null
          ? `${credits} credits remaining`
          : `Credit usage check failed (HTTP ${res?.status ?? "err"}).`,
    });
  }

  // Monid (free GET /v1/wallet/balance)
  const mo = checkKey("MONID_API_KEY");
  if (!mo.keySet) {
    results.push({
      accountKey: "monid",
      keySet: false,
      keyFingerprint: null,
      unit: "usd",
      available: null,
      status: "missing_key",
      note: "MONID_API_KEY missing.",
    });
  } else {
    const res = await safeGetJson(
      transport,
      "plan.monid.balance",
      "https://api.monid.ai/v1/wallet/balance",
      { authorization: `Bearer ${mo.val}` }
    );
    const balanceRec = asRecord(res?.body?.balance);
    const usd = res?.body
      ? asFiniteNumber(
          balanceRec?.value ??
            balanceRec?.amount ??
            res.body.balance ??
            res.body.available ??
            res.body.amount ??
            res.body.balanceUsd
        )
      : null;
    results.push({
      accountKey: "monid",
      keySet: true,
      keyFingerprint: mo.fp,
      unit: "usd",
      available: usd,
      status: res && res.status === 200 && usd !== null ? "ok" : "error",
      note:
        usd !== null
          ? `$${usd.toFixed(2)} USD wallet balance`
          : `Wallet check failed (HTTP ${res?.status ?? "err"}).`,
    });
  }

  // Exa & Parallel (no public wallet balance GET; verify keys present)
  for (const [accountKey, envVar, label] of [
    ["exa", "EXA_API_KEY", "Exa"],
    ["parallel", "PARALLEL_API_KEY", "Parallel.ai"],
  ] as const) {
    const k = checkKey(envVar);
    results.push({
      accountKey,
      keySet: k.keySet,
      keyFingerprint: k.fp,
      unit: "unknown",
      available: null,
      status: k.keySet ? "unsupported" : "missing_key",
      note: k.keySet
        ? `${label} API key present; provider has no free wallet-balance GET endpoint.`
        : `${envVar} missing.`,
    });
  }

  return results;
}

export async function buildCrossPlatformPlan(
  repositoryRoot: string,
  options: Readonly<{
    step: FreezeStep;
    secrets?: Readonly<Record<string, string>>;
    transport?: Transport;
    config?: CrossPlatformConfig;
    readLiveBalances?: boolean;
  }>
): Promise<CrossPlatformPlan> {
  const dataset = await loadFrozenDataset(repositoryRoot, options.step);
  const secrets =
    options.secrets ?? (await loadBenchmarkSecrets(repositoryRoot));
  const config = options.config ?? readCrossPlatformConfig(process.env);
  const transport = options.transport ?? liveTransport();

  const personCount = dataset.entities.filter(
    (e) => e.kind === "person"
  ).length;
  const companyCount = dataset.entities.filter(
    (e) => e.kind === "company"
  ).length;
  const emailEligiblePeople = dataset.entities.filter(
    (e) => e.kind === "person"
  ).length;

  const balances =
    options.readLiveBalances === false
      ? []
      : await readAllBalances(secrets, transport);
  const balanceByAccount = new Map(balances.map((b) => [b.accountKey, b]));

  const contenders: ContenderPlanLine[] = [];
  const globalWarnings: string[] = [];
  const maxUsdByProvider: Partial<Record<ProviderId, number>> = {};

  for (const contenderId of PROVIDER_IDS) {
    const spec = CONTENDER_CATALOG[contenderId];
    const personCalls = spec.tracks.person.supported ? personCount : 0;
    const companyCalls = spec.tracks.company.supported ? companyCount : 0;
    const totalCalls = personCalls + companyCalls;

    let worstCredits: number | null = null;
    let worstUsd: number | null = null;
    let pricingBasis = "";
    let sufficient: boolean | null = null;
    let warning: string | null = null;

    if (contenderId === "happenstance") {
      worstCredits = personCalls * 1;
      worstUsd = null;
      pricingBasis = "1 credit per completed person run (companies N/A)";
      const bal = balanceByAccount.get("happenstance");
      if (bal?.available !== null && bal?.available !== undefined) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          warning = `Insufficient Happenstance credits: ${bal.available} available vs ${worstCredits} needed for ${options.step}.`;
        }
      }
    } else if (contenderId === "sixtyfour") {
      const rate = config.sixtyfourTier === "micro" ? 0.09 : 0.3;
      worstUsd = Number((totalCalls * rate).toFixed(4));
      pricingBasis = `$${rate.toFixed(2)}/call on Treg (${config.sixtyfourTier} tier)`;
    } else if (contenderId === "context") {
      const answersCr = config.contextMode === "ultra" ? 100 : 10;
      if (config.contextStrategy === "hybrid") {
        // Worst case: every person hits 20-cr enrich OR falls back to answers, and every company uses answers.
        worstCredits = emailEligiblePeople * 20 + companyCalls * answersCr;
        pricingBasis = `hybrid: people/enrich (20 cr matched) or web/answers (${config.contextMode} ${answersCr} cr), $0.002/credit`;
      } else {
        worstCredits = totalCalls * answersCr;
        pricingBasis = `answers-only: web/answers ${config.contextMode} (${answersCr} cr/call), $0.002/credit`;
      }
      worstUsd = Number((worstCredits * 0.002).toFixed(4));
      const bal = balanceByAccount.get("context");
      if (bal?.available !== null && bal?.available !== undefined) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          const answersOnlyCredits = totalCalls * answersCr;
          warning = `Context worst-case ${worstCredits} credits exceeds ${bal.available} available.${config.contextStrategy === "hybrid" && config.contextMode === "fast" && answersOnlyCredits <= bal.available ? ` Set CROSS_CONTEXT_STRATEGY=answers (${answersOnlyCredits} <= ${bal.available}) or add credits.` : ""}`;
        }
      }
    } else if (contenderId === "exa") {
      worstUsd = Number((totalCalls * 0.015).toFixed(4));
      pricingBasis = "~$0.015/req for type=deep + outputSchema";
    } else if (contenderId === "firecrawl") {
      const perCallCr =
        config.firecrawlMode === "search" ? 2 : config.firecrawlMaxCredits;
      worstCredits = totalCalls * perCallCr;
      worstUsd = null;
      pricingBasis =
        config.firecrawlMode === "search"
          ? "2 credits/search"
          : `up to ${config.firecrawlMaxCredits} credits/run via /v2/agent maxCredits cap`;
      const bal = balanceByAccount.get("firecrawl");
      if (bal?.available !== null && bal?.available !== undefined) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          warning = `Firecrawl worst-case ${worstCredits} credits exceeds ${bal.available} remaining.`;
        }
      }
    } else if (contenderId === "parallel") {
      const rate = config.parallelProcessor === "base" ? 0.01 : 0.025;
      worstUsd = Number((totalCalls * rate).toFixed(4));
      pricingBasis = `$${rate.toFixed(3)}/run on processor=${config.parallelProcessor}`;
    } else if (contenderId === "treg") {
      // Expected multi-step mix ~$0.03/entity typical; hard ceiling bounded by maxRoute * up to 3 routed steps.
      const expectedPerCall = 0.04;
      worstUsd = Number((totalCalls * expectedPerCall).toFixed(4));
      pricingBasis = `Treg routed mix (~$${expectedPerCall.toFixed(2)}/entity avg; X-Treg-Route-Max-Cost=$${config.tregRouteMaxCostUsd.toFixed(2)}/hop)`;
    } else if (contenderId === "monid") {
      // Orbit partial (~$0.07/hit) + datalegion/crawl4ai/search1api (~$0.02).
      const estPerCall = 0.09;
      worstUsd = Number((totalCalls * estPerCall).toFixed(4));
      pricingBasis =
        "Monid native routes (orbit ~$0.07 + datalegion $0.01 + search1api $0.001)";
      const bal = balanceByAccount.get("monid");
      if (bal?.available !== null && bal?.available !== undefined) {
        sufficient = bal.available >= worstUsd;
      }
    }

    // Shared Treg USD balance check covering sixtyfour + treg combined.
    if (worstUsd !== null) {
      maxUsdByProvider[contenderId] = Number((worstUsd * 1.25).toFixed(2));
    }

    if (warning) globalWarnings.push(warning);
    contenders.push({
      contenderId,
      displayName: spec.displayName,
      category: spec.category,
      personCalls,
      companyCalls,
      totalCalls,
      estimatedWorstCredits: worstCredits,
      estimatedWorstUsd: worstUsd,
      pricingBasis,
      sufficient,
      warning,
    });
  }

  // Check shared Treg wallet coverage for sixtyfour + treg combined.
  const tregBal = balanceByAccount.get("treg");
  const combinedTregEst = contenders
    .filter((c) => c.contenderId === "sixtyfour" || c.contenderId === "treg")
    .reduce((sum, c) => sum + (c.estimatedWorstUsd ?? 0), 0);
  if (tregBal?.available !== null && tregBal?.available !== undefined) {
    if (tregBal.available < combinedTregEst) {
      globalWarnings.push(
        `Shared Treg balance $${tregBal.available.toFixed(2)} is below combined Sixtyfour+Treg estimate $${combinedTregEst.toFixed(2)}.`
      );
    }
  }

  for (const bal of balances) {
    if (!bal.keySet) {
      globalWarnings.push(bal.note);
    }
  }

  const totalEstimatedWorstUsd = Number(
    contenders
      .reduce((sum, line) => sum + (line.estimatedWorstUsd ?? 0), 0)
      .toFixed(4)
  );

  const plan: CrossPlatformPlan = {
    step: options.step,
    generatedAt: new Date().toISOString(),
    datasetDigest: dataset.digest,
    entityCount: dataset.entities.length,
    personCount,
    companyCount,
    config,
    balances,
    contenders,
    totalEstimatedWorstUsd,
    warnings: globalWarnings,
    approvalRequiredTemplate: {
      step: options.step,
      approvedAt: new Date().toISOString(),
      maxUsdByProvider,
      maxTotalUsd: Number((totalEstimatedWorstUsd * 1.35).toFixed(2)),
    },
  };

  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  await store.withLock(() =>
    store.writePrivate(
      `benchmarks/.local/cross-platform/plans/${options.step}-plan.json`,
      JSON.stringify(plan, null, 2)
    )
  );

  return plan;
}

export function formatCrossPlatformPlan(plan: CrossPlatformPlan): string {
  const lines: string[] = [
    `Cross-Platform Discovery Plan (${plan.step})`,
    `Dataset: ${plan.entityCount} entities (${plan.personCount} people, ${plan.companyCount} companies)`,
    `Digest: ${plan.datasetDigest}`,
    "",
    "Account Balances (read via free endpoints):",
  ];

  for (const bal of plan.balances) {
    const fp = bal.keyFingerprint ? ` [${bal.keyFingerprint}]` : "";
    lines.push(
      `  - ${bal.accountKey}${fp}: ${bal.status.toUpperCase()} - ${bal.note}`
    );
  }

  lines.push("", "Contender Cost & Credit Estimate:");
  for (const c of plan.contenders) {
    const cr =
      c.estimatedWorstCredits !== null
        ? `${c.estimatedWorstCredits} cr`
        : "n/a cr";
    const usd =
      c.estimatedWorstUsd !== null
        ? `$${c.estimatedWorstUsd.toFixed(2)}`
        : "credit-only";
    lines.push(
      `  - ${c.displayName} (${c.category}): ${c.totalCalls} calls (${c.personCalls}p/${c.companyCalls}c) | ${cr} | ${usd} | ${c.pricingBasis}`
    );
    if (c.warning) lines.push(`      WARNING: ${c.warning}`);
  }

  lines.push(
    "",
    `Total estimated USD across priced contenders: $${plan.totalEstimatedWorstUsd.toFixed(2)}`
  );
  if (plan.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of plan.warnings) lines.push(`  ! ${w}`);
  }
  return lines.join("\n");
}
