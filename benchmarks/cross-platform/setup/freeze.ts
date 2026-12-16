import { readFile } from "node:fs/promises";
import path from "node:path";
import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { seededRandom, shuffled } from "../../core/random";
import {
  assertMainDatasetSpec,
  datasetDigest,
  prepareCrossPlatformDataset,
} from "./dataset";
import {
  frozenCrossPlatformDatasetSchema,
  type CrossPlatformEntity,
  type DifficultyTier,
  type FrozenCrossPlatformDataset,
} from "./schema";
import type { PersonSeedType } from "../validation/normalize";

export type FreezeStep = "smoke" | "main";

export const CROSS_PLATFORM_LOCAL_DIR = "benchmarks/.local/cross-platform";
export const CROSS_PLATFORM_SOURCE_REL = `${CROSS_PLATFORM_LOCAL_DIR}/source/dataset.json`;

export function frozenDatasetRelativePath(step: FreezeStep): string {
  return `${CROSS_PLATFORM_LOCAL_DIR}/frozen/${step}.json`;
}

function pickUnique(
  candidates: readonly CrossPlatformEntity[],
  chosen: CrossPlatformEntity[],
  usedIds: Set<string>,
  random: () => number
): boolean {
  const available = candidates.filter((entity) => !usedIds.has(entity.id));
  if (available.length === 0) return false;
  const picked = shuffled(available, random)[0];
  usedIds.add(picked.id);
  chosen.push(picked);
  return true;
}

/**
 * Selects a balanced 10-entity smoke draw (7 people covering all 5 seed types,
 * all 3 difficulty tiers, and both absent-platform negatives + 3 companies across
 * both company seed types).
 */
export function selectSmokeEntities(
  entities: readonly CrossPlatformEntity[],
  seed: number
): CrossPlatformEntity[] {
  const random = seededRandom(seed);
  const people = entities.filter((entity) => entity.kind === "person");
  const companies = entities.filter((entity) => entity.kind === "company");

  const chosen: CrossPlatformEntity[] = [];
  const usedIds = new Set<string>();

  // Guarantee at least one absent-LinkedIn and one absent-X negative among people.
  // One person may cover both. Both picks always run so a seed keeps its draw.
  for (const absent of ["linkedin", "x"] as const) {
    const picked = pickUnique(
      people.filter((e) => e.absentPlatforms.includes(absent)),
      chosen,
      usedIds,
      random
    );
    if (!picked && !chosen.some((e) => e.absentPlatforms.includes(absent))) {
      throw new Error(
        `Cannot build smoke subset: no person with absentPlatforms=${absent}.`
      );
    }
  }

  // Cover all 5 person seed types.
  const requiredPersonSeeds: readonly PersonSeedType[] = [
    "x",
    "linkedin",
    "github",
    "web",
    "email",
  ];
  for (const seedType of requiredPersonSeeds) {
    if (chosen.some((e) => e.kind === "person" && e.seedType === seedType)) {
      continue;
    }
    const pool = people.filter((e) => e.seedType === seedType);
    if (!pickUnique(pool, chosen, usedIds, random)) {
      throw new Error(
        `Cannot build smoke subset: missing person entity for seedType=${seedType}.`
      );
    }
  }

  // Ensure every difficulty tier (easy, medium, hard) appears at least once across people.
  const tiers: readonly DifficultyTier[] = ["easy", "medium", "hard"];
  for (const tier of tiers) {
    if (chosen.some((e) => e.kind === "person" && e.tier === tier)) continue;
    const pool = people.filter((e) => e.tier === tier);
    if (!pickUnique(pool, chosen, usedIds, random)) {
      throw new Error(
        `Cannot build smoke subset: missing person tier=${tier}.`
      );
    }
  }

  // Fill up to 7 people total (prefer non-redundant tiers/seeds).
  while (chosen.filter((e) => e.kind === "person").length < 7) {
    if (!pickUnique(people, chosen, usedIds, random)) {
      throw new Error(
        "Cannot build smoke subset: fewer than 7 people available."
      );
    }
  }
  const smokePeople = chosen.slice(0, 7);

  // Pick 3 companies covering both x and linkedin seed types.
  const smokeCompanies: CrossPlatformEntity[] = [];
  const companyIds = new Set<string>();
  if (
    !pickUnique(
      companies.filter((c) => c.seedType === "x"),
      smokeCompanies,
      companyIds,
      random
    ) ||
    !pickUnique(
      companies.filter((c) => c.seedType === "linkedin"),
      smokeCompanies,
      companyIds,
      random
    )
  ) {
    throw new Error(
      "Cannot build smoke subset: requires both x and linkedin seeded companies."
    );
  }
  if (!pickUnique(companies, smokeCompanies, companyIds, random)) {
    throw new Error(
      "Cannot build smoke subset: fewer than 3 companies available."
    );
  }

  return [...smokePeople, ...smokeCompanies];
}

export async function loadSourceDataset(
  repositoryRoot: string,
  customSourcePath?: string
): Promise<CrossPlatformEntity[]> {
  let rawText: string;
  if (customSourcePath) {
    const resolved = path.isAbsolute(customSourcePath)
      ? customSourcePath
      : path.resolve(repositoryRoot, customSourcePath);
    rawText = await readFile(resolved, "utf8");
  } else {
    const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
    const priv = await store.readPrivate(CROSS_PLATFORM_SOURCE_REL);
    if (!priv) {
      throw new Error(
        `Missing source dataset at benchmarks/.local/cross-platform/${CROSS_PLATFORM_SOURCE_REL}.`
      );
    }
    rawText = priv;
  }
  const parsed: unknown = JSON.parse(rawText);
  if (!Array.isArray(parsed)) {
    throw new Error(
      "Source dataset file must contain a JSON array of entities."
    );
  }
  return prepareCrossPlatformDataset(parsed);
}

export type FreezeResult = Readonly<{
  step: FreezeStep;
  seed: number;
  digest: string;
  count: number;
  artifactPath: string;
  sha256: string;
  entities: readonly CrossPlatformEntity[];
}>;

/** Validates, draws, and writes the frozen dataset artifact under benchmarks/.local/cross-platform/frozen/. */
export async function freezeCrossPlatformDataset(
  repositoryRoot: string,
  options: Readonly<{
    step: FreezeStep;
    seed: number;
    sourcePath?: string;
    frozenAt?: string;
  }>
): Promise<FreezeResult> {
  const allEntities = await loadSourceDataset(
    repositoryRoot,
    options.sourcePath
  );
  if (options.step === "main") {
    assertMainDatasetSpec(allEntities);
  }

  const selected =
    options.step === "smoke"
      ? selectSmokeEntities(allEntities, options.seed)
      : shuffled(allEntities, seededRandom(options.seed));

  const digest = datasetDigest(selected);
  const frozen: FrozenCrossPlatformDataset = {
    step: options.step,
    seed: options.seed,
    frozenAt: options.frozenAt ?? new Date().toISOString(),
    digest,
    entities: selected,
  };

  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const ref = await store.withLock(() =>
    store.saveFrozenJson(frozenDatasetRelativePath(options.step), frozen)
  );

  return {
    step: options.step,
    seed: options.seed,
    digest,
    count: selected.length,
    artifactPath: ref.path,
    sha256: ref.sha256,
    entities: selected,
  };
}

export async function loadFrozenDataset(
  repositoryRoot: string,
  step: FreezeStep
): Promise<FrozenCrossPlatformDataset> {
  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const raw = await store.readPrivate(frozenDatasetRelativePath(step));
  if (!raw) {
    throw new Error(
      `Missing frozen dataset for step=${step}. Run --freeze ${step} first.`
    );
  }
  const parsed = frozenCrossPlatformDatasetSchema.parse(JSON.parse(raw));
  const actualDigest = datasetDigest(parsed.entities);
  if (actualDigest !== parsed.digest) {
    throw new Error(
      `Frozen dataset digest mismatch for step=${step}. Re-freeze before running.`
    );
  }
  if (step === "main") {
    assertMainDatasetSpec(parsed.entities);
  }
  return parsed;
}
