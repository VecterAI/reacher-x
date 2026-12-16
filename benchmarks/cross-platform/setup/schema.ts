import { z } from "zod";
import { identifierSchema, sha256Schema } from "../../core/setup/manifest";
import {
  COMPANY_SEED_TYPES,
  ENTITY_KINDS,
  PERSON_SEED_TYPES,
  TARGET_PLATFORMS,
} from "../validation/normalize";

export const DIFFICULTY_TIERS = ["easy", "medium", "hard"] as const;
export const difficultyTierSchema = z.enum(DIFFICULTY_TIERS);
export type DifficultyTier = z.infer<typeof difficultyTierSchema>;

export const entityKindSchema = z.enum(ENTITY_KINDS);
export const personSeedTypeSchema = z.enum(PERSON_SEED_TYPES);
export const companySeedTypeSchema = z.enum(COMPANY_SEED_TYPES);
export const seedTypeSchema = z.enum(PERSON_SEED_TYPES);
export const targetPlatformSchema = z.enum(TARGET_PLATFORMS);

export const PROVIDER_CATEGORIES = [
  "purpose_built",
  "web_research",
  "tool_router",
] as const;
export const providerCategorySchema = z.enum(PROVIDER_CATEGORIES);
export type ProviderCategory = z.infer<typeof providerCategorySchema>;

export const PROVIDER_IDS = [
  "happenstance",
  "sixtyfour",
  "context",
  "exa",
  "firecrawl",
  "parallel",
  "treg",
  "monid",
] as const;
export const providerIdSchema = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof providerIdSchema>;

export const platformUrlsSchema = z.strictObject({
  linkedin: z.string().min(1).optional(),
  x: z.string().min(1).optional(),
  github: z.string().min(1).optional(),
  website: z.string().min(1).optional(),
  blog: z.string().min(1).optional(),
  youtube: z.string().min(1).optional(),
  instagram: z.string().min(1).optional(),
  threads: z.string().min(1).optional(),
  bluesky: z.string().min(1).optional(),
});
export type PlatformUrls = z.infer<typeof platformUrlsSchema>;

export const alternatePlatformUrlsSchema = z.strictObject({
  linkedin: z.array(z.string().min(1)).optional(),
  x: z.array(z.string().min(1)).optional(),
  github: z.array(z.string().min(1)).optional(),
  website: z.array(z.string().min(1)).optional(),
  blog: z.array(z.string().min(1)).optional(),
  youtube: z.array(z.string().min(1)).optional(),
  instagram: z.array(z.string().min(1)).optional(),
  threads: z.array(z.string().min(1)).optional(),
  bluesky: z.array(z.string().min(1)).optional(),
});
export type AlternatePlatformUrls = z.infer<typeof alternatePlatformUrlsSchema>;

export const personEntitySchema = z.strictObject({
  id: identifierSchema,
  kind: z.literal("person"),
  name: z.string().min(1),
  seedType: personSeedTypeSchema,
  seedPlatform: targetPlatformSchema.nullable(),
  seedValue: z.string().min(1),
  tier: difficultyTierSchema,
  seedBioIsolated: z.boolean(),
  groundTruth: platformUrlsSchema,
  alternateTruth: alternatePlatformUrlsSchema.optional(),
  absentPlatforms: z.array(targetPlatformSchema).default([]),
  notes: z.string().optional(),
});
export type PersonEntity = z.infer<typeof personEntitySchema>;

export const companyEntitySchema = z.strictObject({
  id: identifierSchema,
  kind: z.literal("company"),
  name: z.string().min(1),
  seedType: companySeedTypeSchema,
  seedPlatform: targetPlatformSchema,
  seedValue: z.string().min(1),
  tier: difficultyTierSchema,
  seedBioIsolated: z.boolean(),
  groundTruth: platformUrlsSchema,
  alternateTruth: alternatePlatformUrlsSchema.optional(),
  absentPlatforms: z.array(targetPlatformSchema).default([]),
  notes: z.string().optional(),
});
export type CompanyEntity = z.infer<typeof companyEntitySchema>;

export const crossPlatformEntitySchema = z.discriminatedUnion("kind", [
  personEntitySchema,
  companyEntitySchema,
]);
export type CrossPlatformEntity = z.infer<typeof crossPlatformEntitySchema>;

/** Strict single-seed adapter input with all ground-truth URLs and names stripped. */
export const crossPlatformSeedSchema = z.strictObject({
  entityId: identifierSchema,
  kind: entityKindSchema,
  seedType: seedTypeSchema,
  seedPlatform: targetPlatformSchema.nullable(),
  tier: difficultyTierSchema,
  seedValue: z.string().min(1),
});
export type CrossPlatformSeed = z.infer<typeof crossPlatformSeedSchema>;

export const personDepthSchema = z.strictObject({
  currentRole: z.string().nullable(),
  location: z.string().nullable(),
  bio: z.string().nullable(),
  careerOrEducation: z.string().nullable(),
});
export type PersonDepth = z.infer<typeof personDepthSchema>;

export const companyDepthSchema = z.strictObject({
  industry: z.string().nullable(),
  sizeOrStage: z.string().nullable(),
  headquarters: z.string().nullable(),
  description: z.string().nullable(),
});
export type CompanyDepth = z.infer<typeof companyDepthSchema>;

export const lookupOutcomeSchema = z.strictObject({
  status: z.enum(["found", "not_found", "error", "timeout"]),
  discoveredName: z.string().nullable(),
  profiles: platformUrlsSchema,
  rawUrlsFound: z.array(z.string()).default([]),
  depth: z.union([personDepthSchema, companyDepthSchema]).nullable(),
  durationMs: z.number().nonnegative().nullable(),
  credits: z.number().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  servedBy: z.string().nullable(),
  endpointsCalled: z.array(z.string()).default([]),
  httpStatus: z.number().int().nullable(),
  errorMessage: z.string().nullable(),
});
export type LookupOutcome = z.infer<typeof lookupOutcomeSchema>;

export const unitExecutionRecordSchema = z.strictObject({
  entityId: identifierSchema,
  providerId: providerIdSchema,
  outcome: lookupOutcomeSchema,
});
export type UnitExecutionRecord = z.infer<typeof unitExecutionRecordSchema>;

export const frozenCrossPlatformDatasetSchema = z.strictObject({
  step: z.enum(["smoke", "main"]),
  seed: z.number().int(),
  frozenAt: z.iso.datetime({ offset: true }),
  digest: sha256Schema,
  entities: z.array(crossPlatformEntitySchema).min(1),
});
export type FrozenCrossPlatformDataset = z.infer<
  typeof frozenCrossPlatformDatasetSchema
>;
