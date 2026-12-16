import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Transport } from "../../core/calls/http";
import { BudgetStop } from "../../core/execution/spend";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import { readCrossPlatformConfig } from "../../cross-platform/providers/outcome";
import { freezeCrossPlatformDataset } from "../../cross-platform/setup/freeze";
import { runLiveCrossPlatformStep } from "../../cross-platform/steps/live";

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

const APPROVAL = {
  step: "smoke" as const,
  approvedAt: "2026-12-15T00:00:00Z",
  maxTotalUsd: 5,
};

async function frozenSmoke(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-live-"));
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

function exaTransport(onCall: () => void): Transport {
  return async (req) => {
    onCall();
    return {
      step: req.step,
      request: { method: req.method, url: req.url, body: req.body },
      response: {
        status: 200,
        body: {
          costDollars: { total: 0.015 },
          output: {
            content: {
              full_name: "Synthetic Person",
              linkedin_url: "https://www.linkedin.com/in/syn-alpha-one",
            },
          },
        },
        headers: {},
      },
      latencyMs: 1,
    };
  };
}

test("a repeated provider runs one queue, so each unit is sent once", async (t) => {
  const root = await frozenSmoke(t);
  let calls = 0;
  const summary = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa", "exa"],
    secrets: SYNTHETIC_SECRETS,
    transport: exaTransport(() => {
      calls += 1;
    }),
    approval: APPROVAL,
  });
  assert.equal(summary.executedCount, 10);
  assert.equal(calls, 10);
});

test("the USD guard reserves the configured Context ultra cost before sending", async (t) => {
  const root = await frozenSmoke(t);
  let calls = 0;
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["context"],
        secrets: SYNTHETIC_SECRETS,
        config: readCrossPlatformConfig({ CROSS_CONTEXT_MODE: "ultra" }),
        transport: async () => {
          calls += 1;
          throw new Error("no request expected");
        },
        // $0.15 covers the flat catalog estimate but not a 100-credit answer.
        approval: { ...APPROVAL, maxUsdByProvider: { context: 0.15 } },
      }),
    BudgetStop
  );
  assert.equal(calls, 0);
});

test("the credit guard counts the next unit's credits, not only settled ones", async (t) => {
  const root = await frozenSmoke(t);
  let calls = 0;
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["firecrawl"],
        secrets: SYNTHETIC_SECRETS,
        config: readCrossPlatformConfig({ CROSS_FIRECRAWL_MODE: "search" }),
        transport: async () => {
          calls += 1;
          throw new Error("no request expected");
        },
        // One search costs 2 credits, so a 1-credit approval admits nothing.
        approval: { ...APPROVAL, maxCreditsByProvider: { firecrawl: 1 } },
      }),
    BudgetStop
  );
  assert.equal(calls, 0);
});
