import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Transport } from "../../core/calls/http";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import { readCrossPlatformConfig } from "../../cross-platform/providers/outcome";
import { freezeCrossPlatformDataset } from "../../cross-platform/setup/freeze";
import {
  buildCrossPlatformPlan,
  unitCostBound,
} from "../../cross-platform/steps/plan";

// Synthetic keys and transports only; nothing here reaches a provider.
const SYNTHETIC_SECRETS = {
  HAPPENSTANCE_API_KEY: "syn-hs",
  TREG_TOKEN: "syn-tr",
  CONTEXT_DEV_API_KEY: "syn-ctx",
  EXA_API_KEY: "syn-exa",
  FIRECRAWL_API_KEY: "syn-fc",
  PARALLEL_API_KEY: "syn-pr",
  MONID_API_KEY: "syn-mo",
};

async function frozenSmoke(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const srcPath = join(root, "source.json");
  await writeFile(
    srcPath,
    JSON.stringify(buildSyntheticCrossPlatformEntities())
  );
  await freezeCrossPlatformDataset(root, {
    step: "smoke",
    seed: 172,
    sourcePath: srcPath,
  });
  return root;
}

test("balances in non-2xx responses are reported as failed checks, not readings", async (t) => {
  const root = await frozenSmoke(t);
  const transport: Transport = async (req) => ({
    step: req.step,
    request: { method: "GET", url: req.url },
    response: {
      status: req.url.includes("context.dev") ? 200 : 402,
      body: req.url.includes("context.dev")
        ? { credits_remaining: 0 }
        : {
            balance_credits: 50,
            credits_remaining: 50,
            data: { remainingCredits: 50 },
            balance: { value: 50 },
          },
      headers: {},
    },
    latencyMs: 1,
  });
  const plan = await buildCrossPlatformPlan(root, {
    step: "smoke",
    secrets: SYNTHETIC_SECRETS,
    transport,
  });
  for (const key of ["happenstance", "firecrawl", "monid"]) {
    const bal = plan.balances.find((b) => b.accountKey === key)!;
    assert.equal(bal.status, "error", key);
    assert.equal(bal.available, null, key);
    assert.match(bal.note, /HTTP 402/, key);
  }
  // A valid zero balance stays a reading.
  const ctx = plan.balances.find((b) => b.accountKey === "context")!;
  assert.equal(ctx.status, "ok");
  assert.equal(ctx.available, 0);
  const hsLine = plan.contenders.find((c) => c.contenderId === "happenstance")!;
  assert.equal(hsLine.sufficient, null);
});

test("the approval template uses the same configuration-aware rates as the live guard", async (t) => {
  const root = await frozenSmoke(t);
  const config = readCrossPlatformConfig({
    CROSS_SIXTYFOUR_TIER: "micro",
    CROSS_PARALLEL_PROCESSOR: "base",
    CROSS_CONTEXT_MODE: "ultra",
  });
  const plan = await buildCrossPlatformPlan(root, {
    step: "smoke",
    secrets: SYNTHETIC_SECRETS,
    config,
    readLiveBalances: false,
  });
  const line = (id: string) =>
    plan.contenders.find((c) => c.contenderId === id)!;
  const calls = plan.entityCount;

  assert.equal(unitCostBound("sixtyfour", config, "person").usd, 0.09);
  assert.equal(
    line("sixtyfour").estimatedWorstUsd,
    Number((0.09 * calls).toFixed(4))
  );
  assert.equal(unitCostBound("parallel", config, "company").usd, 0.01);
  assert.equal(
    line("parallel").estimatedWorstUsd,
    Number((0.01 * calls).toFixed(4))
  );
  assert.equal(line("parallel").costBasis, "bounded");

  // Every unit the template allows fits under the guard's per-unit bound.
  for (const id of ["sixtyfour", "parallel", "exa", "monid"] as const) {
    const perUnit = unitCostBound(id, config, "person").usd;
    assert.ok(
      plan.approvalRequiredTemplate.maxUsdByProvider[id]! >= perUnit * calls,
      id
    );
  }

  // An ultra hybrid person can miss people/enrich and fall through to a
  // 100-credit web/answers call.
  assert.equal(unitCostBound("context", config, "person").credits, 100);
  assert.equal(line("context").estimatedWorstCredits, 100 * calls);
  const fast = readCrossPlatformConfig({});
  assert.equal(unitCostBound("context", fast, "person").credits, 20);
  assert.equal(unitCostBound("context", fast, "company").credits, 10);
});

test("Treg keeps its average as the estimate and reports the hop ceiling separately", async (t) => {
  const root = await frozenSmoke(t);
  const config = readCrossPlatformConfig({
    CROSS_TREG_ROUTE_MAX_COST_USD: "0.2",
  });
  const plan = await buildCrossPlatformPlan(root, {
    step: "smoke",
    secrets: SYNTHETIC_SECRETS,
    config,
    readLiveBalances: false,
  });
  const treg = plan.contenders.find((c) => c.contenderId === "treg")!;
  assert.equal(treg.costBasis, "estimate");
  assert.equal(treg.estimatedWorstUsd, Number((0.04 * 10).toFixed(4)));
  assert.equal(treg.upperBoundUsd, Number((10 * 3 * 0.2).toFixed(4)));
  assert.ok(treg.upperBoundUsd! > treg.estimatedWorstUsd!);
  const exa = plan.contenders.find((c) => c.contenderId === "exa")!;
  assert.equal(exa.upperBoundUsd, null);
});
