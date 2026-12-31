// Per-cycle qualification check cap, low-yield early stop, and best-first
// pending carryover ranking (#163).
// When QUALIFICATION_CHECKS_PER_CYCLE is unset (or invalid), checks are uncapped
// so existing behavior is unchanged. When set to a positive integer:
// - Each prospecting cycle starts at most that many non-preview checks.
// - Retries of prospects already counted in the current cycle do not double-count.
// - Low-yield early stop halts new checks once enough checks finish in the cycle
//   with a match rate below the configured percent (default 5% after 30 checks;
//   set QUALIFICATION_EARLY_STOP_MIN_CHECKS=0 to disable).
// - Excess pending prospects carry over to the next cycle ranked best-first.

export const QUALIFICATION_CHECKS_PER_CYCLE_MAX = 100_000;
export const DEFAULT_QUALIFICATION_EARLY_STOP_MIN_CHECKS = 30;
export const DEFAULT_QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT = 5;
export const DEFAULT_EARLY_STOP_CARRYOVER_LIMIT = 60;

export type QualificationEarlyStopConfig = {
  minFinishedChecks: number;
  minMatchRatePercent: number;
};

export type CarryoverDiscoveryStage = "strict" | "balanced" | "broad";

const DISCOVERY_STAGE_PRIORITY: Record<CarryoverDiscoveryStage, number> = {
  strict: 30,
  balanced: 15,
  broad: 0,
};

function parsePositiveIntInRange(
  raw: string | undefined,
  min: number,
  max: number
): number | null {
  const text = raw?.trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

export function resolveQualificationChecksPerCycle(
  raw: string | undefined = process.env.QUALIFICATION_CHECKS_PER_CYCLE
): number | null {
  return parsePositiveIntInRange(raw, 1, QUALIFICATION_CHECKS_PER_CYCLE_MAX);
}

/**
 * Resolves low-yield early stop thresholds for the current prospecting cycle.
 * Defaults to 30 finished checks and 5% match rate when a cycle check cap is
 * configured; stays disabled when uncapped unless explicitly configured.
 * Setting QUALIFICATION_EARLY_STOP_MIN_CHECKS=0 explicitly disables it.
 */
export function resolveQualificationEarlyStopConfig(args?: {
  checkLimit?: number | null;
  rawMinChecks?: string;
  rawMinMatchRatePercent?: string;
}): QualificationEarlyStopConfig | null {
  const rawMinChecks =
    args?.rawMinChecks ?? process.env.QUALIFICATION_EARLY_STOP_MIN_CHECKS;
  const trimmedMinChecks = rawMinChecks?.trim();
  if (trimmedMinChecks === "0") return null;

  let minFinishedChecks: number;
  if (!trimmedMinChecks) {
    if (args?.checkLimit === null || args?.checkLimit === undefined) {
      return null;
    }
    minFinishedChecks = DEFAULT_QUALIFICATION_EARLY_STOP_MIN_CHECKS;
  } else {
    const parsed = parsePositiveIntInRange(
      trimmedMinChecks,
      1,
      QUALIFICATION_CHECKS_PER_CYCLE_MAX
    );
    if (parsed === null) return null;
    minFinishedChecks = parsed;
  }

  const rawMinMatchRate =
    args?.rawMinMatchRatePercent ??
    process.env.QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT;
  if (rawMinMatchRate?.trim() === "0") return null;
  const minMatchRatePercent =
    parsePositiveIntInRange(rawMinMatchRate, 1, 100) ??
    DEFAULT_QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT;

  return { minFinishedChecks, minMatchRatePercent };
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
      limit: number | null;
      cycleStartedAt: number;
      resetCycleOutcomes: boolean;
    }
  | {
      allowed: false;
      shouldIncrement: false;
      reason: "cycle_cap" | "low_yield_early_stop";
      used: number;
      limit: number | null;
      finished: number;
      qualified: number;
      cycleStartedAt: number;
    };

/**
 * True when the active prospecting cycle has finished enough non-preview
 * checks and its current match rate is below the configured minimum.
 */
export function isQualificationCycleLowYieldStopped(args: {
  workspace: {
    prospectingWorkflowStartedAt?: number;
    qualificationChecksCycleStartedAt?: number;
    qualificationCycleFinishedCount?: number;
    qualificationCycleQualifiedCount?: number;
  };
  earlyStop: QualificationEarlyStopConfig | null | undefined;
}): boolean {
  if (!args.earlyStop) return false;
  const cycleStartedAt = args.workspace.prospectingWorkflowStartedAt ?? 0;
  const isSameCycle =
    args.workspace.qualificationChecksCycleStartedAt === cycleStartedAt;
  const finished = isSameCycle
    ? (args.workspace.qualificationCycleFinishedCount ?? 0)
    : 0;
  const qualified = isSameCycle
    ? (args.workspace.qualificationCycleQualifiedCount ?? 0)
    : 0;
  return (
    finished >= args.earlyStop.minFinishedChecks &&
    qualified * 100 < finished * args.earlyStop.minMatchRatePercent
  );
}

export function computeNextCycleCheckBudgetState(args: {
  workspace: {
    prospectingWorkflowStartedAt?: number;
    qualificationChecksCycleStartedAt?: number;
    qualificationChecksCount?: number;
    qualificationCycleFinishedCount?: number;
    qualificationCycleQualifiedCount?: number;
  };
  prospect: {
    origin?: string;
    qualificationCheckCountedCycleAt?: number;
  };
  limit: number | null;
  earlyStop?: QualificationEarlyStopConfig | null;
}): CycleCheckBudgetDecision {
  const cycleStartedAt = args.workspace.prospectingWorkflowStartedAt ?? 0;
  if (args.prospect.origin === "setup_preview") {
    return { allowed: true, shouldIncrement: false, cycleStartedAt };
  }
  const isSameCycle =
    args.workspace.qualificationChecksCycleStartedAt === cycleStartedAt;
  const used = isSameCycle ? (args.workspace.qualificationChecksCount ?? 0) : 0;
  const finished = isSameCycle
    ? (args.workspace.qualificationCycleFinishedCount ?? 0)
    : 0;
  const qualified = isSameCycle
    ? (args.workspace.qualificationCycleQualifiedCount ?? 0)
    : 0;

  if (
    isQualificationCycleLowYieldStopped({
      workspace: args.workspace,
      earlyStop: args.earlyStop,
    })
  ) {
    return {
      allowed: false,
      shouldIncrement: false,
      reason: "low_yield_early_stop",
      used,
      limit: args.limit,
      finished,
      qualified,
      cycleStartedAt,
    };
  }

  if (args.prospect.qualificationCheckCountedCycleAt === cycleStartedAt) {
    return { allowed: true, shouldIncrement: false, cycleStartedAt };
  }

  if (args.limit !== null && used >= args.limit) {
    return {
      allowed: false,
      shouldIncrement: false,
      reason: "cycle_cap",
      used,
      limit: args.limit,
      finished,
      qualified,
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
    resetCycleOutcomes: !isSameCycle,
  };
}

/**
 * Computes the next finished/qualified counters for a workspace when a
 * non-preview prospect from the current cycle finishes its initial
 * qualification transition out of pending.
 */
export function computeNextCycleOutcomeCounters(args: {
  workspace: {
    prospectingWorkflowStartedAt?: number;
    qualificationChecksCycleStartedAt?: number;
    qualificationCycleFinishedCount?: number;
    qualificationCycleQualifiedCount?: number;
  };
  prospect: {
    origin?: string;
    qualificationStatus?: string;
    qualificationCheckCountedCycleAt?: number;
  };
  nextStatus: "pending" | "qualified" | "disqualified";
}): {
  qualificationChecksCycleStartedAt: number;
  qualificationCycleFinishedCount: number;
  qualificationCycleQualifiedCount: number;
} | null {
  if (args.prospect.origin === "setup_preview") return null;
  if (
    args.prospect.qualificationStatus !== undefined &&
    args.prospect.qualificationStatus !== "pending"
  ) {
    return null;
  }
  if (args.nextStatus !== "qualified" && args.nextStatus !== "disqualified") {
    return null;
  }
  const cycleStartedAt = args.workspace.prospectingWorkflowStartedAt ?? 0;
  if (args.prospect.qualificationCheckCountedCycleAt !== cycleStartedAt) {
    return null;
  }

  const isSameCycle =
    args.workspace.qualificationChecksCycleStartedAt === cycleStartedAt;
  const finished =
    (isSameCycle ? (args.workspace.qualificationCycleFinishedCount ?? 0) : 0) +
    1;
  const qualified =
    (isSameCycle ? (args.workspace.qualificationCycleQualifiedCount ?? 0) : 0) +
    (args.nextStatus === "qualified" ? 1 : 0);

  return {
    qualificationChecksCycleStartedAt: cycleStartedAt,
    qualificationCycleFinishedCount: finished,
    qualificationCycleQualifiedCount: qualified,
  };
}

export type CarryoverRankableProspect = {
  _id: string;
  _creationTime?: number;
  discoverySource?: string;
  discoveryContext?: {
    matchedQueries?: string[];
    linkedinHeadline?: string;
    discoverySnippet?: string;
  };
  matchedKeywords?: string[];
  evidencePosts?: unknown[];
  qualificationProfileData?: unknown;
  qualificationLastFailure?: unknown;
};

function normalizeQueryKey(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Builds a case-insensitive map from social query value to its highest
 * discovery stage priority (strict > balanced > broad).
 */
export function buildKeywordStageMap(
  keywords: ReadonlyArray<{
    value: string;
    discoveryStage?: CarryoverDiscoveryStage;
  }>
): Map<string, CarryoverDiscoveryStage> {
  const stageMap = new Map<string, CarryoverDiscoveryStage>();
  for (const keyword of keywords) {
    if (!keyword.discoveryStage) continue;
    const key = normalizeQueryKey(keyword.value);
    if (!key) continue;
    const existing = stageMap.get(key);
    if (
      !existing ||
      DISCOVERY_STAGE_PRIORITY[keyword.discoveryStage] >
        DISCOVERY_STAGE_PRIORITY[existing]
    ) {
      stageMap.set(key, keyword.discoveryStage);
    }
  }
  return stageMap;
}

/**
 * Scores a pending prospect for next-cycle carryover priority using only
 * discovery-time signals (no extra provider or AI calls).
 */
export function scorePendingCarryoverProspect(
  prospect: CarryoverRankableProspect,
  keywordStageByQuery?: ReadonlyMap<string, CarryoverDiscoveryStage>
): number {
  const uniqueQueries = new Set<string>();
  for (const query of prospect.discoveryContext?.matchedQueries ?? []) {
    const key = normalizeQueryKey(query);
    if (key) uniqueQueries.add(key);
  }
  for (const query of prospect.matchedKeywords ?? []) {
    const key = normalizeQueryKey(query);
    if (key) uniqueQueries.add(key);
  }

  let stageScore = 0;
  if (keywordStageByQuery) {
    for (const queryKey of uniqueQueries) {
      const stage = keywordStageByQuery.get(queryKey);
      if (stage) {
        stageScore = Math.max(stageScore, DISCOVERY_STAGE_PRIORITY[stage]);
      }
    }
  }

  const multiQueryScore = Math.min(Math.max(0, uniqueQueries.size - 1), 3) * 20;
  const evidenceCount = prospect.evidencePosts?.length ?? 0;
  const evidenceScore = evidenceCount >= 2 ? 20 : evidenceCount === 1 ? 10 : 0;
  const provenanceScore =
    prospect.discoverySource === "conversation_reply" ? 15 : 0;
  const contextScore =
    prospect.discoveryContext?.linkedinHeadline ||
    prospect.discoveryContext?.discoverySnippet ||
    prospect.qualificationProfileData
      ? 10
      : 0;
  const failurePenalty = prospect.qualificationLastFailure ? -25 : 0;

  return (
    stageScore +
    multiQueryScore +
    evidenceScore +
    provenanceScore +
    contextScore +
    failurePenalty
  );
}

/**
 * Returns pending prospects ordered best-first for carryover qualification.
 * Ties break by newer _creationTime, then stable _id ordering.
 */
export function rankPendingCarryoverProspects<
  T extends CarryoverRankableProspect,
>(
  prospects: readonly T[],
  keywordStageByQuery?: ReadonlyMap<string, CarryoverDiscoveryStage>
): T[] {
  return prospects
    .map((prospect) => ({
      prospect,
      score: scorePendingCarryoverProspect(prospect, keywordStageByQuery),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const creationDiff =
        (b.prospect._creationTime ?? 0) - (a.prospect._creationTime ?? 0);
      if (creationDiff !== 0) return creationDiff;
      return String(a.prospect._id).localeCompare(String(b.prospect._id));
    })
    .map((entry) => entry.prospect);
}
