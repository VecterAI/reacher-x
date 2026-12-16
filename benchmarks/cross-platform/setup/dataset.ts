import {
  canonicalJson,
  hashBytes,
  type JsonValue,
} from "../../core/setup/manifest";
import {
  normalizeEmail,
  normalizeProfileUrl,
  TARGET_PLATFORMS,
  type EntityKind,
  type TargetPlatform,
} from "../validation/normalize";
import {
  crossPlatformEntitySchema,
  crossPlatformSeedSchema,
  type CrossPlatformEntity,
  type CrossPlatformSeed,
  type DifficultyTier,
} from "./schema";

export const EXPECTED_MAIN_COUNTS = {
  total: 85,
  person: 65,
  company: 20,
  personBySeed: {
    x: 20,
    linkedin: 20,
    github: 10,
    web: 10,
    email: 5,
  },
  companyBySeed: {
    x: 10,
    linkedin: 10,
  },
  minAbsentLinkedinPeople: 3,
  minAbsentXPeople: 3,
} as const;

function toJsonSafe(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonSafe(item));
  }
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [key, val] of Object.entries(value)) {
      if (val !== undefined) out[key] = toJsonSafe(val);
    }
    return out;
  }
  return String(value);
}

export function datasetDigest(
  entities: readonly CrossPlatformEntity[]
): string {
  return hashBytes(canonicalJson(toJsonSafe(entities)));
}

/**
 * Builds the strict single-seed adapter input, ensuring zero hidden profiles,
 * ground-truth URLs, notes, or entity names leak into contender requests.
 */
export function toSeedInput(entity: CrossPlatformEntity): CrossPlatformSeed {
  return crossPlatformSeedSchema.parse({
    entityId: entity.id,
    kind: entity.kind,
    seedType: entity.seedType,
    seedPlatform: entity.seedPlatform,
    tier: entity.tier,
    seedValue: entity.seedValue,
  });
}

function normalizeTruthMap(
  rawTruth: CrossPlatformEntity["groundTruth"],
  kind: EntityKind,
  entityId: string
): CrossPlatformEntity["groundTruth"] {
  const normalized: Partial<Record<TargetPlatform, string>> = {};
  for (const platform of TARGET_PLATFORMS) {
    const raw = rawTruth[platform];
    if (!raw) continue;
    const parsed = normalizeProfileUrl(platform, raw, kind);
    if (!parsed || parsed.kindMismatch) {
      throw new Error(
        `Entity ${entityId} has invalid ${kind} URL on ${platform}: ${raw}`
      );
    }
    normalized[platform] = parsed.url;
  }
  return normalized;
}

function validateAndNormalizeEntity(raw: unknown): CrossPlatformEntity {
  const entity = crossPlatformEntitySchema.parse(raw);
  const groundTruth = normalizeTruthMap(
    entity.groundTruth,
    entity.kind,
    entity.id
  );

  let normalizedSeed: string;
  if (entity.seedType === "email") {
    if (entity.seedPlatform !== null) {
      throw new Error(
        `Email seed entity ${entity.id} must set seedPlatform=null.`
      );
    }
    const email = normalizeEmail(entity.seedValue);
    if (!email) {
      throw new Error(`Entity ${entity.id} has an invalid seed email.`);
    }
    normalizedSeed = email;
  } else {
    if (!entity.seedPlatform) {
      throw new Error(
        `Entity ${entity.id} with seedType=${entity.seedType} requires seedPlatform.`
      );
    }
    const expectedPlatform =
      entity.seedType === "web" ? entity.seedPlatform : entity.seedType;
    if (entity.seedPlatform !== expectedPlatform) {
      throw new Error(
        `Entity ${entity.id} has mismatched seedType=${entity.seedType} and seedPlatform=${entity.seedPlatform}.`
      );
    }
    const parsedSeed = normalizeProfileUrl(
      entity.seedPlatform,
      entity.seedValue,
      entity.kind
    );
    if (!parsedSeed || parsedSeed.kindMismatch) {
      throw new Error(
        `Entity ${entity.id} has invalid seed URL for ${entity.seedPlatform}: ${entity.seedValue}`
      );
    }
    normalizedSeed = parsedSeed.url;
  }

  for (const absent of entity.absentPlatforms) {
    if (entity.seedPlatform === absent) {
      throw new Error(
        `Entity ${entity.id} lists its seed platform ${absent} in absentPlatforms.`
      );
    }
    if (groundTruth[absent]) {
      throw new Error(
        `Entity ${entity.id} lists ${absent} in both groundTruth and absentPlatforms.`
      );
    }
  }

  const targetCount = TARGET_PLATFORMS.filter(
    (platform) =>
      platform !== entity.seedPlatform && Boolean(groundTruth[platform])
  ).length;
  if (targetCount === 0 && entity.absentPlatforms.length === 0) {
    throw new Error(
      `Entity ${entity.id} has no target platforms and no absentPlatforms negative checks.`
    );
  }

  if (entity.kind === "person") {
    return {
      ...entity,
      seedValue: normalizedSeed,
      groundTruth,
    };
  }
  return {
    ...entity,
    seedValue: normalizedSeed,
    groundTruth,
  };
}

/** Validates, normalizes, and checks duplicate invariants across any entity set. */
export function prepareCrossPlatformDataset(
  rawEntities: readonly unknown[]
): CrossPlatformEntity[] {
  const seenIds = new Set<string>();
  const seenSeeds = new Set<string>();
  const seenNonEmailAnchors = new Set<string>();
  const seenEmailAnchors = new Set<string>();
  const normalized: CrossPlatformEntity[] = [];

  for (const raw of rawEntities) {
    const entity = validateAndNormalizeEntity(raw);
    if (seenIds.has(entity.id)) {
      throw new Error(`Duplicate entity id detected: ${entity.id}`);
    }
    seenIds.add(entity.id);

    const seedKey = `${entity.kind}:${entity.seedType}:${entity.seedValue}`;
    if (seenSeeds.has(seedKey)) {
      throw new Error(`Duplicate seed detected for ${entity.id}: ${seedKey}`);
    }
    seenSeeds.add(seedKey);

    for (const anchor of ["linkedin", "x", "github"] as const) {
      // A seed URL anchors the entity even when ground truth omits it.
      const urls = new Set<string>();
      const truthUrl = entity.groundTruth[anchor];
      if (truthUrl) urls.add(truthUrl);
      if (entity.seedPlatform === anchor) urls.add(entity.seedValue);
      for (const url of urls) {
        const anchorKey = `${entity.kind}:${anchor}:${url}`;
        if (entity.seedType === "email") {
          if (seenNonEmailAnchors.has(anchorKey)) {
            throw new Error(
              `Duplicate ${anchor} profile shared between email and non-email entities (${entity.id}): ${url}`
            );
          }
          seenEmailAnchors.add(anchorKey);
        } else {
          if (
            seenNonEmailAnchors.has(anchorKey) ||
            seenEmailAnchors.has(anchorKey)
          ) {
            throw new Error(
              `Duplicate ${anchor} profile shared across entities (${entity.id}): ${url}`
            );
          }
          seenNonEmailAnchors.add(anchorKey);
        }
      }
    }
    normalized.push(entity);
  }

  return normalized;
}

export type DatasetBreakdown = Readonly<{
  total: number;
  personCount: number;
  companyCount: number;
  personBySeed: Record<string, number>;
  companyBySeed: Record<string, number>;
  personByTier: Record<DifficultyTier, number>;
  companyByTier: Record<DifficultyTier, number>;
  absentLinkedinPeople: number;
  absentXPeople: number;
  absentOtherCount: number;
}>;

export function summarizeDatasetCounts(
  entities: readonly CrossPlatformEntity[]
): DatasetBreakdown {
  const personBySeed: Record<string, number> = {
    x: 0,
    linkedin: 0,
    github: 0,
    web: 0,
    email: 0,
  };
  const companyBySeed: Record<string, number> = {
    x: 0,
    linkedin: 0,
  };
  const personByTier: Record<DifficultyTier, number> = {
    easy: 0,
    medium: 0,
    hard: 0,
  };
  const companyByTier: Record<DifficultyTier, number> = {
    easy: 0,
    medium: 0,
    hard: 0,
  };
  let personCount = 0;
  let companyCount = 0;
  let absentLinkedinPeople = 0;
  let absentXPeople = 0;
  let absentOtherCount = 0;

  for (const entity of entities) {
    if (entity.kind === "person") {
      personCount += 1;
      personBySeed[entity.seedType] = (personBySeed[entity.seedType] ?? 0) + 1;
      personByTier[entity.tier] += 1;
      if (entity.absentPlatforms.includes("linkedin"))
        absentLinkedinPeople += 1;
      if (entity.absentPlatforms.includes("x")) absentXPeople += 1;
      for (const absent of entity.absentPlatforms) {
        if (absent !== "linkedin" && absent !== "x") absentOtherCount += 1;
      }
    } else {
      companyCount += 1;
      companyBySeed[entity.seedType] =
        (companyBySeed[entity.seedType] ?? 0) + 1;
      companyByTier[entity.tier] += 1;
      absentOtherCount += entity.absentPlatforms.length;
    }
  }

  return {
    total: entities.length,
    personCount,
    companyCount,
    personBySeed,
    companyBySeed,
    personByTier,
    companyByTier,
    absentLinkedinPeople,
    absentXPeople,
    absentOtherCount,
  };
}

/** Verifies the exact 85-entity Benchmark #172 distribution and negative checks. */
export function assertMainDatasetSpec(
  entities: readonly CrossPlatformEntity[]
): DatasetBreakdown {
  const summary = summarizeDatasetCounts(entities);
  if (summary.total !== EXPECTED_MAIN_COUNTS.total) {
    throw new Error(
      `Expected ${EXPECTED_MAIN_COUNTS.total} entities, got ${summary.total}.`
    );
  }
  if (summary.personCount !== EXPECTED_MAIN_COUNTS.person) {
    throw new Error(
      `Expected ${EXPECTED_MAIN_COUNTS.person} person entities, got ${summary.personCount}.`
    );
  }
  if (summary.companyCount !== EXPECTED_MAIN_COUNTS.company) {
    throw new Error(
      `Expected ${EXPECTED_MAIN_COUNTS.company} company entities, got ${summary.companyCount}.`
    );
  }
  for (const [seed, expected] of Object.entries(
    EXPECTED_MAIN_COUNTS.personBySeed
  )) {
    const actual = summary.personBySeed[seed] ?? 0;
    if (actual !== expected) {
      throw new Error(
        `Expected ${expected} person entities with seedType=${seed}, got ${actual}.`
      );
    }
  }
  for (const [seed, expected] of Object.entries(
    EXPECTED_MAIN_COUNTS.companyBySeed
  )) {
    const actual = summary.companyBySeed[seed] ?? 0;
    if (actual !== expected) {
      throw new Error(
        `Expected ${expected} company entities with seedType=${seed}, got ${actual}.`
      );
    }
  }
  if (
    summary.absentLinkedinPeople < EXPECTED_MAIN_COUNTS.minAbsentLinkedinPeople
  ) {
    throw new Error(
      `Expected at least ${EXPECTED_MAIN_COUNTS.minAbsentLinkedinPeople} absent-LinkedIn negative people, got ${summary.absentLinkedinPeople}.`
    );
  }
  if (summary.absentXPeople < EXPECTED_MAIN_COUNTS.minAbsentXPeople) {
    throw new Error(
      `Expected at least ${EXPECTED_MAIN_COUNTS.minAbsentXPeople} absent-X negative people, got ${summary.absentXPeople}.`
    );
  }
  for (const tier of ["easy", "medium", "hard"] as const) {
    if (summary.personByTier[tier] === 0) {
      throw new Error(`Person dataset is missing tier=${tier}.`);
    }
  }
  return summary;
}
