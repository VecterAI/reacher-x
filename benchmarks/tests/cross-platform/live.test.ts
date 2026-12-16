import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Transport } from "../../core/calls/http";
import { BudgetStop } from "../../core/execution/spend";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import { readCrossPlatformConfig } from "../../cross-platform/providers/outcome";
import {
  freezeCrossPlatformDataset,
  loadFrozenDataset,
} from "../../cross-platform/setup/freeze";
import {
  AmbiguousCheckpointError,
  CheckpointMismatchError,
  makeUnitId,
  runLiveCrossPlatformStep,
} from "../../cross-platform/steps/live";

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

async function firstEntityId(root: string): Promise<string> {
  return (await loadFrozenDataset(root, "smoke")).entities[0].id;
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

test("an empty checkpoint file blocks the run instead of resending the unit", async (t) => {
  const root = await frozenSmoke(t);
  const dir = join(root, "benchmarks/.local/cross-platform/checkpoints");
  await mkdir(dir, { recursive: true });
  const entityId = await firstEntityId(root);
  await writeFile(
    join(dir, `${makeUnitId("smoke", "exa", entityId)}.json`),
    ""
  );
  let calls = 0;
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["exa"],
        secrets: SYNTHETIC_SECRETS,
        transport: exaTransport(() => {
          calls += 1;
        }),
        approval: APPROVAL,
      }),
    AmbiguousCheckpointError
  );
  assert.equal(calls, 0);
});

test("unsupported units are classified before the spend guard runs", async (t) => {
  const root = await frozenSmoke(t);
  const dataset = await loadFrozenDataset(root, "smoke");
  const people = dataset.entities.filter((e) => e.kind === "person");
  const companies = dataset.entities.filter((e) => e.kind === "company");
  assert.ok(companies.length > 0);
  const dir = join(root, "benchmarks/.local/cross-platform/checkpoints");
  await mkdir(dir, { recursive: true });
  // Every person already ran and used the whole Happenstance credit approval.
  for (const person of people) {
    const unitId = makeUnitId("smoke", "happenstance", person.id);
    await writeFile(
      join(dir, `${unitId}.json`),
      JSON.stringify({
        unitId,
        step: "smoke",
        providerId: "happenstance",
        entityId: person.id,
        status: "completed",
        startedAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
        outcome: {
          status: "not_found",
          discoveredName: null,
          profiles: {},
          rawUrlsFound: [],
          depth: null,
          durationMs: 1,
          credits: 1,
          costUsd: null,
          servedBy: null,
          endpointsCalled: [],
          httpStatus: 200,
          errorMessage: null,
        },
      })
    );
  }
  let calls = 0;
  const summary = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["happenstance"],
    secrets: SYNTHETIC_SECRETS,
    transport: async () => {
      calls += 1;
      throw new Error("no request expected");
    },
    approval: {
      ...APPROVAL,
      maxCreditsByProvider: { happenstance: people.length },
    },
  });
  assert.equal(calls, 0);
  assert.equal(summary.reusedCount, people.length);
  assert.equal(summary.notSentCount, companies.length);
});

test("a fatal failure in one queue stops sibling queues before the run returns", async (t) => {
  const root = await frozenSmoke(t);
  const { HAPPENSTANCE_API_KEY: _omitted, ...secrets } = SYNTHETIC_SECRETS;
  let calls = 0;
  const slowExa = exaTransport(() => {
    calls += 1;
  });
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["happenstance", "exa"],
        secrets,
        transport: async (req) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return slowExa(req);
        },
        approval: APPROVAL,
      }),
    /HAPPENSTANCE_API_KEY|Happenstance/
  );
  const atReturn = calls;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(calls, atReturn, "no request may start after the run returns");
  assert.ok(calls < 10, `exa kept sending after the failure (${calls})`);
});

test("a stop during the started checkpoint write sends nothing and resumes cleanly", async (t) => {
  const root = await frozenSmoke(t);
  // Reports a stop from the third read on: the runner's setup check and the
  // first worker's loop check pass, the others stop at theirs, and the first
  // sees the stop only after writing its started checkpoint.
  let reads = 0;
  const controller = new AbortController();
  const signal = new Proxy(controller.signal, {
    get(target, prop) {
      if (prop === "aborted") {
        reads += 1;
        return reads > 2;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let calls = 0;
  const transport = exaTransport(() => {
    calls += 1;
  });
  const stopped = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
    secrets: SYNTHETIC_SECRETS,
    transport,
    signal,
    approval: APPROVAL,
  });
  assert.equal(calls, 0);
  assert.equal(stopped.interrupted, true);
  const entityId = await firstEntityId(root);
  const saved = JSON.parse(
    await readFile(
      join(
        root,
        `benchmarks/.local/cross-platform/checkpoints/${makeUnitId("smoke", "exa", entityId)}.json`
      ),
      "utf8"
    )
  );
  assert.equal(saved.status, "failed");

  // An ordinary resume (no ambiguity override) sends every unit once.
  const resumed = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
    secrets: SYNTHETIC_SECRETS,
    transport,
    signal: new AbortController().signal,
    approval: APPROVAL,
  });
  assert.equal(resumed.executedCount, 10);
  assert.equal(calls, 10);
});

test("a request that fails after dispatch stays ambiguous instead of retryable", async (t) => {
  const root = await frozenSmoke(t);
  let calls = 0;
  // The request reaches the provider but reading the response body fails,
  // so no exchange is recorded.
  const bodyFails: Transport = async () => {
    calls += 1;
    throw new Error("response body read failed");
  };
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["exa"],
        secrets: SYNTHETIC_SECRETS,
        transport: bodyFails,
        signal: new AbortController().signal,
        approval: APPROVAL,
      }),
    /response body read failed/
  );
  const sentBefore = calls;
  assert.ok(sentBefore >= 1);
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["exa"],
        secrets: SYNTHETIC_SECRETS,
        transport: bodyFails,
        signal: new AbortController().signal,
        approval: APPROVAL,
      }),
    AmbiguousCheckpointError
  );
  assert.equal(calls, sentBefore);
});

test("a failure before dispatch, such as a missing key, stays retryable", async (t) => {
  const root = await frozenSmoke(t);
  const { EXA_API_KEY: _omitted, ...secrets } = SYNTHETIC_SECRETS;
  await assert.rejects(() =>
    runLiveCrossPlatformStep(root, {
      step: "smoke",
      providers: ["exa"],
      secrets,
      transport: exaTransport(() => {}),
      signal: new AbortController().signal,
      approval: APPROVAL,
    })
  );
  let calls = 0;
  const resumed = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
    secrets: SYNTHETIC_SECRETS,
    transport: exaTransport(() => {
      calls += 1;
    }),
    signal: new AbortController().signal,
    approval: APPROVAL,
  });
  assert.equal(resumed.executedCount, 10);
  assert.equal(calls, 10);
});

test("completed checkpoints are not reused under different lookup settings", async (t) => {
  const root = await frozenSmoke(t);
  const fast = readCrossPlatformConfig({});
  const contextTransport: Transport = async (req) => ({
    step: req.step,
    request: { method: req.method, url: req.url },
    response: {
      status: 200,
      body: { credits_used: 10, data: null },
      headers: {},
    },
    latencyMs: 1,
  });
  const first = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["context"],
    secrets: SYNTHETIC_SECRETS,
    config: readCrossPlatformConfig({ CROSS_CONTEXT_STRATEGY: "answers" }),
    transport: contextTransport,
    signal: new AbortController().signal,
    approval: APPROVAL,
  });
  assert.equal(first.executedCount, 10);

  let calls = 0;
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["context"],
        secrets: SYNTHETIC_SECRETS,
        config: fast,
        transport: async (req) => {
          calls += 1;
          return contextTransport(req);
        },
        signal: new AbortController().signal,
        approval: APPROVAL,
      }),
    CheckpointMismatchError
  );
  assert.equal(calls, 0);

  // The same settings resume without sending anything.
  const again = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["context"],
    secrets: SYNTHETIC_SECRETS,
    config: readCrossPlatformConfig({ CROSS_CONTEXT_STRATEGY: "answers" }),
    transport: contextTransport,
    signal: new AbortController().signal,
    approval: APPROVAL,
  });
  assert.equal(again.reusedCount, 10);
  assert.equal(again.executedCount, 0);
});

test("a fatal failure in one queue stops other running lookups before their next paid request", async (t) => {
  const root = await frozenSmoke(t);
  // Parallel has no key, so its queue fails at once. Treg lookups already in
  // flight finish their current request but must not start another hop.
  const { PARALLEL_API_KEY: _omitted, ...secrets } = SYNTHETIC_SECRETS;
  let tregCalls = 0;
  const transport: Transport = async (req) => {
    tregCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return {
      step: req.step,
      request: { method: req.method, url: req.url, body: req.body },
      response: { status: 200, body: { output: {} }, headers: {} },
      latencyMs: 250,
    };
  };
  await assert.rejects(
    runLiveCrossPlatformStep(root, {
      step: "smoke",
      providers: ["treg", "parallel"],
      secrets,
      transport,
      approval: APPROVAL,
      signal: new AbortController().signal,
    }),
    /PARALLEL_API_KEY/
  );
  // One request per lookup that was already running (Treg runs up to 4).
  assert.ok(tregCalls > 0 && tregCalls <= 4, `treg calls: ${tregCalls}`);
});
