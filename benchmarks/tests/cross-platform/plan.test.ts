import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Transport } from "../../core/calls/http";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import { freezeCrossPlatformDataset } from "../../cross-platform/setup/freeze";
import { buildCrossPlatformPlan } from "../../cross-platform/steps/plan";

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
