import { wilson, type ProportionEstimate } from "../../core/analysis/stats";
import { CONTENDER_CATALOG } from "../providers/catalog";
import {
  PROVIDER_CATEGORIES,
  PROVIDER_IDS,
  type DifficultyTier,
  type ProviderCategory,
  type ProviderId,
} from "../setup/schema";
import {
  COMPANY_SEED_TYPES,
  PERSON_SEED_TYPES,
  TARGET_PLATFORMS,
  type EntityKind,
  type SeedType,
  type TargetPlatform,
} from "../validation/normalize";
import type { GradedEntityResult } from "../validation/grade";

export type SliceMetrics = Readonly<{
  applicableEntities: number;
  executedCalls: number;
  completedCalls: number;
  notSentCount: number;
  errorCount: number;
  timeoutCount: number;
  ambiguousCount: number;
  expectedTargets: number;
  matchedTargets: number;
  recall: ProportionEstimate | null;
  scoredPredictions: number;
  wrongEntities: number;
  wrongEntityRate: ProportionEstimate | null;
  absentTested: number;
  absentFabrications: number;
  absentFabricationRate: ProportionEstimate | null;
  unverifiedExtras: number;
  exactAllFoundEntities: number;
  exactAllFoundRate: ProportionEstimate | null;
  depthMatchedEntities: number;
  meanDepthScore: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  pricedCalls: number;
  unpricedCalls: number;
  totalCostUsd: number | null;
  costPerCorrectProfileUsd: number | null;
  uncreditedCalls: number;
  totalCredits: number | null;
  creditsPerCorrectProfile: number | null;
}>;

export type SeedSlice = Readonly<{
  seedType: SeedType;
  metrics: SliceMetrics;
}>;

export type PlatformSlice = Readonly<{
  platform: TargetPlatform;
  metrics: SliceMetrics;
}>;

export type ContenderTrackSummary = Readonly<{
  contenderId: ProviderId;
  contenderLabel: string;
  category: ProviderCategory;
  kind: EntityKind;
  supported: boolean;
  overall: SliceMetrics;
  seedSlices: readonly SeedSlice[];
  byTier: Readonly<Record<DifficultyTier, SliceMetrics>>;
  platformSlices: readonly PlatformSlice[];
}>;

export type CategoryTrackSummary = Readonly<{
  category: ProviderCategory;
  kind: EntityKind;
  metrics: SliceMetrics;
}>;

export type TrackSummary = Readonly<{
  kind: EntityKind;
  entityCount: number;
  contenders: readonly ContenderTrackSummary[];
  categories: readonly CategoryTrackSummary[];
}>;

export type CrossPlatformSummary = Readonly<{
  person: TrackSummary;
  company: TrackSummary;
}>;

export function percentile(
  values: readonly number[],
  p: number
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const weight = index - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

/** A provider error outcome, or a unit that threw without saving one. */
function isErrorRow(row: GradedEntityResult): boolean {
  return row.status === "error" || row.status === "failed";
}

export function summarizeSlice(
  rows: readonly GradedEntityResult[]
): SliceMetrics {
  const executed = rows.filter((r) => !r.notSent);
  const notSentCount = rows.length - executed.length;
  const completedCalls = executed.filter(
    (r) => r.status === "found" || r.status === "not_found"
  ).length;
  const errorCount = executed.filter(isErrorRow).length;
  const timeoutCount = executed.filter((r) => r.status === "timeout").length;
  const ambiguousCount = executed.filter(
    (r) => r.status === "ambiguous"
  ).length;

  let expectedTargets = 0;
  let matchedTargets = 0;
  let scoredPredictions = 0;
  let wrongEntities = 0;
  let absentTested = 0;
  let absentFabrications = 0;
  let unverifiedExtras = 0;
  let exactAllFoundEntities = 0;

  const depthScores: number[] = [];
  const latencies: number[] = [];
  let pricedCalls = 0;
  let unpricedCalls = 0;
  let sumUsd = 0;
  let anyCredits = false;
  let sumCredits = 0;
  let uncreditedCalls = 0;

  for (const row of rows) {
    if (row.notSent) continue;
    expectedTargets += row.expectedTargets;
    matchedTargets += row.matchedTargets;
    scoredPredictions += row.scoredPredictions;
    wrongEntities += row.wrongEntities;
    absentTested += row.absentTested;
    absentFabrications += row.absentFabrications;
    unverifiedExtras += row.unverifiedExtras;
    if (row.exactAllFound) exactAllFoundEntities += 1;
    if (row.depthMatched && row.depthScore !== null) {
      depthScores.push(row.depthScore);
    }
    if (row.durationMs !== null) {
      latencies.push(row.durationMs);
    }
    if (row.costUsd !== null) {
      pricedCalls += 1;
      sumUsd += row.costUsd;
    } else {
      unpricedCalls += 1;
    }
    if (row.credits !== null) {
      anyCredits = true;
      sumCredits += row.credits;
    } else {
      uncreditedCalls += 1;
    }
  }

  const applicableEntities = executed.length;
  // Negative-only entities have no positive target, so they cannot be all-found.
  const exactAllFoundTrials = executed.filter(
    (r) => r.expectedTargets > 0
  ).length;
  const totalCostUsd = pricedCalls > 0 ? Number(sumUsd.toFixed(6)) : null;
  const costPerCorrectProfileUsd =
    totalCostUsd !== null && unpricedCalls === 0 && matchedTargets > 0
      ? Number((totalCostUsd / matchedTargets).toFixed(6))
      : null;

  const totalCredits = anyCredits ? Number(sumCredits.toFixed(4)) : null;
  // A partial credit total over every hit would understate the rate.
  const creditsPerCorrectProfile =
    totalCredits !== null && uncreditedCalls === 0 && matchedTargets > 0
      ? Number((totalCredits / matchedTargets).toFixed(4))
      : null;

  const meanDepthScore =
    depthScores.length > 0
      ? Number(
          (
            depthScores.reduce((acc, v) => acc + v, 0) / depthScores.length
          ).toFixed(4)
        )
      : null;

  return {
    applicableEntities,
    executedCalls: executed.length,
    completedCalls,
    notSentCount,
    errorCount,
    timeoutCount,
    ambiguousCount,
    expectedTargets,
    matchedTargets,
    recall:
      expectedTargets > 0 ? wilson(matchedTargets, expectedTargets) : null,
    scoredPredictions,
    wrongEntities,
    wrongEntityRate:
      scoredPredictions > 0 ? wilson(wrongEntities, scoredPredictions) : null,
    absentTested,
    absentFabrications,
    absentFabricationRate:
      absentTested > 0 ? wilson(absentFabrications, absentTested) : null,
    unverifiedExtras,
    exactAllFoundEntities,
    exactAllFoundRate:
      exactAllFoundTrials > 0
        ? wilson(exactAllFoundEntities, exactAllFoundTrials)
        : null,
    depthMatchedEntities: depthScores.length,
    meanDepthScore,
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
    pricedCalls,
    unpricedCalls,
    totalCostUsd,
    costPerCorrectProfileUsd,
    uncreditedCalls,
    totalCredits,
    creditsPerCorrectProfile,
  };
}

function summarizePlatformSlice(
  rows: readonly GradedEntityResult[],
  platform: TargetPlatform
): SliceMetrics {
  // A row seeded on this platform received it as input, so it is not a call here.
  const platformRows = rows.filter((r) => r.seedPlatform !== platform);
  const executed = platformRows.filter((r) => !r.notSent);
  let expectedTargets = 0;
  let matchedTargets = 0;
  let wrongEntities = 0;
  let absentTested = 0;
  let absentFabrications = 0;
  let unverifiedExtras = 0;
  let entitiesWithPlatformTarget = 0;

  for (const row of executed) {
    const checks = row.platformChecks.filter((c) => c.platform === platform);
    if (checks.length === 0) continue;
    for (const check of checks) {
      if (check.expectedUrl) {
        expectedTargets += 1;
        entitiesWithPlatformTarget += 1;
      }
      if (check.verdict === "matched") matchedTargets += 1;
      else if (
        check.verdict === "wrong_target" ||
        check.verdict === "invalid_url"
      ) {
        wrongEntities += 1;
      } else if (check.verdict === "absent_confirmed") {
        absentTested += 1;
      } else if (check.verdict === "absent_fabrication") {
        wrongEntities += 1;
        absentTested += 1;
        absentFabrications += 1;
      } else if (check.verdict === "unverified_extra") {
        unverifiedExtras += 1;
      }
    }
  }

  const scoredPredictions = matchedTargets + wrongEntities;
  return {
    applicableEntities: entitiesWithPlatformTarget,
    executedCalls: executed.length,
    completedCalls: executed.filter(
      (r) => r.status === "found" || r.status === "not_found"
    ).length,
    notSentCount: platformRows.length - executed.length,
    errorCount: executed.filter(isErrorRow).length,
    timeoutCount: executed.filter((r) => r.status === "timeout").length,
    ambiguousCount: executed.filter((r) => r.status === "ambiguous").length,
    expectedTargets,
    matchedTargets,
    recall:
      expectedTargets > 0 ? wilson(matchedTargets, expectedTargets) : null,
    scoredPredictions,
    wrongEntities,
    wrongEntityRate:
      scoredPredictions > 0 ? wilson(wrongEntities, scoredPredictions) : null,
    absentTested,
    absentFabrications,
    absentFabricationRate:
      absentTested > 0 ? wilson(absentFabrications, absentTested) : null,
    unverifiedExtras,
    exactAllFoundEntities: matchedTargets,
    exactAllFoundRate:
      expectedTargets > 0 ? wilson(matchedTargets, expectedTargets) : null,
    depthMatchedEntities: 0,
    meanDepthScore: null,
    latencyP50Ms: null,
    latencyP95Ms: null,
    pricedCalls: 0,
    unpricedCalls: executed.length,
    totalCostUsd: null,
    costPerCorrectProfileUsd: null,
    uncreditedCalls: executed.length,
    totalCredits: null,
    creditsPerCorrectProfile: null,
  };
}

function summarizeTrack(
  rows: readonly GradedEntityResult[],
  kind: EntityKind
): TrackSummary {
  const trackRows = rows.filter((r) => r.kind === kind);
  const uniqueEntities = new Set(trackRows.map((r) => r.entityId)).size;
  const seedTypes: readonly string[] =
    kind === "person" ? PERSON_SEED_TYPES : COMPANY_SEED_TYPES;

  const contenders: ContenderTrackSummary[] = PROVIDER_IDS.map(
    (contenderId) => {
      const spec = CONTENDER_CATALOG[contenderId];
      const supported =
        kind === "company"
          ? spec.tracks.company.supported
          : spec.tracks.person.supported;
      const cRows = trackRows.filter((r) => r.contenderId === contenderId);

      const seedSlices: SeedSlice[] = seedTypes.map((seedType) => ({
        seedType: seedType as SeedType,
        metrics: summarizeSlice(cRows.filter((r) => r.seedType === seedType)),
      }));

      const byTier = {
        easy: summarizeSlice(cRows.filter((r) => r.tier === "easy")),
        medium: summarizeSlice(cRows.filter((r) => r.tier === "medium")),
        hard: summarizeSlice(cRows.filter((r) => r.tier === "hard")),
      };

      const platformSlices: PlatformSlice[] = TARGET_PLATFORMS.map(
        (platform) => ({
          platform,
          metrics: summarizePlatformSlice(cRows, platform),
        })
      );

      return {
        contenderId,
        contenderLabel: spec.displayName,
        category: spec.category,
        kind,
        supported,
        overall: summarizeSlice(cRows),
        seedSlices,
        byTier,
        platformSlices,
      };
    }
  );

  const categories: CategoryTrackSummary[] = PROVIDER_CATEGORIES.map(
    (category) => {
      const catIds = new Set(
        PROVIDER_IDS.filter((id) => CONTENDER_CATALOG[id].category === category)
      );
      const catRows = trackRows.filter((r) =>
        catIds.has(r.contenderId as ProviderId)
      );
      const metrics = summarizeSlice(catRows);
      // Each provider bills in its own credit unit, so credits never sum across providers.
      const creditedProviders = new Set(
        catRows
          .filter((r) => !r.notSent && r.credits !== null)
          .map((r) => r.contenderId)
      );
      return {
        category,
        kind,
        metrics:
          creditedProviders.size > 1
            ? { ...metrics, totalCredits: null, creditsPerCorrectProfile: null }
            : metrics,
      };
    }
  );

  return {
    kind,
    entityCount: uniqueEntities,
    contenders,
    categories,
  };
}

/**
 * Computes all benchmark metrics strictly separated by track (people vs companies),
 * contender category, seed type, difficulty tier, and target platform.
 */
export function summarizeCrossPlatform(
  gradedResults: readonly GradedEntityResult[]
): CrossPlatformSummary {
  return {
    person: summarizeTrack(gradedResults, "person"),
    company: summarizeTrack(gradedResults, "company"),
  };
}
