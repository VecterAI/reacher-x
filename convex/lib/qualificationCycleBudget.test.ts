import { describe, expect, test } from "vitest";
import {
  buildKeywordStageMap,
  computeNextCycleCheckBudgetState,
  computeNextCycleOutcomeCounters,
  DEFAULT_QUALIFICATION_EARLY_STOP_MIN_CHECKS,
  DEFAULT_QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT,
  isQualificationCycleLowYieldStopped,
  rankPendingCarryoverProspects,
  resolveQualificationChecksPerCycle,
  resolveQualificationEarlyStopConfig,
  scorePendingCarryoverProspect,
} from "./qualificationCycleBudget";

describe("resolveQualificationChecksPerCycle", () => {
  test("returns null when unset or invalid", () => {
    expect(resolveQualificationChecksPerCycle(undefined)).toBeNull();
    expect(resolveQualificationChecksPerCycle("")).toBeNull();
    expect(resolveQualificationChecksPerCycle("0")).toBeNull();
    expect(resolveQualificationChecksPerCycle("-5")).toBeNull();
    expect(resolveQualificationChecksPerCycle("12.5")).toBeNull();
    expect(resolveQualificationChecksPerCycle("abc")).toBeNull();
  });

  test("parses valid positive integers", () => {
    expect(resolveQualificationChecksPerCycle("1")).toBe(1);
    expect(resolveQualificationChecksPerCycle(" 60 ")).toBe(60);
  });
});

describe("resolveQualificationEarlyStopConfig", () => {
  test("defaults when a cycle check cap is set and stays off when uncapped", () => {
    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: null,
        rawMinChecks: "",
      })
    ).toBeNull();

    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: 60,
        rawMinChecks: "",
        rawMinMatchRatePercent: "",
      })
    ).toEqual({
      minFinishedChecks: DEFAULT_QUALIFICATION_EARLY_STOP_MIN_CHECKS,
      minMatchRatePercent:
        DEFAULT_QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT,
    });
  });

  test("supports explicit disable via 0 and custom valid thresholds", () => {
    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: 60,
        rawMinChecks: "0",
      })
    ).toBeNull();

    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: 60,
        rawMinChecks: "25",
        rawMinMatchRatePercent: "0",
      })
    ).toBeNull();

    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: null,
        rawMinChecks: " 25 ",
        rawMinMatchRatePercent: "8",
      })
    ).toEqual({
      minFinishedChecks: 25,
      minMatchRatePercent: 8,
    });
  });

  test("rejects invalid min checks and falls back to default match rate percent", () => {
    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: 60,
        rawMinChecks: "abc",
      })
    ).toBeNull();

    expect(
      resolveQualificationEarlyStopConfig({
        checkLimit: 60,
        rawMinChecks: "20",
        rawMinMatchRatePercent: "150",
      })
    ).toEqual({
      minFinishedChecks: 20,
      minMatchRatePercent:
        DEFAULT_QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT,
    });
  });
});

describe("computeNextCycleCheckBudgetState", () => {
  test("allows setup_preview without consuming budget", () => {
    const decision = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
        qualificationCycleFinishedCount: 2,
        qualificationCycleQualifiedCount: 0,
      },
      prospect: { origin: "setup_preview" },
      limit: 2,
      earlyStop: { minFinishedChecks: 1, minMatchRatePercent: 5 },
    });
    expect(decision).toEqual({
      allowed: true,
      shouldIncrement: false,
      cycleStartedAt: 1000,
    });
  });

  test("does not double-count retries in the same cycle unless low-yield early stop is active", () => {
    const decision = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
        qualificationCycleFinishedCount: 2,
        qualificationCycleQualifiedCount: 1,
      },
      prospect: {
        origin: "workspace_discovery",
        qualificationCheckCountedCycleAt: 1000,
      },
      limit: 2,
      earlyStop: { minFinishedChecks: 1, minMatchRatePercent: 5 },
    });
    expect(decision).toEqual({
      allowed: true,
      shouldIncrement: false,
      cycleStartedAt: 1000,
    });

    const stopped = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
        qualificationCycleFinishedCount: 2,
        qualificationCycleQualifiedCount: 0,
      },
      prospect: {
        origin: "workspace_discovery",
        qualificationCheckCountedCycleAt: 1000,
      },
      limit: 2,
      earlyStop: { minFinishedChecks: 1, minMatchRatePercent: 5 },
    });
    expect(stopped).toEqual({
      allowed: false,
      shouldIncrement: false,
      reason: "low_yield_early_stop",
      used: 2,
      limit: 2,
      finished: 2,
      qualified: 0,
      cycleStartedAt: 1000,
    });
    expect(
      isQualificationCycleLowYieldStopped({
        workspace: {
          prospectingWorkflowStartedAt: 1000,
          qualificationChecksCycleStartedAt: 1000,
          qualificationCycleFinishedCount: 2,
          qualificationCycleQualifiedCount: 0,
        },
        earlyStop: { minFinishedChecks: 1, minMatchRatePercent: 5 },
      })
    ).toBe(true);
  });

  test("blocks once the cycle budget is exhausted and resets on new cycle", () => {
    const blocked = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
      },
      prospect: { origin: "workspace_discovery" },
      limit: 2,
    });
    expect(blocked).toEqual({
      allowed: false,
      shouldIncrement: false,
      reason: "cycle_cap",
      used: 2,
      limit: 2,
      finished: 0,
      qualified: 0,
      cycleStartedAt: 1000,
    });

    const reset = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 2000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
        qualificationCycleFinishedCount: 2,
        qualificationCycleQualifiedCount: 0,
      },
      prospect: {
        origin: "workspace_discovery",
        qualificationCheckCountedCycleAt: 1000,
      },
      limit: 2,
    });
    expect(reset).toEqual({
      allowed: true,
      shouldIncrement: true,
      nextCount: 1,
      used: 0,
      limit: 2,
      cycleStartedAt: 2000,
      resetCycleOutcomes: true,
    });
  });

  test("stops early below match rate threshold and continues at or above it", () => {
    const earlyStop = { minFinishedChecks: 20, minMatchRatePercent: 5 };

    const belowMinChecks = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 19,
        qualificationCycleFinishedCount: 19,
        qualificationCycleQualifiedCount: 0,
      },
      prospect: { origin: "workspace_discovery" },
      limit: 60,
      earlyStop,
    });
    expect(belowMinChecks.allowed).toBe(true);

    const stopped = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 20,
        qualificationCycleFinishedCount: 20,
        qualificationCycleQualifiedCount: 0,
      },
      prospect: { origin: "workspace_discovery" },
      limit: 60,
      earlyStop,
    });
    expect(stopped).toEqual({
      allowed: false,
      shouldIncrement: false,
      reason: "low_yield_early_stop",
      used: 20,
      limit: 60,
      finished: 20,
      qualified: 0,
      cycleStartedAt: 1000,
    });

    const atThreshold = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 20,
        qualificationCycleFinishedCount: 20,
        qualificationCycleQualifiedCount: 1,
      },
      prospect: { origin: "workspace_discovery" },
      limit: 60,
      earlyStop,
    });
    expect(atThreshold.allowed).toBe(true);
  });
});

describe("computeNextCycleOutcomeCounters", () => {
  test("counts initial pending transitions belonging to the active cycle", () => {
    expect(
      computeNextCycleOutcomeCounters({
        workspace: {
          prospectingWorkflowStartedAt: 1000,
          qualificationChecksCycleStartedAt: 1000,
          qualificationCycleFinishedCount: 2,
          qualificationCycleQualifiedCount: 1,
        },
        prospect: {
          origin: "workspace_discovery",
          qualificationStatus: "pending",
          qualificationCheckCountedCycleAt: 1000,
        },
        nextStatus: "qualified",
      })
    ).toEqual({
      qualificationChecksCycleStartedAt: 1000,
      qualificationCycleFinishedCount: 3,
      qualificationCycleQualifiedCount: 2,
    });

    expect(
      computeNextCycleOutcomeCounters({
        workspace: {
          prospectingWorkflowStartedAt: 1000,
          qualificationChecksCycleStartedAt: 1000,
          qualificationCycleFinishedCount: 2,
          qualificationCycleQualifiedCount: 1,
        },
        prospect: {
          origin: "workspace_discovery",
          qualificationStatus: undefined,
          qualificationCheckCountedCycleAt: 1000,
        },
        nextStatus: "disqualified",
      })
    ).toEqual({
      qualificationChecksCycleStartedAt: 1000,
      qualificationCycleFinishedCount: 3,
      qualificationCycleQualifiedCount: 1,
    });
  });

  test("ignores preview, already-terminal, and prior-cycle prospects", () => {
    const workspace = {
      prospectingWorkflowStartedAt: 2000,
      qualificationChecksCycleStartedAt: 2000,
      qualificationCycleFinishedCount: 0,
      qualificationCycleQualifiedCount: 0,
    };

    expect(
      computeNextCycleOutcomeCounters({
        workspace,
        prospect: {
          origin: "setup_preview",
          qualificationStatus: "pending",
          qualificationCheckCountedCycleAt: 2000,
        },
        nextStatus: "qualified",
      })
    ).toBeNull();

    expect(
      computeNextCycleOutcomeCounters({
        workspace,
        prospect: {
          origin: "workspace_discovery",
          qualificationStatus: "qualified",
          qualificationCheckCountedCycleAt: 2000,
        },
        nextStatus: "disqualified",
      })
    ).toBeNull();

    expect(
      computeNextCycleOutcomeCounters({
        workspace,
        prospect: {
          origin: "workspace_discovery",
          qualificationStatus: "pending",
          qualificationCheckCountedCycleAt: 1000,
        },
        nextStatus: "qualified",
      })
    ).toBeNull();
  });
});

describe("carryover ranking", () => {
  test("buildKeywordStageMap keeps the highest stage priority per query", () => {
    const stageMap = buildKeywordStageMap([
      { value: "AI Founder ", discoveryStage: "broad" },
      { value: "ai founder", discoveryStage: "strict" },
      { value: "ai founder", discoveryStage: "balanced" },
      { value: "saas cto", discoveryStage: "balanced" },
    ]);

    expect(stageMap.get("ai founder")).toBe("strict");
    expect(stageMap.get("saas cto")).toBe("balanced");
  });

  test("ranks strict multi-query prospects above broad and previously failed ones", () => {
    const stageMap = buildKeywordStageMap([
      { value: "strict query", discoveryStage: "strict" },
      { value: "balanced query", discoveryStage: "balanced" },
      { value: "broad query", discoveryStage: "broad" },
    ]);

    const broadOld = {
      _id: "p_broad",
      _creationTime: 100,
      matchedKeywords: ["broad query"],
    };
    const strictMulti = {
      _id: "p_strict_multi",
      _creationTime: 200,
      discoveryContext: {
        matchedQueries: ["strict query", "balanced query"],
        discoverySnippet: "Building AI infra",
      },
      evidencePosts: [{ id: "1" }, { id: "2" }],
    };
    const replyBalanced = {
      _id: "p_reply",
      _creationTime: 300,
      discoverySource: "conversation_reply",
      matchedKeywords: ["balanced query"],
      evidencePosts: [{ id: "1" }],
    };
    const failedStrict = {
      _id: "p_failed",
      _creationTime: 400,
      matchedKeywords: ["strict query"],
      qualificationLastFailure: { failedAt: 350 },
    };

    expect(
      scorePendingCarryoverProspect(strictMulti, stageMap)
    ).toBeGreaterThan(scorePendingCarryoverProspect(replyBalanced, stageMap));
    expect(
      scorePendingCarryoverProspect(replyBalanced, stageMap)
    ).toBeGreaterThan(scorePendingCarryoverProspect(failedStrict, stageMap));

    const ranked = rankPendingCarryoverProspects(
      [broadOld, failedStrict, replyBalanced, strictMulti],
      stageMap
    );
    expect(ranked.map((prospect) => prospect._id)).toEqual([
      "p_strict_multi",
      "p_reply",
      "p_failed",
      "p_broad",
    ]);
  });

  test("breaks ties by newer _creationTime without mutating input", () => {
    const older = { _id: "a", _creationTime: 100 };
    const newer = { _id: "b", _creationTime: 200 };
    const input = [older, newer];

    const ranked = rankPendingCarryoverProspects(input);
    expect(ranked.map((p) => p._id)).toEqual(["b", "a"]);
    expect(input.map((p) => p._id)).toEqual(["a", "b"]);
  });
});
