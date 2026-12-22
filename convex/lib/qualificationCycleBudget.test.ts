import { describe, expect, test } from "vitest";
import {
  computeNextCycleCheckBudgetState,
  resolveQualificationChecksPerCycle,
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

describe("computeNextCycleCheckBudgetState", () => {
  test("allows setup_preview without consuming budget", () => {
    const decision = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
      },
      prospect: { origin: "setup_preview" },
      limit: 2,
    });
    expect(decision).toEqual({
      allowed: true,
      shouldIncrement: false,
      cycleStartedAt: 1000,
    });
  });

  test("does not double-count retries in the same cycle", () => {
    const decision = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 1000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
      },
      prospect: {
        origin: "workspace_discovery",
        qualificationCheckCountedCycleAt: 1000,
      },
      limit: 2,
    });
    expect(decision).toEqual({
      allowed: true,
      shouldIncrement: false,
      cycleStartedAt: 1000,
    });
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
      used: 2,
      limit: 2,
      cycleStartedAt: 1000,
    });

    const reset = computeNextCycleCheckBudgetState({
      workspace: {
        prospectingWorkflowStartedAt: 2000,
        qualificationChecksCycleStartedAt: 1000,
        qualificationChecksCount: 2,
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
    });
  });
});
