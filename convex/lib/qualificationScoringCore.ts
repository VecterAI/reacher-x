import type { Infer } from "convex/values";
import type {
  TargetingCriterion,
  WorkspaceTargetingSpec,
} from "./targetingSpecCore";
import type { qualificationCriterionResultValidator } from "../validators";

export interface QualificationScoreBreakdown {
  profileFit: number;
  signalQuality: number;
  intentStrength: number;
  recency: number;
  total: number;
}

export type QualificationCriterionResult = Infer<
  typeof qualificationCriterionResultValidator
>;

export type TargetingQualificationScore = {
  breakdown: QualificationScoreBreakdown;
  hardFailureCriterionIds: string[];
  qualified: boolean;
};

export type QualificationScoreComponents = Omit<
  QualificationScoreBreakdown,
  "total"
>;

export const QUALIFICATION_SCORE_MAXIMUMS = {
  profileFit: 30,
  signalQuality: 30,
  intentStrength: 25,
  recency: 15,
} as const;

/**
 * Workspaces that do not require dated activity or timing still reward recent
 * posts as a ranking bonus, while shifting weight into signal quality so strong
 * passive profiles qualify on concrete proof and thin profiles still fail.
 */
export const PROFILE_ELIGIBLE_SCORE_MAXIMUMS = {
  profileFit: 30,
  signalQuality: 40,
  intentStrength: 20,
  recency: 10,
} as const;

export function calculateQualificationScore(
  components: QualificationScoreComponents
): QualificationScoreBreakdown {
  const profileFit = Math.round(components.profileFit);
  const signalQuality = Math.round(components.signalQuality);
  const intentStrength = Math.round(components.intentStrength);
  const recency = Math.round(components.recency);

  return {
    profileFit,
    signalQuality,
    intentStrength,
    recency,
    total: profileFit + signalQuality + intentStrength + recency,
  };
}

export function createEmptyQualificationScoreBreakdown(): QualificationScoreBreakdown {
  return calculateQualificationScore({
    profileFit: 0,
    signalQuality: 0,
    intentStrength: 0,
    recency: 0,
  });
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function getVerdictValue(
  verdict: QualificationCriterionResult["verdict"]
): number {
  if (verdict === "matched") return 1;
  if (verdict === "partial") return 0.5;
  return 0;
}

function getWeightedRatio(args: {
  criteria: TargetingCriterion[];
  resultsById: Map<string, QualificationCriterionResult>;
  fallbackCriteria: TargetingCriterion[];
}): number {
  const criteria =
    args.criteria.length > 0 ? args.criteria : args.fallbackCriteria;
  const totalWeight = criteria.reduce(
    (sum, criterion) => sum + criterion.weight,
    0
  );
  if (totalWeight === 0) return 0;

  return clampUnit(
    criteria.reduce((sum, criterion) => {
      const result = args.resultsById.get(criterion.id);
      return (
        sum + criterion.weight * getVerdictValue(result?.verdict ?? "unknown")
      );
    }, 0) / totalWeight
  );
}

function getRequiredFoundationRatio(args: {
  requiredCriteria: TargetingCriterion[];
  fallbackCriteria: TargetingCriterion[];
  resultsById: Map<string, QualificationCriterionResult>;
}): number {
  if (args.requiredCriteria.length === 0) {
    return getWeightedRatio({
      criteria: args.fallbackCriteria,
      fallbackCriteria: args.fallbackCriteria,
      resultsById: args.resultsById,
    });
  }

  const foundation = Math.min(
    ...args.requiredCriteria.map((criterion) =>
      getVerdictValue(args.resultsById.get(criterion.id)?.verdict ?? "unknown")
    )
  );
  // Core fit supplies the foundation, but preferred profile attributes must
  // still change ranking. Mandatory failures are gated separately below.
  const profileFit = getWeightedRatio({
    criteria: args.fallbackCriteria,
    fallbackCriteria: args.fallbackCriteria,
    resultsById: args.resultsById,
  });
  return foundation * 0.75 + profileFit * 0.25;
}

/**
 * Workspaces with a required activity criterion or any timing criterion
 * explicitly evaluate dated social activity, so recency and multi-post depth
 * keep their full weights.
 */
function requiresActivityOrTiming(
  positiveCriteria: TargetingCriterion[]
): boolean {
  return positiveCriteria.some(
    (criterion) =>
      (criterion.kind === "required" && criterion.evidence === "activity") ||
      criterion.category === "timing"
  );
}

function getSupportedEvidenceStats(args: {
  criteria: TargetingCriterion[];
  resultsById: Map<string, QualificationCriterionResult>;
  allowImplicitProfileSupport: boolean;
  confidenceCap?: number;
}): {
  totalWeight: number;
  supportedWeight: number;
  confidenceWeight: number;
} {
  let totalWeight = 0;
  let supportedWeight = 0;
  let confidenceWeight = 0;

  for (const criterion of args.criteria) {
    totalWeight += criterion.weight;
    const result = args.resultsById.get(criterion.id);
    const verdictValue = getVerdictValue(result?.verdict ?? "unknown");
    const hasProof =
      result !== undefined &&
      (result.sourceIds.length > 0 ||
        (args.allowImplicitProfileSupport && criterion.evidence === "profile"));
    if (!result || verdictValue === 0 || !hasProof) continue;
    const confidence =
      args.confidenceCap !== undefined
        ? Math.min(clampUnit(result.confidence), args.confidenceCap)
        : clampUnit(result.confidence);
    supportedWeight += criterion.weight * verdictValue;
    confidenceWeight += criterion.weight * verdictValue * confidence;
  }

  return { totalWeight, supportedWeight, confidenceWeight };
}

function getEvidenceQuality(args: {
  criteria: TargetingCriterion[];
  resultsById: Map<string, QualificationCriterionResult>;
  supportedSourceCount: number;
  profileEligible: boolean;
}): number {
  if (args.supportedSourceCount === 0) return 0;
  const overall = getSupportedEvidenceStats({
    criteria: args.criteria,
    resultsById: args.resultsById,
    allowImplicitProfileSupport: args.profileEligible,
  });
  if (overall.totalWeight === 0) return 0;

  const coverage = overall.supportedWeight / overall.totalWeight;
  const overallConfidence =
    overall.supportedWeight > 0
      ? overall.confidenceWeight / overall.supportedWeight
      : 0;

  if (!args.profileEligible) {
    const evidenceDepth = Math.min(1, args.supportedSourceCount / 3);
    return clampUnit(
      coverage * 0.5 + overallConfidence * 0.35 + evidenceDepth * 0.15
    );
  }

  // A single detailed LinkedIn profile is valid proof when activity is not
  // required. Anchor quality on the weakest required criterion's proof so
  // strong language/location matches cannot mask a thin bare-headline role
  // match, and compute optional preference credit separately so unknown
  // preferences never drag down the required foundation.
  const requiredCriteria = args.criteria.filter(
    (criterion) => criterion.kind === "required"
  );
  const preferredCriteria = args.criteria.filter(
    (criterion) => criterion.kind !== "required"
  );
  const requiredStats = getSupportedEvidenceStats({
    criteria: requiredCriteria,
    resultsById: args.resultsById,
    allowImplicitProfileSupport: true,
  });
  const minRequiredConfidence =
    requiredCriteria.length > 0
      ? Math.min(
          ...requiredCriteria.map((criterion) => {
            const result = args.resultsById.get(criterion.id);
            const verdictValue = getVerdictValue(result?.verdict ?? "unknown");
            const hasProof =
              result !== undefined &&
              (result.sourceIds.length > 0 || criterion.evidence === "profile");
            return result && verdictValue > 0 && hasProof
              ? clampUnit(result.confidence)
              : 0;
          })
        )
      : overallConfidence;
  const baseConfidence =
    requiredStats.totalWeight > 0 ? minRequiredConfidence : overallConfidence;
  const preferredStats = getSupportedEvidenceStats({
    criteria: preferredCriteria,
    resultsById: args.resultsById,
    allowImplicitProfileSupport: true,
    confidenceCap:
      requiredStats.totalWeight > 0 ? minRequiredConfidence : undefined,
  });
  const overallConfidenceCoverage =
    overall.totalWeight > 0
      ? overall.confidenceWeight / overall.totalWeight
      : 0;
  const strictRequiredCoverage =
    requiredStats.totalWeight > 0
      ? minRequiredConfidence *
        (requiredStats.supportedWeight / requiredStats.totalWeight)
      : overallConfidenceCoverage;
  const preferredConfidenceCoverage =
    preferredStats.totalWeight > 0
      ? preferredStats.confidenceWeight / preferredStats.totalWeight
      : strictRequiredCoverage;
  const anchoredConfidenceCoverage =
    requiredStats.totalWeight > 0
      ? strictRequiredCoverage * 0.8 + preferredConfidenceCoverage * 0.2
      : overallConfidenceCoverage;
  const multiSourceBonus = Math.min(
    1,
    Math.max(0, args.supportedSourceCount - 1) / 2
  );

  return clampUnit(
    anchoredConfidenceCoverage * 0.4 +
      baseConfidence * 0.55 +
      multiSourceBonus * 0.05
  );
}

function getRecencyRatio(newestEvidenceAgeDays?: number): number {
  if (newestEvidenceAgeDays === undefined) return 0;
  if (newestEvidenceAgeDays <= 7) return 1;
  if (newestEvidenceAgeDays <= 30) return 0.85;
  if (newestEvidenceAgeDays <= 90) return 0.6;
  if (newestEvidenceAgeDays <= 365) return 0.3;
  return 0.1;
}

export function reconcileQualificationCriterionResults(args: {
  spec: WorkspaceTargetingSpec;
  results: QualificationCriterionResult[];
}): QualificationCriterionResult[] {
  const incomingById = new Map(
    args.results.map((result) => [result.criterionId, result])
  );

  return args.spec.criteria.map((criterion) => {
    const result = incomingById.get(criterion.id);
    if (!result) {
      return {
        criterionId: criterion.id,
        verdict: "unknown" as const,
        confidence: 0,
        rationale: "The evaluation did not return a result for this criterion.",
        sourceIds: [],
      };
    }

    const requiresVerifiedSource =
      criterion.evidence === "activity" ||
      (criterion.kind === "required" && criterion.evidence !== "profile");
    if (
      criterion.kind !== "exclusion" &&
      requiresVerifiedSource &&
      (result.verdict === "matched" || result.verdict === "partial") &&
      result.sourceIds.length === 0
    ) {
      return {
        ...result,
        verdict: "unknown" as const,
        confidence: 0,
        rationale:
          criterion.evidence === "activity"
            ? `${result.rationale} No verified activity source supports this criterion.`
            : `${result.rationale} No verified source supports this required criterion.`,
        sourceIds: [],
      };
    }

    return {
      ...result,
      confidence: clampUnit(result.confidence),
      sourceIds: Array.from(new Set(result.sourceIds)).slice(0, 10),
    };
  });
}

/**
 * Deterministic scoring over the workspace's own atomic criteria. The model
 * classifies evidence; it never assigns the final score or qualification flag.
 */
export function calculateTargetingQualificationScore(args: {
  spec: WorkspaceTargetingSpec;
  results: QualificationCriterionResult[];
  supportedSourceCount: number;
  newestEvidenceAgeDays?: number;
  isLikelyBot: boolean;
  threshold: number;
}): TargetingQualificationScore {
  const results = reconcileQualificationCriterionResults({
    spec: args.spec,
    results: args.results,
  });
  const resultsById = new Map(
    results.map((result) => [result.criterionId, result])
  );
  const positiveCriteria = args.spec.criteria.filter(
    (criterion) => criterion.kind !== "exclusion"
  );
  const requiredCriteria = positiveCriteria.filter(
    (criterion) => criterion.kind === "required"
  );
  const profileCriteria = positiveCriteria.filter(
    (criterion) => criterion.category === "profile_fit"
  );
  const intentCriteria = positiveCriteria.filter(
    (criterion) => criterion.category === "intent"
  );
  const timingCriteria = positiveCriteria.filter(
    (criterion) => criterion.category === "timing"
  );
  const profileEligible = !requiresActivityOrTiming(positiveCriteria);
  const scoreMaximums = profileEligible
    ? PROFILE_ELIGIBLE_SCORE_MAXIMUMS
    : QUALIFICATION_SCORE_MAXIMUMS;
  const profileFitRatio = getRequiredFoundationRatio({
    requiredCriteria,
    fallbackCriteria:
      profileCriteria.length > 0 ? profileCriteria : positiveCriteria,
    resultsById,
  });
  const rawIntentRatio = getWeightedRatio({
    criteria: intentCriteria,
    fallbackCriteria: positiveCriteria,
    resultsById,
  });
  const requiredIntentCriteria = intentCriteria.filter(
    (criterion) => criterion.kind === "required"
  );
  const allRequiredMatched =
    requiredCriteria.length > 0 &&
    requiredCriteria.every(
      (criterion) => resultsById.get(criterion.id)?.verdict === "matched"
    );
  const hasRequiredIntentFoundation =
    requiredIntentCriteria.length > 0 &&
    requiredIntentCriteria.every(
      (criterion) => resultsById.get(criterion.id)?.verdict === "matched"
    );
  const intentRatio =
    hasRequiredIntentFoundation ||
    (profileEligible &&
      requiredIntentCriteria.length === 0 &&
      allRequiredMatched)
      ? 0.75 + rawIntentRatio * 0.25
      : rawIntentRatio;
  const nonProfileEvidenceCriteria = positiveCriteria.filter(
    (criterion) => criterion.evidence !== "profile"
  );
  // Profile-eligible specs always evaluate evidence across all positive
  // criteria (independent of which individual criteria cite sources) so citing
  // a negative profile result cannot abruptly shift the denominator.
  const evidenceCriteria =
    nonProfileEvidenceCriteria.length === 0 || profileEligible
      ? positiveCriteria
      : nonProfileEvidenceCriteria;
  const recencyRatio =
    timingCriteria.length > 0
      ? Math.max(
          getWeightedRatio({
            criteria: timingCriteria,
            fallbackCriteria: positiveCriteria,
            resultsById,
          }),
          getRecencyRatio(args.newestEvidenceAgeDays) * 0.75
        )
      : getRecencyRatio(args.newestEvidenceAgeDays);
  const signalQualityRatio = getEvidenceQuality({
    criteria: evidenceCriteria,
    resultsById,
    supportedSourceCount: args.supportedSourceCount,
    profileEligible,
  });
  const breakdown = calculateQualificationScore({
    profileFit: scoreMaximums.profileFit * profileFitRatio,
    signalQuality: scoreMaximums.signalQuality * signalQualityRatio,
    intentStrength: scoreMaximums.intentStrength * intentRatio,
    recency: scoreMaximums.recency * recencyRatio,
  });

  const hardFailureCriterionIds = args.spec.criteria.flatMap((criterion) => {
    const result = resultsById.get(criterion.id);
    if (!result) return [criterion.id];
    if (criterion.kind === "required" && result.verdict !== "matched") {
      return [criterion.id];
    }
    if (
      criterion.kind === "exclusion" &&
      result.verdict === "matched" &&
      result.confidence >= 0.7
    ) {
      return [criterion.id];
    }
    return [];
  });
  if (args.isLikelyBot) hardFailureCriterionIds.push("authenticity");
  if (args.supportedSourceCount === 0) {
    hardFailureCriterionIds.push("verified_evidence");
  }

  return {
    breakdown,
    hardFailureCriterionIds,
    qualified:
      breakdown.total >= args.threshold && hardFailureCriterionIds.length === 0,
  };
}
