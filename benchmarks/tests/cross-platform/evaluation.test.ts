import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeCrossPlatform } from "../../cross-platform/analysis/metrics";
import { freezeCrossPlatformDataset } from "../../cross-platform/setup/freeze";
import {
  evaluateCrossPlatformStep,
  resolveCheckpointState,
} from "../../cross-platform/steps/evaluate";
import { makeUnitId } from "../../cross-platform/steps/live";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import type {
  CrossPlatformEntity,
  LookupOutcome,
} from "../../cross-platform/setup/schema";
import { gradeEntityOutcome } from "../../cross-platform/validation/grade";
import { writeCrossPlatformVendorPreviews } from "../../cross-platform/analysis/preview";

function syntheticEntity(id: string): CrossPlatformEntity {
  const entity = buildSyntheticCrossPlatformEntities().find((e) => e.id === id);
  assert.ok(entity, `missing synthetic entity ${id}`);
  return entity;
}

function foundOutcome(
  profiles: LookupOutcome["profiles"],
  extra: Partial<LookupOutcome> = {}
): LookupOutcome {
  return {
    status: "found",
    discoveredName: null,
    profiles,
    rawUrlsFound: [],
    depth: null,
    durationMs: 1000,
    credits: null,
    costUsd: 0.01,
    servedBy: null,
    endpointsCalled: ["synthetic"],
    httpStatus: 200,
    errorMessage: null,
    ...extra,
  };
}

test("gradeEntityOutcome uses the first alternate when a platform has no primary truth", () => {
  const base = syntheticEntity("syn-person-x-1");
  const entity: CrossPlatformEntity = {
    ...base,
    groundTruth: { x: base.groundTruth.x, linkedin: base.groundTruth.linkedin },
    alternateTruth: {
      github: [
        "https://github.com/synalpha-alt",
        "https://github.com/synalpha-alt2",
      ],
    },
  };

  const graded = gradeEntityOutcome(
    entity,
    "exa",
    foundOutcome({
      linkedin: base.groundTruth.linkedin,
      github: "https://github.com/synalpha-alt2",
    })
  );
  assert.equal(graded.expectedTargets, 2);
  assert.equal(graded.matchedTargets, 2);
  assert.equal(graded.unverifiedExtras, 0);
  const github = graded.platformChecks.find((c) => c.platform === "github");
  assert.equal(github?.verdict, "matched");
  assert.equal(github?.expectedUrl, "https://github.com/synalpha-alt");

  const missed = gradeEntityOutcome(
    entity,
    "exa",
    foundOutcome({ linkedin: base.groundTruth.linkedin })
  );
  assert.equal(missed.expectedTargets, 2);
  assert.equal(missed.missedTargets, 1);
});

test("gradeEntityOutcome ignores alternates for a platform marked absent", () => {
  const base = syntheticEntity("syn-person-x-1");
  const entity: CrossPlatformEntity = {
    ...base,
    groundTruth: { x: base.groundTruth.x, linkedin: base.groundTruth.linkedin },
    absentPlatforms: ["github"],
    alternateTruth: { github: ["https://github.com/synalpha-alt"] },
  };

  const graded = gradeEntityOutcome(
    entity,
    "exa",
    foundOutcome({
      linkedin: base.groundTruth.linkedin,
      github: "https://github.com/synalpha-alt",
    })
  );
  assert.equal(graded.expectedTargets, 1);
  assert.equal(graded.absentFabrications, 1);
  const github = graded.platformChecks.find((c) => c.platform === "github");
  assert.equal(github?.expectedUrl ?? null, null);
});

async function frozenSmokeRoot(
  t: test.TestContext
): Promise<{ root: string; entities: readonly CrossPlatformEntity[] }> {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-eval-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const srcPath = join(root, "source.json");
  await writeFile(
    srcPath,
    JSON.stringify(buildSyntheticCrossPlatformEntities())
  );
  const frozen = await freezeCrossPlatformDataset(root, {
    step: "smoke",
    seed: 172,
    sourcePath: srcPath,
  });
  await mkdir(join(root, "benchmarks/.local/cross-platform/checkpoints"), {
    recursive: true,
  });
  return { root, entities: frozen.entities };
}

async function writeCheckpoint(
  root: string,
  providerId: "exa",
  entityId: string,
  fields: Readonly<{
    status: "started" | "completed" | "not_sent" | "failed";
    reason?: string;
    outcome?: LookupOutcome | null;
  }>
): Promise<void> {
  const unitId = makeUnitId("smoke", providerId, entityId);
  await writeFile(
    join(root, `benchmarks/.local/cross-platform/checkpoints/${unitId}.json`),
    JSON.stringify({
      unitId,
      step: "smoke",
      providerId,
      entityId,
      startedAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-15T00:00:01Z",
      outcome: null,
      ...fields,
    })
  );
}

test("gradeEntityOutcome refuses a null outcome without an explicit state", () => {
  const entity = syntheticEntity("syn-person-x-1");
  assert.throws(
    () => gradeEntityOutcome(entity, "exa", null),
    /without an outcome/
  );
  const negLi = syntheticEntity("syn-person-x-neg-li");
  const failed = gradeEntityOutcome(negLi, "exa", null, {
    unresolved: "failed",
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.notSent, false);
  assert.equal(failed.absentTested, 0, "a failure cannot confirm absence");
  assert.equal(failed.matchedTargets, 0);
  assert.equal(failed.missedTargets, failed.expectedTargets);
});

test("evaluate keeps failed and ambiguous checkpoints apart from not_sent", async (t) => {
  const { root, entities } = await frozenSmokeRoot(t);
  const people = entities.filter((e) => e.kind === "person");
  const [completed, failed, started, interrupted] = people;

  await writeCheckpoint(root, "exa", completed.id, {
    status: "completed",
    outcome: foundOutcome({ linkedin: completed.groundTruth.linkedin }),
  });
  await writeCheckpoint(root, "exa", failed.id, {
    status: "failed",
    reason: "Missing EXA_API_KEY.",
  });
  await writeCheckpoint(root, "exa", started.id, { status: "started" });
  await writeCheckpoint(root, "exa", interrupted.id, {
    status: "failed",
    reason: "Interrupted before sending request.",
  });

  const evaluated = await evaluateCrossPlatformStep(root, {
    step: "smoke",
    providers: ["exa"],
    evaluatedAt: "2026-12-15T00:00:02Z",
  });
  const byEntity = new Map(evaluated.gradedResults.map((r) => [r.entityId, r]));
  assert.equal(byEntity.get(completed.id)?.status, "found");
  assert.equal(byEntity.get(failed.id)?.status, "failed");
  assert.equal(byEntity.get(started.id)?.status, "ambiguous");
  assert.equal(byEntity.get(interrupted.id)?.status, "not_sent");

  const exaPeople = evaluated.summary.person.contenders.find(
    (c) => c.contenderId === "exa"
  )!.overall;
  assert.equal(exaPeople.executedCalls, 3);
  assert.equal(exaPeople.errorCount, 1);
  assert.equal(exaPeople.ambiguousCount, 1);
  assert.equal(exaPeople.notSentCount, people.length - 3);
  assert.equal(exaPeople.unpricedCalls, 2);

  const previewText = await readFile(
    join(root, evaluated.vendorPreviewPaths[0]),
    "utf8"
  );
  const preview = JSON.parse(previewText) as {
    rows: Array<{
      entityId: string;
      seedValue: string | null;
      errorMessage: string | null;
      platformChecks: unknown[];
    }>;
  };
  // Only units the provider may have received appear in its preview.
  assert.deepEqual(
    preview.rows.map((r) => r.entityId).sort(),
    [completed.id, failed.id, started.id].sort()
  );
  const failedRow = preview.rows.find((r) => r.entityId === failed.id)!;
  assert.equal(failedRow.errorMessage, "Missing EXA_API_KEY.");
  assert.equal(failedRow.seedValue, null);
  assert.deepEqual(failedRow.platformChecks, []);
  assert.equal(
    preview.rows.find((r) => r.entityId === completed.id)?.seedValue,
    completed.seedValue
  );
  for (const unsent of [interrupted, ...people.slice(4)]) {
    assert.ok(!previewText.includes(unsent.seedValue));
    for (const url of Object.values(unsent.groundTruth)) {
      assert.ok(!previewText.includes(url), `leaked truth ${url}`);
    }
  }
});

test("platform slices skip rows seeded on that platform", () => {
  const xSeeded = syntheticEntity("syn-person-x-1");
  const rows = [
    gradeEntityOutcome(
      xSeeded,
      "exa",
      foundOutcome({ linkedin: xSeeded.groundTruth.linkedin })
    ),
    gradeEntityOutcome(xSeeded, "context", null, { notSent: true }),
  ];
  const summary = summarizeCrossPlatform(rows);
  const exa = summary.person.contenders.find((c) => c.contenderId === "exa")!;
  const xSlice = exa.platformSlices.find((p) => p.platform === "x")!.metrics;
  assert.equal(xSlice.executedCalls, 0);
  assert.equal(xSlice.completedCalls, 0);
  assert.equal(xSlice.unpricedCalls, 0);
  const liSlice = exa.platformSlices.find(
    (p) => p.platform === "linkedin"
  )!.metrics;
  assert.equal(liSlice.executedCalls, 1);
  assert.equal(liSlice.matchedTargets, 1);
  const context = summary.person.contenders.find(
    (c) => c.contenderId === "context"
  )!;
  assert.equal(
    context.platformSlices.find((p) => p.platform === "x")!.metrics
      .notSentCount,
    0
  );
});

test("credits per hit stays null while any executed call has unknown credits", () => {
  const person = syntheticEntity("syn-person-x-1");
  const hit = (credits: number | null) =>
    gradeEntityOutcome(
      person,
      "happenstance",
      foundOutcome(
        { linkedin: person.groundTruth.linkedin },
        { credits, costUsd: null }
      )
    );
  const partial = summarizeCrossPlatform([hit(1), hit(null)]);
  const hsPartial = partial.person.contenders.find(
    (c) => c.contenderId === "happenstance"
  )!.overall;
  assert.equal(hsPartial.totalCredits, 1);
  assert.equal(hsPartial.uncreditedCalls, 1);
  assert.equal(hsPartial.creditsPerCorrectProfile, null);

  const full = summarizeCrossPlatform([hit(1), hit(3)]);
  assert.equal(
    full.person.contenders.find((c) => c.contenderId === "happenstance")!
      .overall.creditsPerCorrectProfile,
    2
  );
});

test("category rollups do not add credits from different providers", () => {
  const person = syntheticEntity("syn-person-x-1");
  const hit = (contenderId: string, credits: number) =>
    gradeEntityOutcome(
      person,
      contenderId,
      foundOutcome(
        { linkedin: person.groundTruth.linkedin },
        { credits, costUsd: null }
      )
    );
  const summary = summarizeCrossPlatform([
    hit("happenstance", 1),
    hit("context", 10),
  ]);
  const purposeBuilt = summary.person.categories.find(
    (c) => c.category === "purpose_built"
  )!.metrics;
  assert.equal(purposeBuilt.matchedTargets, 2);
  assert.equal(purposeBuilt.totalCredits, null);
  assert.equal(purposeBuilt.creditsPerCorrectProfile, null);

  const single = summarizeCrossPlatform([hit("context", 10)]);
  assert.equal(
    single.person.categories.find((c) => c.category === "purpose_built")!
      .metrics.totalCredits,
    10
  );
});

test("Exact All-Found excludes negative-only entities from its denominator", () => {
  const positive = syntheticEntity("syn-person-x-1");
  const negBase = syntheticEntity("syn-person-x-neg-li");
  const negativeOnly: CrossPlatformEntity = {
    ...negBase,
    groundTruth: { x: negBase.groundTruth.x },
  };
  const rows = [
    gradeEntityOutcome(
      positive,
      "exa",
      foundOutcome({
        linkedin: positive.groundTruth.linkedin,
        github: positive.groundTruth.github,
        website: positive.groundTruth.website,
      })
    ),
    gradeEntityOutcome(negativeOnly, "exa", foundOutcome({})),
  ];
  const overall = summarizeCrossPlatform(rows).person.contenders.find(
    (c) => c.contenderId === "exa"
  )!.overall;
  assert.equal(overall.exactAllFoundEntities, 1);
  assert.equal(overall.exactAllFoundRate?.trials, 1);
  assert.equal(overall.absentTested, 1);
  assert.equal(overall.absentFabrications, 0);
});

test("resolveCheckpointState treats a unit stopped before its request as not sent", () => {
  const base = {
    unitId: "u",
    step: "smoke" as const,
    providerId: "exa" as const,
    entityId: "e",
    status: "failed" as const,
    startedAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:01Z",
    outcome: null,
  };
  assert.equal(
    resolveCheckpointState({
      ...base,
      reason: "Stopped before sending request.",
    }).kind,
    "not_sent"
  );
  assert.equal(
    resolveCheckpointState({
      ...base,
      reason: "Interrupted before sending request.",
    }).kind,
    "not_sent"
  );
  assert.equal(
    resolveCheckpointState({ ...base, reason: "Missing EXA_API_KEY." }).kind,
    "failed"
  );
});

test("a contender with nothing sent leaves no readable old preview behind", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entity = syntheticEntity("syn-person-x-1");
  const relPath =
    "benchmarks/.local/cross-platform/vendor-preview/run-smoke-exa.json";

  const sentOutcome = foundOutcome({ linkedin: entity.groundTruth.linkedin });
  const sent = await writeCrossPlatformVendorPreviews(root, "run-smoke", [
    {
      contenderId: "exa",
      entity,
      outcome: sentOutcome,
      grade: gradeEntityOutcome(entity, "exa", sentOutcome),
    },
  ]);
  assert.deepEqual(sent, [relPath]);

  const unsent = await writeCrossPlatformVendorPreviews(root, "run-smoke", [
    {
      contenderId: "exa",
      entity,
      outcome: null,
      grade: gradeEntityOutcome(entity, "exa", null, { notSent: true }),
    },
  ]);
  assert.deepEqual(unsent, []);
  const saved = JSON.parse(await readFile(join(root, relPath), "utf8"));
  assert.deepEqual(saved.rows, []);
  assert.equal(JSON.stringify(saved).includes(entity.seedValue), false);
});
