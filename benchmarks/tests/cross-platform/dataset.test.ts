import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSyntheticCrossPlatformEntities } from "../../cross-platform/dryRun/synthetic";
import {
  assertMainDatasetSpec,
  datasetDigest,
  prepareCrossPlatformDataset,
  toSeedInput,
} from "../../cross-platform/setup/dataset";
import {
  freezeCrossPlatformDataset,
  loadFrozenDataset,
  selectSmokeEntities,
} from "../../cross-platform/setup/freeze";
import type { PersonSeedType } from "../../cross-platform/validation/normalize";

function buildFull85SyntheticDataset(): Record<string, unknown>[] {
  const entities: Record<string, unknown>[] = [];
  const personCounts: ReadonlyArray<readonly [PersonSeedType, number]> = [
    ["x", 20],
    ["linkedin", 20],
    ["github", 10],
    ["web", 10],
    ["email", 5],
  ];
  const tiers = ["easy", "medium", "hard"] as const;
  let seq = 0;

  for (const [seedType, count] of personCounts) {
    for (let i = 0; i < count; i++) {
      seq += 1;
      const tier = tiers[seq % 3];
      const slug = `syn-p-${seedType}-${i + 1}`;
      const isAbsentLi = seedType === "x" && i < 3;
      const isAbsentX = seedType === "linkedin" && i < 3;

      const groundTruth: Record<string, string> = {};
      if (!isAbsentLi) {
        groundTruth.linkedin = `https://www.linkedin.com/in/${slug}`;
      }
      if (!isAbsentX) {
        groundTruth.x = `https://x.com/${slug.replace(/-/g, "")}`;
      }
      groundTruth.github = `https://github.com/${slug}`;
      groundTruth.website = `https://${slug}.example.invalid`;

      const seedPlatform =
        seedType === "email" ? null : seedType === "web" ? "website" : seedType;
      const seedValue =
        seedType === "email"
          ? `${slug}@syntest.invalid`
          : groundTruth[seedPlatform ?? "website"];

      entities.push({
        id: slug,
        kind: "person",
        name: `Synthetic Person ${seq}`,
        seedType,
        seedPlatform,
        seedValue,
        tier,
        seedBioIsolated: tier !== "easy",
        groundTruth,
        absentPlatforms: isAbsentLi ? ["linkedin"] : isAbsentX ? ["x"] : [],
      });
    }
  }

  for (let i = 0; i < 20; i++) {
    const seedType = i < 10 ? "x" : "linkedin";
    const tier = tiers[i % 3];
    const slug = `syn-c-${seedType}-${i + 1}`;
    const groundTruth = {
      x: `https://x.com/${slug.replace(/-/g, "")}`,
      linkedin: `https://www.linkedin.com/company/${slug}`,
      website: `https://${slug}.example.invalid`,
    };
    entities.push({
      id: slug,
      kind: "company",
      name: `Synthetic Company ${i + 1}`,
      seedType,
      seedPlatform: seedType,
      seedValue: groundTruth[seedType],
      tier,
      seedBioIsolated: tier !== "easy",
      groundTruth,
      absentPlatforms: [],
    });
  }

  return entities;
}

test("toSeedInput strips names, notes, and hidden ground-truth platforms", () => {
  const entities = buildSyntheticCrossPlatformEntities();
  for (const entity of entities) {
    const seed = toSeedInput(entity);
    const json = JSON.stringify(seed);
    assert.ok(!("name" in seed));
    assert.ok(!("groundTruth" in seed));
    assert.ok(!json.includes(entity.name));
  }
});

test("prepareCrossPlatformDataset rejects duplicates and conflicting absentPlatforms", () => {
  const base = buildFull85SyntheticDataset();
  assert.equal(
    assertMainDatasetSpec(prepareCrossPlatformDataset(base)).total,
    85
  );

  const dup = [...base, { ...base[0], id: "syn-dup-id" }];
  assert.throws(() => prepareCrossPlatformDataset(dup), /Duplicate/);

  const conflict = base.map((item, idx) =>
    idx === 5 ? { ...item, absentPlatforms: ["linkedin"] } : item
  );
  assert.throws(
    () => prepareCrossPlatformDataset(conflict),
    /both groundTruth and absentPlatforms/
  );

  // Distinct email seeds for the same owner share anchors cleanly, whereas email + non-email collisions fail.
  const emailAliasRows = [
    {
      id: "syn-em-1",
      kind: "person",
      name: "Synthetic Owner",
      seedType: "email",
      seedPlatform: null,
      seedValue: "one@syntest.invalid",
      tier: "easy",
      seedBioIsolated: false,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-owner",
        x: "https://x.com/synowner",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-em-2",
      kind: "person",
      name: "Synthetic Owner",
      seedType: "email",
      seedPlatform: null,
      seedValue: "two@syntest.invalid",
      tier: "hard",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-owner",
        x: "https://x.com/synowner",
      },
      absentPlatforms: [],
    },
  ];
  assert.equal(prepareCrossPlatformDataset(emailAliasRows).length, 2);

  const emailVsSocialCollision = [
    ...emailAliasRows,
    {
      id: "syn-x-collision",
      kind: "person",
      name: "Synthetic Owner",
      seedType: "x",
      seedPlatform: "x",
      seedValue: "https://x.com/synowner",
      tier: "easy",
      seedBioIsolated: false,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-owner",
        x: "https://x.com/synowner",
      },
      absentPlatforms: [],
    },
  ];
  assert.throws(
    () => prepareCrossPlatformDataset(emailVsSocialCollision),
    /Duplicate/
  );
});

test("selectSmokeEntities draws 10 balanced entities and detects frozen digest tampering", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-freeze-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const raw85 = buildFull85SyntheticDataset();
  const normalized85 = prepareCrossPlatformDataset(raw85);
  const smoke = selectSmokeEntities(normalized85, 172);
  assert.equal(smoke.length, 10);
  assert.equal(smoke.filter((e) => e.kind === "person").length, 7);
  assert.equal(smoke.filter((e) => e.kind === "company").length, 3);
  assert.ok(smoke.some((e) => e.absentPlatforms.includes("linkedin")));
  assert.ok(smoke.some((e) => e.absentPlatforms.includes("x")));
  for (const st of ["x", "linkedin", "github", "web", "email"] as const) {
    assert.ok(smoke.some((e) => e.kind === "person" && e.seedType === st));
  }
  assert.deepEqual(
    selectSmokeEntities(normalized85, 172).map((e) => e.id),
    smoke.map((e) => e.id)
  );

  const sourceDir = join(root, "benchmarks/.local/cross-platform/source");
  await mkdir(sourceDir, { recursive: true });
  await writeFile(join(sourceDir, "dataset.json"), JSON.stringify(raw85));

  const frozeMain = await freezeCrossPlatformDataset(root, {
    step: "main",
    seed: 172,
    frozenAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(frozeMain.count, 85);
  assert.equal(frozeMain.digest, datasetDigest(frozeMain.entities));

  const loaded = await loadFrozenDataset(root, "main");
  assert.equal(loaded.entities.length, 85);

  const frozenFile = join(root, frozeMain.artifactPath);
  const tampered = { ...loaded, digest: "0".repeat(64) };
  await writeFile(frozenFile, JSON.stringify(tampered));
  await assert.rejects(
    () => loadFrozenDataset(root, "main"),
    /digest mismatch/
  );
});

test("selectSmokeEntities requires both absent-platform negatives, which one person may cover", () => {
  const normalized85 = prepareCrossPlatformDataset(
    buildFull85SyntheticDataset()
  );
  const noAbsentX = normalized85.filter(
    (e) => !e.absentPlatforms.includes("x")
  );
  assert.throws(() => selectSmokeEntities(noAbsentX, 172), /absentPlatforms=x/);

  let promoted = false;
  const bothOnOnePerson = noAbsentX.map((e) => {
    if (!promoted && e.absentPlatforms.includes("linkedin")) {
      promoted = true;
      return {
        ...e,
        absentPlatforms: ["linkedin", "x"] as typeof e.absentPlatforms,
      };
    }
    return e.kind === "person" && e.absentPlatforms.includes("linkedin")
      ? { ...e, absentPlatforms: [] }
      : e;
  });
  const smoke = selectSmokeEntities(bothOnOnePerson, 172);
  assert.equal(smoke.length, 10);
  assert.ok(
    smoke.some(
      (e) =>
        e.absentPlatforms.includes("linkedin") &&
        e.absentPlatforms.includes("x")
    )
  );
});

test("prepareCrossPlatformDataset treats seed URLs as duplicate anchors", () => {
  const xSeededWithoutXTruth = {
    id: "syn-x-seed-only",
    kind: "person",
    name: "Synthetic Seed Owner",
    seedType: "x",
    seedPlatform: "x",
    seedValue: "https://x.com/synseedowner",
    tier: "easy",
    seedBioIsolated: false,
    groundTruth: { linkedin: "https://www.linkedin.com/in/syn-seed-owner" },
    absentPlatforms: [],
  };
  const emailWithSameX = {
    id: "syn-email-same-x",
    kind: "person",
    name: "Synthetic Seed Owner",
    seedType: "email",
    seedPlatform: null,
    seedValue: "owner@syntest.invalid",
    tier: "hard",
    seedBioIsolated: true,
    groundTruth: { x: "https://twitter.com/SynSeedOwner" },
    absentPlatforms: [],
  };
  assert.throws(
    () => prepareCrossPlatformDataset([xSeededWithoutXTruth, emailWithSameX]),
    /Duplicate x profile shared between email and non-email/
  );
  assert.throws(
    () => prepareCrossPlatformDataset([emailWithSameX, xSeededWithoutXTruth]),
    /Duplicate x profile shared across entities/
  );
  // A seed URL repeated in the same row's ground truth is not a self-collision.
  assert.equal(
    prepareCrossPlatformDataset([
      {
        ...xSeededWithoutXTruth,
        groundTruth: {
          ...xSeededWithoutXTruth.groundTruth,
          x: "https://x.com/synseedowner",
        },
      },
    ]).length,
    1
  );
});
