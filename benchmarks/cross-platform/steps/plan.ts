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
  secretPool,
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
  /** "bounded" when the provider fixes or caps the price per unit; "estimate" when one unit can cost more. */
  costBasis: UnitCostBound["basis"];
  /** Hard USD ceiling for every planned call, when one is known; null when only an estimate exists. */
  upperBoundUsd: number | null;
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
    maxCreditsByProvider: Readonly<Partial<Record<ProviderId, number>>>;
    maxTotalUsd: number;
  }>;
}>;

export type UnitCostBound = Readonly<{
  /** USD reserved before one unit is sent; 0 for contenders billed only in credits. */
  usd: number;
  /** Provider credits reserved before one unit is sent; null when the contender bills only in USD. */
  credits: number | null;
  basis: "bounded" | "estimate";
}>;

const CONTEXT_USD_PER_CREDIT = 0.002;
/** Typical routed Treg mix per entity; individual lookups can cost more. */
export const TREG_AVERAGE_USD_PER_ENTITY = 0.04;
/** Most routed hops one Treg lookup makes (for example search, enrich, then an X profile). */
export const TREG_MAX_HOPS = 3;

/**
 * Per-unit admission cost for one contender under the current configuration.
 * The plan's approval template and the live spend guard both use this, so an
 * approval built from the plan covers the run the guard admits.
 */
export function unitCostBound(
  providerId: ProviderId,
  config: CrossPlatformConfig,
  kind: "person" | "company"
): UnitCostBound {
  switch (providerId) {
    case "happenstance":
      return { usd: 0, credits: 1, basis: "estimate" };
    case "sixtyfour":
      return {
        usd: config.sixtyfourTier === "micro" ? 0.09 : 0.3,
        credits: null,
        basis: "estimate",
      };
    case "context": {
      const answersCredits = config.contextMode === "ultra" ? 100 : 10;
      // A hybrid person that misses people/enrich (0 credits) falls through to
      // web/answers, so budget the dearer of the two reachable branches.
      const credits =
        kind === "person" && config.contextStrategy === "hybrid"
          ? Math.max(20, answersCredits)
          : answersCredits;
      return {
        usd: Number((credits * CONTEXT_USD_PER_CREDIT).toFixed(6)),
        credits,
        basis: "estimate",
      };
    }
    case "exa":
      return { usd: 0.015, credits: null, basis: "estimate" };
    case "firecrawl":
      return config.firecrawlMode === "search"
        ? { usd: 0, credits: 2, basis: "estimate" }
        : { usd: 0, credits: config.firecrawlMaxCredits, basis: "bounded" };
    case "parallel":
      return {
        usd: config.parallelProcessor === "base" ? 0.01 : 0.025,
        credits: null,
        basis: "bounded",
      };
    case "treg":
      return {
        usd: TREG_AVERAGE_USD_PER_ENTITY,
        credits: null,
        basis: "estimate",
      };
    case "monid":
      return { usd: 0.09, credits: null, basis: "estimate" };
  }
}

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

  // Happenstance (free GET /v1/usage), summed over every configured key
  const hsKeys = secretPool(secrets, "HAPPENSTANCE_API_KEY");
  if (hsKeys.length === 0) {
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
    let total = 0;
    const failed: string[] = [];
    for (const key of hsKeys) {
      const res = await safeGetJson(
        transport,
        "plan.happenstance.usage",
        "https://api.happenstance.ai/v1/usage",
        { authorization: `Bearer ${key}` }
      );
      const credits =
        res && res.status === 200 && res.body
          ? asFiniteNumber(res.body.balance_credits)
          : null;
      if (credits === null) failed.push(`HTTP ${res?.status ?? "err"}`);
      else total += credits;
    }
    const ok = failed.length === 0;
    const keysLabel = hsKeys.length > 1 ? ` across ${hsKeys.length} keys` : "";
    results.push({
      accountKey: "happenstance",
      keySet: true,
      keyFingerprint: keyFingerprint(hsKeys[0]),
      unit: "credits",
      available: ok ? total : null,
      status: ok ? "ok" : "error",
      note: ok
        ? `${total} research credits remaining${keysLabel}`
        : `Usage check failed on ${failed.length} of ${hsKeys.length} keys (${failed.join(", ")}).`,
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

  // Firecrawl (free GET /v2/team/credit-usage), summed over every configured key
  const fcKeys = secretPool(secrets, "FIRECRAWL_API_KEY");
  if (fcKeys.length === 0) {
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
    let total = 0;
    const failed: string[] = [];
    for (const key of fcKeys) {
      const res = await safeGetJson(
        transport,
        "plan.firecrawl.usage",
        "https://api.firecrawl.dev/v2/team/credit-usage",
        { authorization: `Bearer ${key}` }
      );
      const data = asRecord(res?.body?.data);
      const credits =
        res && res.status === 200 && data
          ? asFiniteNumber(data.remainingCredits)
          : null;
      if (credits === null) failed.push(`HTTP ${res?.status ?? "err"}`);
      else total += credits;
    }
    const ok = failed.length === 0;
    const keysLabel = fcKeys.length > 1 ? ` across ${fcKeys.length} keys` : "";
    results.push({
      accountKey: "firecrawl",
      keySet: true,
      keyFingerprint: keyFingerprint(fcKeys[0]),
      unit: "credits",
      available: ok ? total : null,
      status: ok ? "ok" : "error",
      note: ok
        ? `${total} credits remaining${keysLabel}`
        : `Credit usage check failed on ${failed.length} of ${fcKeys.length} keys (${failed.join(", ")}).`,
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

  const balances =
    options.readLiveBalances === false
      ? []
      : await readAllBalances(secrets, transport);
  const balanceByAccount = new Map(balances.map((b) => [b.accountKey, b]));

  const contenders: ContenderPlanLine[] = [];
  const globalWarnings: string[] = [];
  const maxUsdByProvider: Partial<Record<ProviderId, number>> = {};
  const maxCreditsByProvider: Partial<Record<ProviderId, number>> = {};

  for (const contenderId of PROVIDER_IDS) {
    const spec = CONTENDER_CATALOG[contenderId];
    const personCalls = spec.tracks.person.supported ? personCount : 0;
    const companyCalls = spec.tracks.company.supported ? companyCount : 0;
    const totalCalls = personCalls + companyCalls;

    const personBound = unitCostBound(contenderId, config, "person");
    const companyBound = unitCostBound(contenderId, config, "company");
    const billsUsd = personBound.usd > 0 || companyBound.usd > 0;
    const billsCredits =
      personBound.credits !== null || companyBound.credits !== null;
    const worstUsd: number | null = billsUsd
      ? Number(
          (
            personCalls * personBound.usd +
            companyCalls * companyBound.usd
          ).toFixed(4)
        )
      : null;
    const worstCredits: number | null = billsCredits
      ? personCalls * (personBound.credits ?? 0) +
        companyCalls * (companyBound.credits ?? 0)
      : null;
    const costBasis = personBound.basis;
    let upperBoundUsd: number | null =
      costBasis === "bounded" ? worstUsd : null;
    let pricingBasis = "";
    let sufficient: boolean | null = null;
    let warning: string | null = null;

    if (contenderId === "happenstance") {
      pricingBasis = "1 credit per completed person run (companies N/A)";
      const bal = balanceByAccount.get("happenstance");
      if (
        worstCredits !== null &&
        bal?.available !== null &&
        bal?.available !== undefined
      ) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          warning = `Insufficient Happenstance credits: ${bal.available} available vs ${worstCredits} needed for ${options.step}.`;
        }
      }
    } else if (contenderId === "sixtyfour") {
      pricingBasis = `$${personBound.usd.toFixed(2)}/call on Treg (${config.sixtyfourTier} tier)`;
    } else if (contenderId === "context") {
      const answersCr = config.contextMode === "ultra" ? 100 : 10;
      pricingBasis =
        config.contextStrategy === "hybrid"
          ? `hybrid: people/enrich (20 cr matched) or web/answers (${config.contextMode} ${answersCr} cr); ${personBound.credits} cr/person worst, ${companyBound.credits} cr/company, $0.002/credit`
          : `answers-only: web/answers ${config.contextMode} (${answersCr} cr/call), $0.002/credit`;
      const bal = balanceByAccount.get("context");
      if (
        worstCredits !== null &&
        bal?.available !== null &&
        bal?.available !== undefined
      ) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          const answersOnlyCredits = totalCalls * answersCr;
          warning = `Context worst-case ${worstCredits} credits exceeds ${bal.available} available.${config.contextStrategy === "hybrid" && config.contextMode === "fast" && answersOnlyCredits <= bal.available ? ` Set CROSS_CONTEXT_STRATEGY=answers (${answersOnlyCredits} <= ${bal.available}) or add credits.` : ""}`;
        }
      }
    } else if (contenderId === "exa") {
      pricingBasis = "~$0.015/req for type=deep + outputSchema";
    } else if (contenderId === "firecrawl") {
      pricingBasis =
        config.firecrawlMode === "search"
          ? "2 credits/search"
          : `up to ${config.firecrawlMaxCredits} credits/run via /v2/agent maxCredits cap`;
      const bal = balanceByAccount.get("firecrawl");
      if (
        worstCredits !== null &&
        bal?.available !== null &&
        bal?.available !== undefined
      ) {
        sufficient = bal.available >= worstCredits;
        if (!sufficient) {
          warning = `Firecrawl worst-case ${worstCredits} credits exceeds ${bal.available} remaining.`;
        }
      }
    } else if (contenderId === "parallel") {
      pricingBasis = `$${personBound.usd.toFixed(3)}/run on processor=${config.parallelProcessor}`;
    } else if (contenderId === "treg") {
      // The average drives the approval template; the hop cap gives the ceiling.
      upperBoundUsd = Number(
        (totalCalls * TREG_MAX_HOPS * config.tregRouteMaxCostUsd).toFixed(4)
      );
      pricingBasis = `Treg routed mix (~$${TREG_AVERAGE_USD_PER_ENTITY.toFixed(2)}/entity average; ceiling ${TREG_MAX_HOPS} hops x X-Treg-Route-Max-Cost $${config.tregRouteMaxCostUsd.toFixed(2)} = $${upperBoundUsd.toFixed(2)} total)`;
    } else if (contenderId === "monid") {
      // Orbit partial (~$0.07/hit) + datalegion/crawl4ai/search1api (~$0.02).
      pricingBasis =
        "Monid native routes (orbit ~$0.07 + datalegion $0.01 + search1api $0.001)";
      const bal = balanceByAccount.get("monid");
      if (
        worstUsd !== null &&
        bal?.available !== null &&
        bal?.available !== undefined
      ) {
        sufficient = bal.available >= worstUsd;
      }
    }

    // Shared Treg USD balance check covering sixtyfour + treg combined.
    if (worstUsd !== null) {
      maxUsdByProvider[contenderId] = Number((worstUsd * 1.25).toFixed(2));
    }
    if (worstCredits !== null) {
      maxCreditsByProvider[contenderId] = Math.ceil(worstCredits * 1.25);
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
      costBasis,
      upperBoundUsd,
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
    } else {
      const tregCeiling =
        contenders.find((c) => c.contenderId === "treg")?.upperBoundUsd ?? 0;
      const sixtyfourEst =
        contenders.find((c) => c.contenderId === "sixtyfour")
          ?.estimatedWorstUsd ?? 0;
      if (tregBal.available < tregCeiling + sixtyfourEst) {
        globalWarnings.push(
          `Shared Treg balance $${tregBal.available.toFixed(2)} covers the Sixtyfour+Treg estimate but not the Treg hop ceiling ($${(tregCeiling + sixtyfourEst).toFixed(2)}); the per-provider approval caps stop the run first.`
        );
      }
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
      maxCreditsByProvider,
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
        ? `$${c.estimatedWorstUsd.toFixed(2)}${c.costBasis === "estimate" ? " (estimate)" : ""}`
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
  const estimated = plan.contenders
    .filter((c) => c.costBasis === "estimate")
    .map((c) => c.contenderId);
  if (estimated.length > 0) {
    lines.push(
      `Estimated (not provider-capped) per-unit costs: ${estimated.join(", ")}. The live guard admits each unit on this estimate, so a unit can cost more than it reserved and their caps are targets, not hard limits.`
    );
  }
  if (plan.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const w of plan.warnings) lines.push(`  ! ${w}`);
  }
  return lines.join("\n");
}
