import assert from "node:assert/strict";
import test from "node:test";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import type {
  CrossPlatformEntity,
  LookupOutcome,
} from "../../cross-platform/setup/schema";
import { gradeEntityOutcome } from "../../cross-platform/validation/grade";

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
