import type {
  CompanyDepth,
  CrossPlatformEntity,
  LookupOutcome,
  PersonDepth,
} from "../setup/schema";
import {
  normalizeProfileUrl,
  TARGET_PLATFORMS,
  urlsMatchForPlatform,
  type EntityKind,
  type TargetPlatform,
} from "./normalize";

/**
 * failed: the unit threw and no outcome was saved.
 * ambiguous: the unit started but never finished, so dispatch and spend are unknown.
 */
export type UnresolvedState = "failed" | "ambiguous";
export type GradedStatus =
  | LookupOutcome["status"]
  | "not_sent"
  | UnresolvedState;

export type PlatformVerdict =
  | "matched"
  | "missed"
  | "wrong_target"
  | "absent_confirmed"
  | "absent_fabrication"
  | "invalid_url"
  | "unverified_extra";

export type PlatformCheck = Readonly<{
  platform: TargetPlatform;
  verdict: PlatformVerdict;
  candidateUrl: string | null;
  expectedUrl: string | null;
}>;

export type GradedEntityResult = Readonly<{
  entityId: string;
  kind: EntityKind;
  tier: CrossPlatformEntity["tier"];
  seedType: CrossPlatformEntity["seedType"];
  seedPlatform: CrossPlatformEntity["seedPlatform"];
  contenderId: string;
  notSent: boolean;
  status: GradedStatus;
  durationMs: number | null;
  credits: number | null;
  costUsd: number | null;
  servedBy: string | null;
  expectedTargets: number;
  matchedTargets: number;
  missedTargets: number;
  wrongEntities: number;
  scoredPredictions: number;
  absentTested: number;
  absentFabrications: number;
  unverifiedExtras: number;
  exactAllFound: boolean;
  depthMatched: boolean;
  depthHits: number | null;
  depthScore: number | null;
  platformChecks: readonly PlatformCheck[];
}>;

const EMPTY_DEPTH_TOKENS = new Set([
  "",
  "-",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "unknown",
  "not available",
  "not found",
]);

function isMeaningfulText(
  value: string | null | undefined,
  minLength: number
): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (EMPTY_DEPTH_TOKENS.has(trimmed.toLowerCase())) return false;
  return trimmed.length >= minLength;
}

function isPersonDepth(
  depth: LookupOutcome["depth"],
  kind: EntityKind
): depth is PersonDepth {
  return kind === "person" && depth !== null && "currentRole" in depth;
}

function isCompanyDepth(
  depth: LookupOutcome["depth"],
  kind: EntityKind
): depth is CompanyDepth {
  return kind === "company" && depth !== null && "industry" in depth;
}

export function scoreProfileDepth(
  kind: EntityKind,
  depth: LookupOutcome["depth"]
): { hits: number; score: number } {
  if (!depth) return { hits: 0, score: 0 };
  if (isPersonDepth(depth, kind)) {
    let hits = 0;
    if (isMeaningfulText(depth.currentRole, 3)) hits += 1;
    if (isMeaningfulText(depth.location, 2)) hits += 1;
    if (isMeaningfulText(depth.bio, 15)) hits += 1;
    if (isMeaningfulText(depth.careerOrEducation, 8)) hits += 1;
    return { hits, score: hits / 4 };
  }
  if (isCompanyDepth(depth, kind)) {
    let hits = 0;
    if (isMeaningfulText(depth.industry, 3)) hits += 1;
    if (isMeaningfulText(depth.sizeOrStage, 2)) hits += 1;
    if (isMeaningfulText(depth.headquarters, 2)) hits += 1;
    if (isMeaningfulText(depth.description, 15)) hits += 1;
    return { hits, score: hits / 4 };
  }
  return { hits: 0, score: 0 };
}

/**
 * Evaluates a contender's outcome against frozen ground truth with zero paid
 * verifier calls. Exact seed platforms are excluded from target scoring.
 */
export function gradeEntityOutcome(
  entity: CrossPlatformEntity,
  contenderId: string,
  outcome: LookupOutcome | null,
  options?: Readonly<{ notSent?: boolean; unresolved?: UnresolvedState }>
): GradedEntityResult {
  const notSent = Boolean(options?.notSent);
  const unresolved = notSent ? null : (options?.unresolved ?? null);
  if (outcome === null && !notSent && !unresolved) {
    throw new Error(
      `Cannot grade ${contenderId} on ${entity.id} without an outcome: mark it not_sent, failed or ambiguous.`
    );
  }
  const scored = notSent || unresolved ? null : outcome;
  const checks: PlatformCheck[] = [];
  let expectedTargets = 0;
  let matchedTargets = 0;
  let missedTargets = 0;
  let wrongEntities = 0;
  let absentTested = 0;
  let absentFabrications = 0;
  let unverifiedExtras = 0;

  for (const platform of TARGET_PLATFORMS) {
    // Seed platform is supplied as input, never scored as a discovery target.
    if (platform === entity.seedPlatform) continue;

    const isAbsent = entity.absentPlatforms.includes(platform);
    // With no primary truth, the first alternate stands in as the expected URL.
    // An alternate never turns a platform marked absent into a target.
    const alternates = isAbsent
      ? []
      : (entity.alternateTruth?.[platform] ?? []);
    const expectedUrl = entity.groundTruth[platform] ?? alternates[0] ?? null;
    const acceptedUrls = expectedUrl
      ? [...new Set([expectedUrl, ...alternates])]
      : [];
    const candidateRaw = scored ? (scored.profiles[platform] ?? null) : null;

    if (expectedUrl) expectedTargets += 1;
    // A unit with no response cannot confirm that a platform is absent.
    if (isAbsent && !unresolved) absentTested += 1;

    if (!candidateRaw) {
      if (expectedUrl) {
        missedTargets += 1;
        checks.push({
          platform,
          verdict: "missed",
          candidateUrl: null,
          expectedUrl,
        });
      } else if (isAbsent && !unresolved) {
        checks.push({
          platform,
          verdict: "absent_confirmed",
          candidateUrl: null,
          expectedUrl: null,
        });
      }
      continue;
    }

    const normalized = normalizeProfileUrl(platform, candidateRaw, entity.kind);
    if (!normalized || normalized.kindMismatch) {
      wrongEntities += 1;
      if (expectedUrl) missedTargets += 1;
      if (isAbsent) absentFabrications += 1;
      checks.push({
        platform,
        verdict: isAbsent
          ? "absent_fabrication"
          : expectedUrl
            ? "wrong_target"
            : "invalid_url",
        candidateUrl: candidateRaw,
        expectedUrl,
      });
      continue;
    }

    if (expectedUrl) {
      if (
        urlsMatchForPlatform(platform, candidateRaw, acceptedUrls, entity.kind)
      ) {
        matchedTargets += 1;
        checks.push({
          platform,
          verdict: "matched",
          candidateUrl: normalized.url,
          expectedUrl,
        });
      } else {
        wrongEntities += 1;
        missedTargets += 1;
        checks.push({
          platform,
          verdict: "wrong_target",
          candidateUrl: normalized.url,
          expectedUrl,
        });
      }
      continue;
    }

    if (isAbsent) {
      wrongEntities += 1;
      absentFabrications += 1;
      checks.push({
        platform,
        verdict: "absent_fabrication",
        candidateUrl: normalized.url,
        expectedUrl: null,
      });
      continue;
    }

    unverifiedExtras += 1;
    checks.push({
      platform,
      verdict: "unverified_extra",
      candidateUrl: normalized.url,
      expectedUrl: null,
    });
  }

  const scoredPredictions = matchedTargets + wrongEntities;
  const exactAllFound =
    scored !== null &&
    expectedTargets > 0 &&
    matchedTargets === expectedTargets &&
    wrongEntities === 0;

  // Score metadata richness only when at least one non-seed profile matched accurately.
  const depthMatched = scored !== null && matchedTargets > 0;
  const depthResult =
    depthMatched && scored
      ? scoreProfileDepth(entity.kind, scored.depth)
      : null;

  return {
    entityId: entity.id,
    kind: entity.kind,
    tier: entity.tier,
    seedType: entity.seedType,
    seedPlatform: entity.seedPlatform,
    contenderId,
    notSent,
    status: notSent ? "not_sent" : (unresolved ?? scored?.status ?? "error"),
    durationMs: scored?.durationMs ?? null,
    credits: scored?.credits ?? null,
    costUsd: scored?.costUsd ?? null,
    servedBy: scored?.servedBy ?? null,
    expectedTargets,
    matchedTargets,
    missedTargets,
    wrongEntities,
    scoredPredictions,
    absentTested,
    absentFabrications,
    unverifiedExtras,
    exactAllFound,
    depthMatched,
    depthHits: depthResult?.hits ?? null,
    depthScore: depthResult?.score ?? null,
    platformChecks: checks,
  };
}
