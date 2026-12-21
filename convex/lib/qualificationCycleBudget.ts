// Per-cycle qualification check cap (#163).
// When QUALIFICATION_CHECKS_PER_CYCLE is unset (or invalid), checks are uncapped
// so existing behavior is unchanged. When set to a positive integer, each
// prospecting cycle starts at most that many non-preview qualification checks;
// retries of prospects already counted in the current cycle do not double-count,
// and excess prospects remain pending to carry over into the next cycle.

export const QUALIFICATION_CHECKS_PER_CYCLE_MAX = 100_000;

export function resolveQualificationChecksPerCycle(
  raw: string | undefined = process.env.QUALIFICATION_CHECKS_PER_CYCLE
): number | null {
  const text = raw?.trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const limit = Number(text);
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > QUALIFICATION_CHECKS_PER_CYCLE_MAX
  ) {
    return null;
  }
  return limit;
}

export type CycleCheckBudgetDecision =
  | {
      allowed: true;
      shouldIncrement: false;
      cycleStartedAt: number;
    }
  | {
      allowed: true;
      shouldIncrement: true;
      nextCount: number;
      used: number;
      limit: number;
      cycleStartedAt: number;
    }
  | {
      allowed: false;
      shouldIncrement: false;
      used: number;
      limit: number;
      cycleStartedAt: number;
    };

export function computeNextCycleCheckBudgetState(args: {
  workspace: {
    prospectingWorkflowStartedAt?: number;
    qualificationChecksCycleStartedAt?: number;
    qualificationChecksCount?: number;
  };
  prospect: {
    origin?: string;
    qualificationCheckCountedCycleAt?: number;
  };
  limit: number;
}): CycleCheckBudgetDecision {
  const cycleStartedAt = args.workspace.prospectingWorkflowStartedAt ?? 0;
  if (args.prospect.origin === "setup_preview") {
    return { allowed: true, shouldIncrement: false, cycleStartedAt };
  }
  if (args.prospect.qualificationCheckCountedCycleAt === cycleStartedAt) {
    return { allowed: true, shouldIncrement: false, cycleStartedAt };
  }
  const used =
    args.workspace.qualificationChecksCycleStartedAt === cycleStartedAt
      ? (args.workspace.qualificationChecksCount ?? 0)
      : 0;
  if (used >= args.limit) {
    return {
      allowed: false,
      shouldIncrement: false,
      used,
      limit: args.limit,
      cycleStartedAt,
    };
  }
  return {
    allowed: true,
    shouldIncrement: true,
    nextCount: used + 1,
    used,
    limit: args.limit,
    cycleStartedAt,
  };
}
