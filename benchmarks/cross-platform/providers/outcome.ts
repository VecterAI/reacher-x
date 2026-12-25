import type { Transport } from "../../core/calls/http";
import { readBenchmarkEnvironment } from "../../core/setup/env";
import type {
  CompanyDepth,
  CrossPlatformSeed,
  LookupOutcome,
  PersonDepth,
  PlatformUrls,
  ProviderId,
} from "../setup/schema";
import {
  classifyProfileUrl,
  cleanHost,
  normalizeProfileUrl,
  parseCandidateUrl,
  TARGET_PLATFORMS,
  type EntityKind,
  type TargetPlatform,
} from "../validation/normalize";

export class LookupStop extends Error {}
export class MissingCredentialsError extends Error {}

export type CrossPlatformConfig = Readonly<{
  sixtyfourTier: "low" | "micro";
  contextStrategy: "hybrid" | "answers";
  contextMode: "fast" | "ultra";
  firecrawlMode: "agent" | "search";
  firecrawlMaxCredits: number;
  parallelProcessor: "core" | "base";
  tregRouteMaxCostUsd: number;
}>;

export function readCrossPlatformConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): CrossPlatformConfig {
  const sixtyfourTier = env.CROSS_SIXTYFOUR_TIER === "micro" ? "micro" : "low";
  const contextStrategy =
    env.CROSS_CONTEXT_STRATEGY === "answers" ? "answers" : "hybrid";
  const contextMode = env.CROSS_CONTEXT_MODE === "ultra" ? "ultra" : "fast";
  const firecrawlMode =
    env.CROSS_FIRECRAWL_MODE === "search" ? "search" : "agent";
  const parsedMaxCredits = Number(env.CROSS_FIRECRAWL_MAX_CREDITS ?? "15");
  const firecrawlMaxCredits =
    Number.isFinite(parsedMaxCredits) && parsedMaxCredits >= 1
      ? Math.floor(parsedMaxCredits)
      : 15;
  const parallelProcessor =
    env.CROSS_PARALLEL_PROCESSOR === "base" ? "base" : "core";
  const parsedMaxCost = Number(env.CROSS_TREG_ROUTE_MAX_COST_USD ?? "0.5");
  const tregRouteMaxCostUsd =
    Number.isFinite(parsedMaxCost) && parsedMaxCost > 0 ? parsedMaxCost : 0.5;

  return {
    sixtyfourTier,
    contextStrategy,
    contextMode,
    firecrawlMode,
    firecrawlMaxCredits,
    parallelProcessor,
    tregRouteMaxCostUsd,
  };
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export type LookupContext = Readonly<{
  transport: Transport;
  secrets: Readonly<Record<string, string>>;
  config: CrossPlatformConfig;
  signal?: AbortSignal;
  sleep?: SleepFn;
}>;

export interface CrossPlatformAdapter {
  readonly id: ProviderId;
  lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome>;
}

/**
 * Throws LookupStop once the live run is cancelled. Call it before every paid
 * dispatch: the transport honours only its own request timeout, not the
 * run's signal.
 */
export function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new LookupStop("Lookup interrupted.");
}

export async function sleepWithSignal(
  ms: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw new LookupStop("Lookup interrupted.");
  }
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LookupStop("Lookup interrupted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function loadBenchmarkSecrets(
  repositoryRoot: string
): Promise<Readonly<Record<string, string>>> {
  const envMap = await readBenchmarkEnvironment(repositoryRoot);
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(envMap)) {
    if (typeof value === "string" && value.length > 0) {
      secrets[key] = value;
    }
  }
  return secrets;
}

export function requireSecret(
  secrets: Readonly<Record<string, string>>,
  envVar: string,
  providerName: string
): string {
  const value = secrets[envVar]?.trim();
  if (!value) {
    throw new MissingCredentialsError(
      `Missing ${envVar} required for ${providerName}. Check .env.benchmark.local.`
    );
  }
  return value;
}

/**
 * All keys configured for one provider, in order: the base variable, then
 * numbered extras (`<NAME>_2` to `<NAME>_9`). Duplicates are dropped.
 */
export function secretPool(
  secrets: Readonly<Record<string, string | undefined>>,
  envVar: string
): string[] {
  const names = [
    envVar,
    ...Array.from({ length: 8 }, (_, i) => `${envVar}_${i + 2}`),
  ];
  const keys = names
    .map((name) => secrets[name]?.trim())
    .filter((value): value is string => Boolean(value));
  return [...new Set(keys)];
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const entry of value) {
    const text = asString(entry);
    if (text) items.push(text);
  }
  return items;
}

export function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

export function firstNonEmptyText(
  ...candidates: Array<string | null | undefined>
): string | null {
  const IGNORE = new Set([
    "n/a",
    "na",
    "none",
    "null",
    "undefined",
    "unknown",
    "-",
  ]);
  for (const candidate of candidates) {
    if (!candidate) continue;
    const cleaned = candidate.trim();
    if (!cleaned || IGNORE.has(cleaned.toLowerCase())) continue;
    return cleaned;
  }
  return null;
}

export function parseRetryAfterMs(
  headers: Readonly<Record<string, string>>
): number {
  const raw = headers["retry-after"];
  if (!raw) return 2_000;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    // Firecrawl asks for up to 60 s on its per-minute limit; a shorter wait
    // only spends the retries.
    return Math.min(60_000, Math.max(500, Math.ceil(seconds * 1_000)));
  }
  return 2_000;
}

/** Time left before a polling deadline (epoch ms), never negative. */
export function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

/** A request timeout that cannot run past the polling deadline. */
export function timeoutWithin(deadline: number, capMs: number): number {
  return Math.max(1, Math.min(capMs, deadline - Date.now()));
}

export function isTimeoutTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    msg.includes("timed out") ||
    msg.includes("timeout")
  );
}

export function errorOutcome(
  status: "error" | "timeout",
  message: string,
  meta: Readonly<{
    durationMs?: number | null;
    credits?: number | null;
    costUsd?: number | null;
    servedBy?: string | null;
    endpointsCalled?: readonly string[];
    httpStatus?: number | null;
  }> = {}
): LookupOutcome {
  return {
    status,
    discoveredName: null,
    profiles: {},
    rawUrlsFound: [],
    depth: null,
    durationMs: meta.durationMs ?? null,
    credits: meta.credits ?? null,
    costUsd: meta.costUsd ?? null,
    servedBy: meta.servedBy ?? null,
    endpointsCalled: [...(meta.endpointsCalled ?? [])],
    httpStatus: meta.httpStatus ?? null,
    errorMessage: message,
  };
}

export function buildDiscoveryPrompt(seed: CrossPlatformSeed): string {
  const targetKindLabel =
    seed.kind === "company" ? "company or organization" : "person";
  const seedHint =
    seed.seedType === "email"
      ? `email address ${seed.seedValue}`
      : seed.seedType === "x"
        ? `X (Twitter) profile ${seed.seedValue}`
        : seed.seedType === "linkedin"
          ? `LinkedIn URL ${seed.seedValue}`
          : seed.seedType === "github"
            ? `GitHub profile ${seed.seedValue}`
            : `website or online profile ${seed.seedValue}`;

  if (seed.kind === "person") {
    return [
      `Identify the ${targetKindLabel} associated with ${seedHint}.`,
      "Find their canonical public profile URLs only if confirmed to belong to the exact same person (use null when not found or uncertain; never guess handles):",
      "LinkedIn (/in/...), X/Twitter (x.com/...), GitHub (github.com/...), personal website, personal blog or newsletter (Substack/Medium/etc.), YouTube channel, Instagram, Threads, and Bluesky.",
      "Also return their full name, current job title and employer, location, concise bio, and a short summary of past work experience or education.",
    ].join(" ");
  }

  return [
    `Identify the ${targetKindLabel} associated with ${seedHint}.`,
    "Find their official public profile URLs only if confirmed to belong to the exact same organization (use null when not found or uncertain; never guess):",
    "LinkedIn company page (/company/...), X/Twitter (x.com/...), GitHub organization, official website, official blog, YouTube channel, Instagram, Threads, and Bluesky.",
    "Also return the official name, primary industry, approximate size or stage, headquarters location, and a short company description.",
  ].join(" ");
}

/**
 * 10-property flat JSON schema compatible with Exa outputSchema (strict 10-property
 * max, <= 2 nesting levels), Firecrawl /v2/agent schema, and Parallel output_schema.
 */
export function buildJsonSchema10(kind: EntityKind): Record<string, unknown> {
  if (kind === "person") {
    return {
      type: "object",
      additionalProperties: false,
      properties: {
        full_name: {
          type: "string",
          description: "Full name of the person, or empty string if unknown.",
        },
        linkedin_url: {
          type: "string",
          description:
            "Canonical LinkedIn /in/ profile URL, or empty if absent.",
        },
        x_url: {
          type: "string",
          description: "Canonical X/Twitter profile URL, or empty if absent.",
        },
        github_url: {
          type: "string",
          description: "Canonical GitHub profile URL, or empty if absent.",
        },
        website_url: {
          type: "string",
          description: "Personal homepage URL, or empty if absent.",
        },
        other_profile_urls: {
          type: "array",
          items: { type: "string" },
          description:
            "Other verified profile URLs for blog/newsletter, YouTube, Instagram, Threads, or Bluesky.",
        },
        current_role: {
          type: "string",
          description: "Current role title and employer.",
        },
        location: {
          type: "string",
          description: "City, state/region, and country.",
        },
        bio: {
          type: "string",
          description: "Short headline or bio of the person.",
        },
        career_or_education: {
          type: "string",
          description: "Summary of prior roles, companies, or education.",
        },
      },
      required: [
        "full_name",
        "linkedin_url",
        "x_url",
        "github_url",
        "website_url",
        "other_profile_urls",
        "current_role",
        "location",
        "bio",
        "career_or_education",
      ],
    };
  }

  return {
    type: "object",
    additionalProperties: false,
    properties: {
      company_name: {
        type: "string",
        description: "Official company or organization name.",
      },
      linkedin_url: {
        type: "string",
        description: "Canonical LinkedIn /company/ URL, or empty if absent.",
      },
      x_url: {
        type: "string",
        description: "Canonical X/Twitter company URL, or empty if absent.",
      },
      github_url: {
        type: "string",
        description: "Canonical GitHub organization URL, or empty if absent.",
      },
      website_url: {
        type: "string",
        description: "Official company domain homepage URL.",
      },
      other_profile_urls: {
        type: "array",
        items: { type: "string" },
        description:
          "Other official URLs for company blog, YouTube, Instagram, Threads, or Bluesky.",
      },
      industry: {
        type: "string",
        description: "Primary industry or category.",
      },
      size_or_stage: {
        type: "string",
        description:
          "Employee count range, funding stage, or public/acquired status.",
      },
      headquarters: {
        type: "string",
        description: "Headquarters city and country.",
      },
      description: {
        type: "string",
        description: "Concise company summary.",
      },
    },
    required: [
      "company_name",
      "linkedin_url",
      "x_url",
      "github_url",
      "website_url",
      "other_profile_urls",
      "industry",
      "size_or_stage",
      "headquarters",
      "description",
    ],
  };
}

/** Example object required by Context.dev POST /v1/web/answers `json_format`. */
export function buildContextExample(kind: EntityKind): Record<string, unknown> {
  if (kind === "person") {
    return {
      full_name: "Alex Rivera",
      linkedin_url: "https://www.linkedin.com/in/alexrivera",
      x_url: "https://x.com/alexrivera",
      github_url: "https://github.com/alexrivera",
      website_url: "https://alexrivera.dev",
      blog_url: "https://alexrivera.substack.com",
      youtube_url: "https://www.youtube.com/@alexrivera",
      instagram_url: "https://www.instagram.com/alexrivera",
      threads_url: "https://www.threads.net/@alexrivera",
      bluesky_url: "https://bsky.app/profile/alexrivera.bsky.social",
      current_role: "Principal Engineer at Example Labs",
      location: "San Francisco, California, US",
      bio: "Distributed systems engineer building open-source developer tools.",
      career_or_education:
        "Previously Staff Engineer at Acme; B.S. CS, Stanford University",
    };
  }
  return {
    company_name: "Example Labs",
    linkedin_url: "https://www.linkedin.com/company/example-labs",
    x_url: "https://x.com/examplelabs",
    github_url: "https://github.com/examplelabs",
    website_url: "https://examplelabs.com",
    blog_url: "https://examplelabs.com/blog",
    youtube_url: "https://www.youtube.com/@examplelabs",
    instagram_url: "https://www.instagram.com/examplelabs",
    threads_url: "https://www.threads.net/@examplelabs",
    bluesky_url: "https://bsky.app/profile/examplelabs.com",
    industry: "Developer Tools Software",
    size_or_stage: "50-200 employees, Series A",
    headquarters: "San Francisco, CA, USA",
    description:
      "Developer infrastructure company providing cloud build tooling.",
  };
}

export function buildSixtyfourStruct(kind: EntityKind): Record<string, string> {
  if (kind === "person") {
    return {
      full_name: "Person full name",
      linkedin_url: "Canonical LinkedIn profile URL (linkedin.com/in/...)",
      x_url: "Canonical X/Twitter profile URL (x.com/...)",
      github_url: "Canonical GitHub user profile URL (github.com/...)",
      website_url: "Personal website URL",
      blog_url: "Personal blog or Substack/Medium URL",
      youtube_url: "Personal YouTube channel URL",
      instagram_url: "Personal Instagram profile URL",
      threads_url: "Personal Threads profile URL",
      bluesky_url: "Personal Bluesky profile URL",
      current_role: "Current job title and company",
      location: "Current city, state, country",
      bio: "Concise biography or headline",
      career_or_education: "Work history and education summary",
    };
  }
  return {
    company_name: "Official organization name",
    linkedin_url:
      "Official LinkedIn company page URL (linkedin.com/company/...)",
    x_url: "Official X/Twitter handle URL (x.com/...)",
    github_url: "Official GitHub organization URL (github.com/...)",
    website_url: "Official company website URL",
    blog_url: "Official company blog URL",
    youtube_url: "Official YouTube channel URL",
    instagram_url: "Official Instagram profile URL",
    threads_url: "Official Threads profile URL",
    bluesky_url: "Official Bluesky handle URL",
    industry: "Primary industry or sector",
    size_or_stage: "Employee count, size range, or funding stage",
    headquarters: "Headquarters city and country",
    description: "Short company overview description",
  };
}

/**
 * Whether a search result is the seed's own page, so links in its snippet are
 * first-party evidence. Profile seeds compare normalized identities
 * (x.com/alice is not x.com/alice2); website and blog seeds compare hosts.
 */
export function isSeedOwnResult(url: string, seed: CrossPlatformSeed): boolean {
  if (seed.seedType === "email") return url.includes(seed.seedValue);
  const platform = seed.seedPlatform;
  if (!platform || platform === "website" || platform === "blog") {
    const seedUrl = parseCandidateUrl(seed.seedValue);
    const rowUrl = parseCandidateUrl(url);
    return (
      seedUrl !== null &&
      rowUrl !== null &&
      cleanHost(seedUrl.hostname) === cleanHost(rowUrl.hostname)
    );
  }
  const seedId = normalizeProfileUrl(platform, seed.seedValue, seed.kind);
  const rowId = normalizeProfileUrl(platform, url, seed.kind);
  return seedId !== null && rowId !== null && seedId.url === rowId.url;
}

const HTTP_URL_REGEX = /https?:\/\/[^\s"'<>)\]]+/gi;

export function extractUrlsFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  const matches = text.match(HTTP_URL_REGEX) ?? [];
  return matches.map((m) => m.replace(/[.,;:!?]+$/, ""));
}

const SLOT_FIELD_MAP: Readonly<Record<string, TargetPlatform>> = {
  linkedin_url: "linkedin",
  linkedin: "linkedin",
  linkedinUrl: "linkedin",
  x_url: "x",
  x: "x",
  xUrl: "x",
  twitter_url: "x",
  twitter: "x",
  twitterUrl: "x",
  github_url: "github",
  github: "github",
  githubUrl: "github",
  website_url: "website",
  website: "website",
  websiteUrl: "website",
  homepage: "website",
  blog_url: "blog",
  blog: "blog",
  blogUrl: "blog",
  youtube_url: "youtube",
  youtube: "youtube",
  youtubeUrl: "youtube",
  instagram_url: "instagram",
  instagram: "instagram",
  instagramUrl: "instagram",
  threads_url: "threads",
  threads: "threads",
  threadsUrl: "threads",
  bluesky_url: "bluesky",
  bluesky: "bluesky",
  blueskyUrl: "bluesky",
};

// Arrays in which a provider claims profile URLs for the entity, so a wrong
// kind or invalid URL there is a claim to grade, not noise to drop.
const CLAIMED_URL_ARRAYS = new Set([
  "other_profile_urls",
  "profile_urls",
  "social_urls",
  "socials",
]);

/**
 * Extracts and canonicalizes discovered profiles and depth metadata from any
 * provider response object and optional loose URL arrays.
 *
 * A URL the provider claimed in a structured field but that fails
 * normalization for this entity (a company LinkedIn page for a person, a
 * person's github_url pointing at /orgs/...) is kept raw in its platform slot
 * when no valid URL fills that slot, so grading can penalize it. Loose
 * `extraUrls` (search hits, citations) are not claims and stay valid-only.
 */
export function extractProfilesAndUrls(
  record: Record<string, unknown> | null,
  expectedKind: EntityKind,
  extraUrls: readonly string[] = []
): { profiles: PlatformUrls; rawUrlsFound: string[] } {
  const profiles: Partial<Record<TargetPlatform, string>> = {};
  const rejected: Partial<Record<TargetPlatform, string>> = {};
  const rawSet = new Set<string>();

  const keepRejected = (platform: TargetPlatform, raw: string) => {
    if (!rejected[platform]) rejected[platform] = raw;
  };

  const recordCandidate = (
    raw: string,
    options: Readonly<{ slot?: TargetPlatform; claimed: boolean }>
  ) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    rawSet.add(trimmed);
    const preferredPlatform = options.slot;
    if (preferredPlatform) {
      const normalized = normalizeProfileUrl(
        preferredPlatform,
        trimmed,
        expectedKind
      );
      if (
        normalized &&
        !normalized.kindMismatch &&
        !profiles[preferredPlatform]
      ) {
        profiles[preferredPlatform] = normalized.url;
        return;
      }
      if (normalized?.kindMismatch) {
        keepRejected(preferredPlatform, trimmed);
        return;
      }
      // Invalid for this entity but recognizably the slot's platform, e.g. a
      // person's github_url pointing at an organization.
      if (classifyProfileUrl(trimmed)?.platform === preferredPlatform) {
        keepRejected(preferredPlatform, trimmed);
        return;
      }
    }
    const classified = classifyProfileUrl(trimmed, expectedKind);
    if (classified && !classified.kindMismatch) {
      if (!profiles[classified.platform]) {
        profiles[classified.platform] = classified.url;
      }
      return;
    }
    if (!options.claimed) return;
    const platform =
      classified?.platform ?? classifyProfileUrl(trimmed)?.platform;
    if (platform) keepRejected(platform, trimmed);
  };

  if (record) {
    for (const [key, slot] of Object.entries(SLOT_FIELD_MAP)) {
      const value = asString(record[key]);
      if (value) recordCandidate(value, { slot, claimed: true });
    }
    for (const arrayKey of [
      "other_profile_urls",
      "profile_urls",
      "social_urls",
      "website_urls",
      "links",
      "urls",
      "socials",
    ]) {
      const claimed = CLAIMED_URL_ARRAYS.has(arrayKey);
      for (const item of asStringArray(record[arrayKey])) {
        recordCandidate(item, { claimed });
      }
      if (Array.isArray(record[arrayKey])) {
        for (const entry of record[arrayKey] as unknown[]) {
          const obj = asRecord(entry);
          const urlVal = obj ? asString(obj.url ?? obj.link ?? obj.href) : null;
          if (urlVal) recordCandidate(urlVal, { claimed });
        }
      }
    }
  }

  for (const url of extraUrls) {
    recordCandidate(url, { claimed: false });
  }

  // Keep keys clean and deterministic; a valid URL always wins its slot.
  const ordered: Partial<Record<TargetPlatform, string>> = {};
  for (const platform of TARGET_PLATFORMS) {
    const chosen = profiles[platform] ?? rejected[platform];
    if (chosen) ordered[platform] = chosen;
  }
  return {
    profiles: ordered,
    rawUrlsFound: [...rawSet],
  };
}

export function buildPersonDepth(fields: {
  currentRole?: string | null;
  location?: string | null;
  bio?: string | null;
  careerOrEducation?: string | null;
}): PersonDepth | null {
  const depth: PersonDepth = {
    currentRole: firstNonEmptyText(fields.currentRole),
    location: firstNonEmptyText(fields.location),
    bio: firstNonEmptyText(fields.bio),
    careerOrEducation: firstNonEmptyText(fields.careerOrEducation),
  };
  return depth.currentRole ||
    depth.location ||
    depth.bio ||
    depth.careerOrEducation
    ? depth
    : null;
}

export function buildCompanyDepth(fields: {
  industry?: string | null;
  sizeOrStage?: string | null;
  headquarters?: string | null;
  description?: string | null;
}): CompanyDepth | null {
  const depth: CompanyDepth = {
    industry: firstNonEmptyText(fields.industry),
    sizeOrStage: firstNonEmptyText(fields.sizeOrStage),
    headquarters: firstNonEmptyText(fields.headquarters),
    description: firstNonEmptyText(fields.description),
  };
  return depth.industry ||
    depth.sizeOrStage ||
    depth.headquarters ||
    depth.description
    ? depth
    : null;
}

export function countDiscoveredProfiles(profiles: PlatformUrls): number {
  return TARGET_PLATFORMS.filter((p) => Boolean(profiles[p])).length;
}

export function depthFromStructuredRecord(
  kind: EntityKind,
  record: Record<string, unknown> | null
): PersonDepth | CompanyDepth | null {
  if (!record) return null;
  if (kind === "person") {
    return buildPersonDepth({
      currentRole: firstNonEmptyText(
        asString(record.current_role),
        asString(record.currentRole),
        asString(record.title)
      ),
      location: firstNonEmptyText(asString(record.location)),
      bio: firstNonEmptyText(
        asString(record.bio),
        asString(record.tagline),
        asString(record.summary)
      ),
      careerOrEducation: firstNonEmptyText(
        asString(record.career_or_education),
        asString(record.careerOrEducation),
        asString(record.background),
        asString(record.experience)
      ),
    });
  }
  return buildCompanyDepth({
    industry: firstNonEmptyText(asString(record.industry)),
    sizeOrStage: firstNonEmptyText(
      asString(record.size_or_stage),
      asString(record.sizeOrStage),
      asString(record.size)
    ),
    headquarters: firstNonEmptyText(
      asString(record.headquarters),
      asString(record.location)
    ),
    description: firstNonEmptyText(
      asString(record.description),
      asString(record.summary)
    ),
  });
}

/**
 * Returns the URL only when it is a valid profile of the expected kind. Slots
 * can hold rejected claims kept for grading; follow-up requests must not send
 * those as their subject.
 */
export function requestableProfileUrl(
  platform: TargetPlatform,
  url: string | undefined,
  expectedKind: EntityKind
): string | undefined {
  if (!url) return undefined;
  const normalized = normalizeProfileUrl(platform, url, expectedKind);
  return normalized !== null && !normalized.kindMismatch ? url : undefined;
}

/**
 * Merges profiles from several calls, first source first. A URL that is valid
 * for the entity kind beats an earlier rejected one kept only for grading.
 */
export function mergePlatformUrls(
  expectedKind: EntityKind,
  ...sources: readonly (PlatformUrls | undefined)[]
): PlatformUrls {
  const merged: Partial<Record<TargetPlatform, string>> = {};
  for (const platform of TARGET_PLATFORMS) {
    const values = sources
      .map((source) => source?.[platform])
      .filter((value): value is string => Boolean(value));
    const valid = values.find((value) => {
      const normalized = normalizeProfileUrl(platform, value, expectedKind);
      return normalized !== null && !normalized.kindMismatch;
    });
    const chosen = valid ?? values[0];
    if (chosen) merged[platform] = chosen;
  }
  return merged;
}
