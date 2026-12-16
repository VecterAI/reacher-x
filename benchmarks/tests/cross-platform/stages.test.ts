import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Transport } from "../../core/calls/http";
import { BudgetStop } from "../../core/execution/spend";
import { summarizeCrossPlatform } from "../../cross-platform/analysis/metrics";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import { freezeCrossPlatformDataset } from "../../cross-platform/setup/freeze";
import { evaluateCrossPlatformStep } from "../../cross-platform/steps/evaluate";
import {
  makeUnitId,
  runLiveCrossPlatformStep,
  SpendApprovalRequiredError,
} from "../../cross-platform/steps/live";
import { buildCrossPlatformPlan } from "../../cross-platform/steps/plan";
import { publishCrossPlatformResults } from "../../cross-platform/steps/publish";
import { gradeEntityOutcome } from "../../cross-platform/validation/grade";

const SYNTHETIC_SECRETS = {
  HAPPENSTANCE_API_KEY: "syn-hs",
  TREG_TOKEN: "syn-tr",
  CONTEXT_DEV_API_KEY: "syn-ctx",
  EXA_API_KEY: "syn-exa",
  FIRECRAWL_API_KEY: "syn-fc",
  PARALLEL_API_KEY: "syn-pr",
  MONID_API_KEY: "syn-mo",
};

test("gradeEntityOutcome excludes seed platform, tracks absent-platform fabrications, and scores depth only on hits", () => {
  const entities = buildSyntheticCrossPlatformEntities();
  const negLiPerson = entities.find((e) => e.id === "syn-person-x-neg-li")!;

  const badOutcome = {
    status: "found" as const,
    discoveredName: "Wrong Person",
    profiles: {
      x: "https://x.com/synbravo2", // seed echo must be ignored
      linkedin: "https://www.linkedin.com/in/hallucinated-li",
      blog: "https://wrong-blog.example.invalid",
    },
    rawUrlsFound: [],
    depth: {
      currentRole: "CEO at FakeCo",
      location: "Unknown",
      bio: "Long enough hallucinated bio description here.",
      careerOrEducation: null,
    },
    durationMs: 1200,
    credits: null,
    costUsd: 0.02,
    servedBy: null,
    endpointsCalled: ["synthetic"],
    httpStatus: 200,
    errorMessage: null,
  };

  const gradedWrong = gradeEntityOutcome(negLiPerson, "exa", badOutcome);
  assert.equal(gradedWrong.expectedTargets, 1); // blog only; seed x excluded
  assert.equal(gradedWrong.matchedTargets, 0);
  assert.equal(gradedWrong.wrongEntities, 2); // wrong blog + absent linkedin fabrication
  assert.equal(gradedWrong.absentTested, 1);
  assert.equal(gradedWrong.absentFabrications, 1);
  assert.equal(gradedWrong.depthMatched, false);
  assert.equal(gradedWrong.depthScore, null);

  const cleanPass = gradeEntityOutcome(negLiPerson, "context", {
    ...badOutcome,
    profiles: {
      x: "https://x.com/synbravo2",
      blog: "https://synbravo2.example.invalid/blog",
    },
    credits: 10,
    costUsd: 0.02,
  });
  assert.equal(cleanPass.matchedTargets, 1);
  assert.equal(cleanPass.wrongEntities, 0);
  assert.equal(cleanPass.absentFabrications, 0);
  assert.equal(cleanPass.depthMatched, true);
  assert.equal(cleanPass.depthScore, 0.5); // currentRole + bio (location Unknown ignored)
});

test("summarizeCrossPlatform separates person and company tracks and leaves unpriced usage null", () => {
  const entities = buildSyntheticCrossPlatformEntities();
  const person = entities.find((e) => e.id === "syn-person-x-1")!;
  const company = entities.find((e) => e.id === "syn-co-x-1")!;

  const results = [
    gradeEntityOutcome(person, "happenstance", {
      status: "found",
      discoveredName: "Synthetic Alpha",
      profiles: { linkedin: person.groundTruth.linkedin },
      rawUrlsFound: [],
      depth: null,
      durationMs: 1000,
      credits: 1,
      costUsd: null,
      servedBy: null,
      endpointsCalled: ["hs"],
      httpStatus: 200,
      errorMessage: null,
    }),
    gradeEntityOutcome(company, "happenstance", null, { notSent: true }),
    gradeEntityOutcome(person, "exa", {
      status: "found",
      discoveredName: "Synthetic Alpha",
      profiles: {
        linkedin: person.groundTruth.linkedin,
        github: person.groundTruth.github,
      },
      rawUrlsFound: [],
      depth: null,
      durationMs: 2000,
      credits: null,
      costUsd: 0.015,
      servedBy: null,
      endpointsCalled: ["exa"],
      httpStatus: 200,
      errorMessage: null,
    }),
    gradeEntityOutcome(company, "exa", {
      status: "found",
      discoveredName: "Synthetic Labs",
      profiles: { linkedin: company.groundTruth.linkedin },
      rawUrlsFound: [],
      depth: null,
      durationMs: 3000,
      credits: null,
      costUsd: 0.015,
      servedBy: null,
      endpointsCalled: ["exa"],
      httpStatus: 200,
      errorMessage: null,
    }),
  ];

  const summary = summarizeCrossPlatform(results);
  assert.equal(summary.person.entityCount, 1);
  assert.equal(summary.company.entityCount, 1);

  const hsCompany = summary.company.contenders.find(
    (c) => c.contenderId === "happenstance"
  )!;
  assert.equal(hsCompany.supported, false);
  assert.equal(hsCompany.overall.notSentCount, 1);

  const hsPerson = summary.person.contenders.find(
    (c) => c.contenderId === "happenstance"
  )!;
  assert.equal(hsPerson.overall.costPerCorrectProfileUsd, null);
  assert.equal(hsPerson.overall.creditsPerCorrectProfile, 1);

  const exaPerson = summary.person.contenders.find(
    (c) => c.contenderId === "exa"
  )!;
  assert.equal(exaPerson.overall.matchedTargets, 2);
  assert.equal(exaPerson.overall.costPerCorrectProfileUsd, 0.0075);
});

test("buildCrossPlatformPlan checks free balances and surfaces shortfall warnings", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const raw = buildSyntheticCrossPlatformEntities();
  await freezeCrossPlatformDataset(root, {
    step: "smoke",
    seed: 172,
    sourcePath: await (async () => {
      const src = join(root, "source.json");
      await writeFile(src, JSON.stringify(raw));
      return src;
    })(),
  });

  const fakeBalanceTransport: Transport = async (req) => {
    if (req.url.includes("happenstance.ai/v1/usage")) {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: { status: 200, body: { balance_credits: 3 }, headers: {} },
        latencyMs: 1,
      };
    }
    if (req.url === "https://treg.to/orgs") {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: { status: 200, body: [{ org_id: 41 }], headers: {} },
        latencyMs: 1,
      };
    }
    if (req.url === "https://treg.to/orgs/41/balance") {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: {
          status: 200,
          body: { balance_micro: 400_000_000 },
          headers: {},
        },
        latencyMs: 1,
      };
    }
    if (req.url.includes("context.dev/v1/org/usage")) {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: {
          status: 200,
          body: { credits_remaining: 1000 },
          headers: {},
        },
        latencyMs: 1,
      };
    }
    if (req.url.includes("firecrawl.dev/v2/team/credit-usage")) {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: {
          status: 200,
          body: { success: true, data: { remainingCredits: 1400 } },
          headers: {},
        },
        latencyMs: 1,
      };
    }
    if (req.url.includes("monid.ai/v1/wallet/balance")) {
      return {
        step: req.step,
        request: { method: "GET", url: req.url },
        response: {
          status: 200,
          body: { balance: { value: 801, currency: "USD" } },
          headers: {},
        },
        latencyMs: 1,
      };
    }
    return {
      step: req.step,
      request: { method: "GET", url: req.url },
      response: { status: 404, body: null, headers: {} },
      latencyMs: 1,
    };
  };

  const plan = await buildCrossPlatformPlan(root, {
    step: "smoke",
    secrets: SYNTHETIC_SECRETS,
    transport: fakeBalanceTransport,
  });

  assert.equal(plan.entityCount, 10);
  const hsLine = plan.contenders.find((c) => c.contenderId === "happenstance")!;
  assert.equal(hsLine.sufficient, false);
  assert.ok(plan.warnings.some((w) => w.includes("Insufficient Happenstance")));
  const balance = (key: string) =>
    plan.balances.find((b) => b.accountKey === key)!;
  assert.equal(balance("treg").status, "ok");
  assert.equal(balance("treg").available, 400);
  assert.equal(balance("monid").status, "ok");
  assert.equal(balance("monid").available, 801);
});

test("live runner enforces spend approval, checkpoints, budget cap, evaluate, and public publish guard", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const raw = buildSyntheticCrossPlatformEntities();
  const srcPath = join(root, "source.json");
  await writeFile(srcPath, JSON.stringify(raw));
  await freezeCrossPlatformDataset(root, {
    step: "smoke",
    seed: 172,
    sourcePath: srcPath,
  });

  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        secrets: SYNTHETIC_SECRETS,
      }),
    SpendApprovalRequiredError
  );

  // Tight budget stops Exa mid-step after spending >= maxUsdByProvider.exa.
  let exaCalls = 0;
  const exaTransport: Transport = async (req) => {
    exaCalls += 1;
    return {
      step: req.step,
      request: { method: req.method, url: req.url, body: req.body },
      response: {
        status: 200,
        body: {
          costDollars: { total: 0.02 },
          output: {
            content: {
              full_name: "Synthetic Person",
              linkedin_url: "https://www.linkedin.com/in/syn-alpha-one",
            },
          },
        },
        headers: {},
      },
      latencyMs: 2,
    };
  };

  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["exa"],
        secrets: SYNTHETIC_SECRETS,
        transport: exaTransport,
        approval: {
          step: "smoke",
          approvedAt: "2026-12-15T00:00:00Z",
          maxTotalUsd: 5,
          maxUsdByProvider: { exa: 0.025 },
        },
      }),
    BudgetStop
  );
  assert.equal(exaCalls, 1);

  // Resume with higher approval reuses the 1 completed call and skips re-billing it.
  let resumedCalls = 0;
  const resumeTransport: Transport = async (req) => {
    resumedCalls += 1;
    return exaTransport(req);
  };
  const liveRes = await runLiveCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
    secrets: SYNTHETIC_SECRETS,
    transport: resumeTransport,
    approval: {
      step: "smoke",
      approvedAt: "2026-12-15T00:00:00Z",
      maxTotalUsd: 5,
    },
  });
  assert.equal(liveRes.reusedCount, 1);
  assert.equal(liveRes.executedCount, 9);
  assert.equal(resumedCalls, 9);

  // Ambiguous started checkpoint blocks resume until reviewed.
  const startedId = makeUnitId("smoke", "happenstance", "syn-person-x-1");
  await mkdir(join(root, "benchmarks/.local/cross-platform/checkpoints"), {
    recursive: true,
  });
  await writeFile(
    join(
      root,
      `benchmarks/.local/cross-platform/checkpoints/${startedId}.json`
    ),
    JSON.stringify({
      unitId: startedId,
      step: "smoke",
      providerId: "happenstance",
      entityId: "syn-person-x-1",
      status: "started",
      startedAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-15T00:00:00Z",
      outcome: null,
    })
  );
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep(root, {
        step: "smoke",
        providers: ["happenstance"],
        secrets: SYNTHETIC_SECRETS,
        transport: resumeTransport,
        approval: {
          step: "smoke",
          approvedAt: "2026-12-15T00:00:00Z",
          maxTotalUsd: 5,
        },
      }),
    /stopped mid-flight/
  );

  // Evaluate and publish aggregate-only public results.
  const evaluated = await evaluateCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
  });
  assert.equal(evaluated.vendorPreviewPaths.length, 1);

  const published = await publishCrossPlatformResults(root, {
    step: "smoke",
    evaluation: evaluated,
  });
  const pubJson = await readFile(join(root, published.jsonPath), "utf8");
  assert.ok(!pubJson.includes("Synthetic Alpha"));
  assert.ok(!pubJson.includes("example.invalid"));

  await assert.rejects(
    () =>
      publishCrossPlatformResults(root, {
        step: "smoke",
        outputDir: "benchmarks/.local/cross-platform/public",
        evaluation: evaluated,
      }),
    /Public results must be written/
  );
});
