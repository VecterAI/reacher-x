// Pure decision logic for the Jev qualification pre-filter (shadow/enforce).
// The filter may only act on hard-fail signals measured to be safe on stored
// verdicts; soft judgment stays with the qualification model.

import type { JevAnswer } from "./jevClient";
import { hasUsableQualificationProfileData } from "./linkedinEvidenceReuseCore";
import type {
  TargetingCriterion,
  WorkspaceTargetingSpec,
} from "./targetingSpecCore";
import { getNestedRecord, isRecord } from "./typeGuards";

const JEV_IDENTITY_KEYS = ["id_str", "id", "urn", "profileID"] as const;

function isNonEmptyRealId(value: unknown): boolean {
  if (
    typeof value !== "string" &&
    !(typeof value === "number" && Number.isFinite(value))
  ) {
    return false;
  }
  const trimmed = String(value).trim();
  return trimmed.length > 0 && trimmed !== "0";
}

function getJevFallbackProfile(data: unknown): Record<string, unknown> {
  const prospectData = isRecord(data) ? data : {};
  return (
    getNestedRecord(prospectData, "user") ??
    getNestedRecord(prospectData, "author") ??
    prospectData
  );
}

/**
 * Extract valid non-placeholder identity strings from the fallback profile
 * (`data.user ?? data.author ?? data`) so author matching keeps working when
 * `qualificationProfileData` uses a different ID format (e.g. `ACo...` vs
 * `urn:li:fsd_profile:ACo...`).
 */
export function getJevFallbackAuthorIds(data: unknown): string[] {
  const fallbackProfile = getJevFallbackProfile(data);
  const seen = new Set<string>();
  for (const key of JEV_IDENTITY_KEYS) {
    const value = fallbackProfile[key];
    if (isNonEmptyRealId(value)) {
      seen.add(String(value).trim());
    }
  }
  return [...seen];
}

/**
 * Resolve the prospect profile record passed to Jev pre-filter and replay eval.
 * Prefers richer `qualificationProfileData` when usable while preserving valid
 * identity fields from `data`, because LinkdAPI `qualificationProfileData` can
 * carry `id: "0"` or omit `profileID`, which breaks
 * `prepareQualificationCandidates` author matching.
 */
export function resolveJevProspectProfileData(args: {
  data: unknown;
  qualificationProfileData?: unknown;
}): Record<string, unknown> {
  const fallbackProfile = getJevFallbackProfile(args.data);

  if (!hasUsableQualificationProfileData(args.qualificationProfileData)) {
    return fallbackProfile;
  }

  const merged: Record<string, unknown> = {
    ...fallbackProfile,
    ...args.qualificationProfileData,
  };
  for (const key of JEV_IDENTITY_KEYS) {
    if (
      !isNonEmptyRealId(args.qualificationProfileData[key]) &&
      isNonEmptyRealId(fallbackProfile[key])
    ) {
      merged[key] = fallbackProfile[key];
    }
  }
  return merged;
}

export const JEV_PREFILTER_HARD_FAIL_CONFIDENCE = 0.9;
export const JEV_PREFILTER_BOT_CONFIDENCE = 0.9;

const TENURE_OR_EXPERIENCE_PATTERN =
  /(?:\b(?:\d+\+?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)(?:[\s-]+(?:one|two|three|four|five|six|seven|eight|nine))?(?:[\s-]+(?:or\s+more|plus))?[\s-]+years?\b|\btenure\b|\byears?\s+of\s+experience\b|\bseniority\s+duration\b|\bwork\s+history\s+length\b)/i;

/**
 * Skip pre-filter kills on tenure/years-of-experience criteria until role-date
 * extraction is reliable (#161/#165).
 */
export function isTenureOrExperienceCriterion(
  criterion: TargetingCriterion
): boolean {
  const haystack = `${criterion.label} ${criterion.description}`;
  return TENURE_OR_EXPERIENCE_PATTERN.test(haystack);
}

/**
 * Whether a criterion is eligible for Jev pre-filter hard-fail checks given
 * whether post evidence is available.
 */
export function isJevPrefilterCriterionEligible(
  criterion: TargetingCriterion,
  hasPosts: boolean
): boolean {
  if (criterion.kind !== "exclusion" && criterion.kind !== "required") {
    return false;
  }
  if (isTenureOrExperienceCriterion(criterion)) {
    return false;
  }
  if (!hasPosts && criterion.evidence === "activity") {
    return false;
  }
  return true;
}

export type JevPrefilterSignalReason = {
  kind: "exclusion_match" | "required_miss" | "likely_bot";
  criterionId?: string;
  probability: number;
};

export type JevPrefilterDecision = {
  decision: "would_kill" | "would_pass";
  reasons: JevPrefilterSignalReason[];
  /** Compact machine-readable codes for storage: e.g. "exclusion:comp_fit@0.95". */
  reasonCodes: string[];
  botProbability: number;
};

function getChoiceProbability(answer: JevAnswer): number | undefined {
  if (answer.type !== "choice") return undefined;
  if (typeof answer.confidence === "number") return answer.confidence;
  return answer.probabilities?.[answer.choice];
}

export function evaluateJevHardFailSignals(args: {
  targetingSpec: WorkspaceTargetingSpec;
  answers: Record<string, JevAnswer>;
  hasPosts?: boolean;
}): JevPrefilterDecision {
  const hasPosts = args.hasPosts ?? true;
  const reasons: JevPrefilterSignalReason[] = [];

  const botAnswer = args.answers.likely_bot;
  const botProbability =
    botAnswer && botAnswer.type === "noul"
      ? Math.min(1, Math.max(0, botAnswer.noul))
      : 0;
  if (botProbability >= JEV_PREFILTER_BOT_CONFIDENCE) {
    reasons.push({ kind: "likely_bot", probability: botProbability });
  }

  for (const criterion of args.targetingSpec.criteria) {
    if (!isJevPrefilterCriterionEligible(criterion, hasPosts)) continue;
    const answer = args.answers[`criterion_${criterion.id}`];
    if (!answer || answer.type !== "choice") continue;
    const probability = getChoiceProbability(answer);
    if (
      probability === undefined ||
      probability < JEV_PREFILTER_HARD_FAIL_CONFIDENCE
    ) {
      continue;
    }
    if (criterion.kind === "exclusion" && answer.choice === "matched") {
      reasons.push({
        kind: "exclusion_match",
        criterionId: criterion.id,
        probability,
      });
    }
    if (criterion.kind === "required" && answer.choice === "not_matched") {
      reasons.push({
        kind: "required_miss",
        criterionId: criterion.id,
        probability,
      });
    }
  }

  return {
    decision: reasons.length > 0 ? "would_kill" : "would_pass",
    reasons,
    reasonCodes: reasons.map((reason) =>
      reason.criterionId
        ? `${reason.kind === "exclusion_match" ? "exclusion" : "required"}:${reason.criterionId}@${reason.probability.toFixed(2)}`
        : `bot@${reason.probability.toFixed(2)}`
    ),
    botProbability,
  };
}
