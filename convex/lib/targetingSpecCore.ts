import type { Infer } from "convex/values";
import { escapeRegExp } from "../../shared/lib/utils/text/tweetText";
import type { workspaceTargetingSpecValidator } from "../validators";
import { normalizeLinkedInPostAuthorJobTitle } from "./linkedinSearchHelpers";

export type WorkspaceTargetingSpec = Infer<
  typeof workspaceTargetingSpecValidator
>;
export type TargetingCriterion = WorkspaceTargetingSpec["criteria"][number];
export type DiscoveryStage = "strict" | "balanced" | "broad";
export type DiscoveryPlatform = "twitter" | "linkedin";
export type TargetingPlatformFallbackPolicy = "strict" | "allow_fallback";
export type TargetingPlatformScopeSource =
  | "prompt"
  | "user_override"
  | "default";
export type WorkspacePlatformScope = NonNullable<
  WorkspaceTargetingSpec["platformScope"]
>;
export type PlatformFallbackOffer = {
  primaryPlatform: DiscoveryPlatform;
  suggestedPlatform: DiscoveryPlatform;
  reason: "low_matches" | "provider_unavailable";
};
export type ResolvedDiscoverySearchFilters = NonNullable<
  WorkspaceTargetingSpec["searchFilters"]
>;
export type RequiredDiscoverySearchFilterFlags = {
  twitterLanguage: boolean;
  twitterLocation: boolean;
  linkedinPeopleLocation: boolean;
  linkedinPeopleProfileLanguage: boolean;
  linkedinPeopleExcludeLocations: boolean;
};

export const DEFAULT_DISCOVERY_PLATFORMS: readonly DiscoveryPlatform[] = [
  "twitter",
  "linkedin",
];

export const DEFAULT_PLATFORM_SCOPE: WorkspacePlatformScope = {
  platforms: ["twitter", "linkedin"],
  fallbackPolicy: "allow_fallback",
  source: "default",
};

const PLATFORM_CANONICAL_ORDER: readonly DiscoveryPlatform[] = [
  "twitter",
  "linkedin",
];

const DEFAULT_MIN_CYCLES_BEFORE_FALLBACK_OFFER = 2;
const DEFAULT_LOW_MATCH_FALLBACK_THRESHOLD = 3;

// Platform intent patterns avoid false positives on "ReacherX", "10x", "Gen X",
// or "Series X" by requiring platform context around standalone "X".
const EXPLICIT_TWITTER_MENTION_PATTERN =
  /\b(?:twitter|x\/twitter|twitter\/x|tweet(?:s|ing)?)\b|\b(?:on|from|via|search(?:ing)?|only\s+on|using|active\s+on|post(?:ing|s)?\s+on|find(?:\s+[\w-]+){0,5}\s+on)\s+x\b|\b(?:both\s+)?x\s+(?:and|&|or)\s+linked\s*in\b|\blinked\s*in\s+(?:and|&|or)\s+x\b|\bx\s+(?:only|profiles?|accounts?|users?|posts?)\b/i;
const EXPLICIT_LINKEDIN_MENTION_PATTERN = /\blinked\s*in\b/i;
const EXCLUDE_LINKEDIN_PATTERN =
  /\b(?:no|not(?:\s+on)?|exclude|excluding|without|skip|ignore|never(?:\s+search)?|instead\s+of|rather\s+than|(?:don'?t|do\s+not)\s+(?:search|use|include|pull\s+from))\s+linked\s*in\b/i;
const EXCLUDE_TWITTER_PATTERN =
  /\b(?:no|not(?:\s+on)?|exclude|excluding|without|skip|ignore|never(?:\s+search)?|instead\s+of|rather\s+than|(?:don'?t|do\s+not)\s+(?:search|use|include|pull\s+from))\s+(?:twitter|x\/twitter|twitter\/x|x)\b/i;
const STRICT_TWITTER_ONLY_PATTERN =
  /\b(?:only(?:\s+on)?\s+(?:twitter|x\/twitter|twitter\/x|x)|(?:twitter|x\/twitter|twitter\/x|x)\s+only|exclusively\s+(?:on\s+)?(?:twitter|x))\b/i;
const STRICT_LINKEDIN_ONLY_PATTERN =
  /\b(?:only(?:\s+on)?\s+linked\s*in|linked\s*in\s+only|exclusively\s+(?:on\s+)?linked\s*in)\b/i;

export function normalizePlatformList(
  platforms: readonly string[] | undefined | null
): DiscoveryPlatform[] {
  if (!platforms?.length) return [];
  const selected = new Set<DiscoveryPlatform>();
  for (const raw of platforms) {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "twitter" || normalized === "x") {
      selected.add("twitter");
    } else if (normalized === "linkedin") {
      selected.add("linkedin");
    }
  }
  return PLATFORM_CANONICAL_ORDER.filter((platform) => selected.has(platform));
}

export function validateExplicitDiscoveryPlatforms(
  platforms: readonly string[]
): DiscoveryPlatform[] {
  const valid = new Set<DiscoveryPlatform>();
  for (const raw of platforms) {
    if (raw !== "twitter" && raw !== "linkedin") {
      throw new Error("Unsupported discovery platform selected.");
    }
    valid.add(raw);
  }
  const ordered = PLATFORM_CANONICAL_ORDER.filter((platform) =>
    valid.has(platform)
  );
  if (ordered.length === 0) {
    throw new Error("Select at least one discovery platform.");
  }
  return ordered;
}

export function normalizePlatformScope(
  scope?: Partial<WorkspacePlatformScope> | null
): WorkspacePlatformScope {
  const platforms = normalizePlatformList(scope?.platforms);
  if (platforms.length === 0) {
    return {
      platforms: [...DEFAULT_DISCOVERY_PLATFORMS],
      fallbackPolicy: "allow_fallback",
      source: "default",
    };
  }
  const fallbackPolicy: TargetingPlatformFallbackPolicy =
    scope?.fallbackPolicy === "strict" ? "strict" : "allow_fallback";
  const source: TargetingPlatformScopeSource =
    scope?.source === "prompt" ||
    scope?.source === "user_override" ||
    scope?.source === "default"
      ? scope.source
      : "default";

  return {
    platforms,
    fallbackPolicy,
    source,
  };
}

export function resolveWorkspacePlatformScope(
  spec?: Pick<WorkspaceTargetingSpec, "platformScope"> | null
): WorkspacePlatformScope {
  if (!spec?.platformScope) {
    return {
      platforms: [...DEFAULT_DISCOVERY_PLATFORMS],
      fallbackPolicy: "allow_fallback",
      source: "default",
    };
  }
  return normalizePlatformScope(spec.platformScope);
}

export function inferPlatformScopeFromPrompt(
  text?: string | null
): WorkspacePlatformScope | undefined {
  const normalized = text?.trim();
  if (!normalized) return undefined;

  const excludesLinkedIn = EXCLUDE_LINKEDIN_PATTERN.test(normalized);
  const excludesTwitter = EXCLUDE_TWITTER_PATTERN.test(normalized);
  const strictTwitterOnly = STRICT_TWITTER_ONLY_PATTERN.test(normalized);
  const strictLinkedInOnly = STRICT_LINKEDIN_ONLY_PATTERN.test(normalized);
  const mentionsTwitter = EXPLICIT_TWITTER_MENTION_PATTERN.test(normalized);
  const mentionsLinkedIn = EXPLICIT_LINKEDIN_MENTION_PATTERN.test(normalized);

  if (
    (excludesLinkedIn || strictTwitterOnly) &&
    !excludesTwitter &&
    !strictLinkedInOnly
  ) {
    return {
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    };
  }

  if (
    (excludesTwitter || strictLinkedInOnly) &&
    !excludesLinkedIn &&
    !strictTwitterOnly
  ) {
    return {
      platforms: ["linkedin"],
      fallbackPolicy: "strict",
      source: "prompt",
    };
  }

  if (mentionsTwitter && !mentionsLinkedIn) {
    return {
      platforms: ["twitter"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    };
  }

  if (mentionsLinkedIn && !mentionsTwitter) {
    return {
      platforms: ["linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    };
  }

  if (mentionsTwitter && mentionsLinkedIn) {
    return {
      platforms: ["twitter", "linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    };
  }

  return undefined;
}

/**
 * Reconciles model-extracted platform scope with user prompt text and any
 * prior user override. Explicit user overrides survive subsequent setup
 * revisions unless the revision feedback itself changes platform intent.
 */
export function reconcilePlatformScope(args: {
  modelScope?: WorkspacePlatformScope;
  promptText?: string | null;
  previousScope?: WorkspacePlatformScope;
  revisionFeedback?: string | null;
}): WorkspacePlatformScope | undefined {
  const feedbackScope = inferPlatformScopeFromPrompt(args.revisionFeedback);
  const normalizedPrevious = args.previousScope
    ? normalizePlatformScope(args.previousScope)
    : undefined;

  if (normalizedPrevious?.source === "user_override") {
    if (feedbackScope) {
      return feedbackScope;
    }
    return normalizedPrevious;
  }

  if (feedbackScope) {
    return feedbackScope;
  }

  const promptScope = inferPlatformScopeFromPrompt(args.promptText);
  const normalizedModel = args.modelScope
    ? normalizePlatformScope(args.modelScope)
    : undefined;

  // Never allow model output to weaken an explicit strict exclusion from the prompt.
  if (
    promptScope?.fallbackPolicy === "strict" &&
    promptScope.platforms.length === 1
  ) {
    return promptScope;
  }

  if (normalizedModel) {
    if (
      promptScope &&
      promptScope.platforms.length === 1 &&
      normalizedModel.platforms.length === 2 &&
      normalizedModel.source === "default"
    ) {
      return promptScope;
    }
    return normalizedModel;
  }

  if (promptScope) {
    return promptScope;
  }

  if (normalizedPrevious && normalizedPrevious.source !== "default") {
    return normalizedPrevious;
  }

  return undefined;
}

export function evaluatePlatformFallbackOffer(args: {
  platformScope: WorkspacePlatformScope;
  readyCount: number;
  bootstrapCycleCount: number;
  bootstrapCompletedAt?: number;
  primaryProviderUnavailable: boolean;
  dismissed?: boolean;
  minCyclesBeforeLowMatchOffer?: number;
  lowMatchThreshold?: number;
}): PlatformFallbackOffer | null {
  const scope = normalizePlatformScope(args.platformScope);
  if (
    args.dismissed ||
    scope.fallbackPolicy !== "allow_fallback" ||
    scope.platforms.length !== 1
  ) {
    return null;
  }

  const primaryPlatform = scope.platforms[0]!;
  const suggestedPlatform: DiscoveryPlatform =
    primaryPlatform === "twitter" ? "linkedin" : "twitter";

  if (args.primaryProviderUnavailable) {
    return {
      primaryPlatform,
      suggestedPlatform,
      reason: "provider_unavailable",
    };
  }

  const minCycles =
    args.minCyclesBeforeLowMatchOffer ??
    DEFAULT_MIN_CYCLES_BEFORE_FALLBACK_OFFER;
  const threshold =
    args.lowMatchThreshold ?? DEFAULT_LOW_MATCH_FALLBACK_THRESHOLD;
  const hasEnoughCycles =
    args.bootstrapCycleCount >= minCycles ||
    args.bootstrapCompletedAt !== undefined;

  if (hasEnoughCycles && args.readyCount < threshold) {
    return {
      primaryPlatform,
      suggestedPlatform,
      reason: "low_matches",
    };
  }

  return null;
}

const MAX_CRITERIA = 12;
const MAX_TERMS_PER_CRITERION = 12;
const MAX_SEARCH_HINTS_PER_GROUP = 20;

const LANGUAGE_NAME_ALIASES: Record<string, readonly string[]> = {
  fa: ["farsi", "persian"],
  fil: ["filipino", "tagalog"],
  he: ["hebrew", "ivrit"],
  id: ["indonesian", "bahasa"],
  in: ["indonesian", "bahasa"],
  iw: ["hebrew", "ivrit"],
  ms: ["malay", "bahasa"],
  nb: ["norwegian"],
  nl: ["dutch", "flemish"],
  nn: ["norwegian"],
  no: ["norwegian"],
  tl: ["tagalog", "filipino"],
  zh: ["chinese", "mandarin", "cantonese"],
};

const LOCATION_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["united states", "united states of america", "us", "u.s.", "u.s.a.", "usa"],
  ["united kingdom", "uk", "u.k.", "great britain", "britain"],
  ["united arab emirates", "uae", "u.a.e."],
];

const englishLanguageDisplayNames =
  typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "language" })
    : null;

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const normalized = value ? normalizeText(value) : "";
  return normalized || undefined;
}

function uniqueText(values: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const normalized = normalizeText(value);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= limit) break;
  }

  return result;
}

function matchesWholeToken(
  haystack: string,
  needle: string,
  caseSensitive = false
): boolean {
  const normalizedNeedle = normalizeText(needle);
  if (!normalizedNeedle) return false;
  const flags = caseSensitive ? "u" : "iu";
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegExp(normalizedNeedle)}($|[^\\p{L}\\p{N}])`,
    flags
  );
  return pattern.test(normalizeText(haystack));
}

function getCriterionSearchFields(criterion: TargetingCriterion): string[] {
  return [
    criterion.id.replace(/_/g, " "),
    criterion.label,
    criterion.description,
    ...criterion.terms,
  ];
}

const LANGUAGE_CONTEXT_PATTERN =
  /\b(language|languages|lang|speak\w*|spoken|fluent|fluency|native|bilingual|multilingual|proficien\w*|communicat\w*|profileLanguage)\b/i;

const NON_CANDIDATE_LOCATION_PATTERN =
  /\b(headquarter\w*|hq|clients?\s+in|customers?\s+in|selling\s+(?:to|into|in)|market\s+in|(?:company|employer|startup|organization|org|business)\s+(?:is\s+)?(?:based|located|headquartered|in))\b/i;

function getLanguageCandidateNames(languageCode: string): string[] {
  const normalized = normalizeText(languageCode).toLowerCase();
  if (!normalized) return [];
  const baseCode = normalized.split(/[-_]/)[0] ?? "";
  const canonicalBase = baseCode === "in" ? "id" : baseCode;
  const names = new Set<string>();

  if (normalized.length >= 3 && !normalized.includes("-")) {
    names.add(normalized);
  }
  for (const alias of LANGUAGE_NAME_ALIASES[baseCode] ?? []) {
    names.add(alias);
  }
  for (const alias of LANGUAGE_NAME_ALIASES[canonicalBase] ?? []) {
    names.add(alias);
  }
  if (englishLanguageDisplayNames) {
    for (const code of [normalized, canonicalBase]) {
      if (!code) continue;
      try {
        const displayName = englishLanguageDisplayNames.of(code);
        if (displayName && displayName.toLowerCase() !== code) {
          names.add(displayName.toLowerCase());
        }
      } catch {
        // Ignore non-BCP-47 values and rely on exact code/alias matching.
      }
    }
  }
  if (
    canonicalBase &&
    typeof Intl !== "undefined" &&
    typeof Intl.DisplayNames === "function"
  ) {
    try {
      const nativeName = new Intl.DisplayNames([canonicalBase], {
        type: "language",
      }).of(canonicalBase);
      if (nativeName && nativeName.toLowerCase() !== canonicalBase) {
        names.add(nativeName.toLowerCase());
      }
    } catch {
      // Ignore locales unsupported by the runtime.
    }
  }

  return Array.from(names).filter((name) => name.length >= 3);
}

function hasLanguageUsagePhrase(field: string, languageName: string): boolean {
  const normalizedField = normalizeText(field);
  const normalizedName = normalizeText(languageName);
  if (!normalizedField || !normalizedName) return false;
  if (normalizedField.toLowerCase() === normalizedName.toLowerCase()) {
    return true;
  }
  const usagePattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])(?:(?:writes?|writing|posts?|posting|written|communicates?|operating)\\s+)?in\\s+${escapeRegExp(normalizedName)}(?=$|[.,;!?)\\]]|\\s+(?:and|or|only)\\b)`,
    "iu"
  );
  return usagePattern.test(normalizedField);
}

function isLanguageBackedByRequiredCriterion(
  languageCode: string | undefined,
  criteria: readonly TargetingCriterion[]
): boolean {
  const normalized = normalizeOptionalText(languageCode)?.toLowerCase();
  if (!normalized) return false;
  const baseCode = normalized.split(/[-_]/)[0] ?? "";
  const candidateNames = getLanguageCandidateNames(normalized);
  const codeOperatorPattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])lang:${escapeRegExp(normalized)}($|[^\\p{L}\\p{N}])`,
    "iu"
  );

  return criteria.some((criterion) => {
    if (criterion.kind !== "required") return false;
    const fields = getCriterionSearchFields(criterion);
    const contextFields = [
      criterion.id.replace(/_/g, " "),
      criterion.label,
      criterion.description,
    ];
    const hasLanguageContext = contextFields.some((field) =>
      LANGUAGE_CONTEXT_PATTERN.test(field)
    );
    const exactTermMatch =
      hasLanguageContext &&
      criterion.terms.some((term) => {
        const normalizedTerm = normalizeText(term).toLowerCase();
        return normalizedTerm === normalized || normalizedTerm === baseCode;
      });
    if (exactTermMatch) return true;

    if (fields.some((field) => codeOperatorPattern.test(field))) return true;

    return candidateNames.some((name) => {
      if (hasLanguageContext) {
        return fields.some((field) => matchesWholeToken(field, name));
      }
      return contextFields.some((field) => hasLanguageUsagePhrase(field, name));
    });
  });
}

function getLocationCandidates(location: string): string[] {
  const normalized = normalizeText(location);
  if (!normalized) return [];
  const lower = normalized.toLowerCase();
  const candidates = new Set<string>([normalized]);

  if (normalized.includes(",")) {
    const primarySegment = normalizeText(normalized.split(",")[0] ?? "");
    if (primarySegment.length >= 3) {
      candidates.add(primarySegment);
    }
  }
  for (const group of LOCATION_ALIAS_GROUPS) {
    if (group.includes(lower)) {
      for (const alias of group) {
        candidates.add(alias);
      }
    }
  }

  return Array.from(candidates);
}

function isLocationBackedByRequiredCriterion(
  location: string | undefined,
  criteria: readonly TargetingCriterion[]
): boolean {
  const normalized = normalizeOptionalText(location);
  if (!normalized) return false;
  const candidates = getLocationCandidates(normalized);

  return criteria.some((criterion) => {
    if (criterion.kind !== "required" || criterion.category !== "profile_fit") {
      return false;
    }
    if (
      [criterion.label, criterion.description].some((field) =>
        NON_CANDIDATE_LOCATION_PATTERN.test(field)
      )
    ) {
      return false;
    }
    const fields = getCriterionSearchFields(criterion);

    return candidates.some((candidate) => {
      if (/^[a-z]{2}$/i.test(candidate)) {
        const upper = candidate.toUpperCase();
        const lower = candidate.toLowerCase();
        return (
          criterion.terms.some(
            (term) => normalizeText(term).toLowerCase() === lower
          ) || fields.some((field) => matchesWholeToken(field, upper, true))
        );
      }
      return fields.some((field) => matchesWholeToken(field, candidate));
    });
  });
}

function getRequiredSearchHint(
  values: readonly string[],
  criteria: WorkspaceTargetingSpec["criteria"]
): string | undefined {
  const candidates = uniqueText(values, 2);
  if (candidates.length !== 1) {
    return undefined;
  }

  const [candidate] = candidates;
  const normalizedCandidate = candidate.toLowerCase();
  const candidatePattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_])${escapeRegExp(normalizedCandidate)}($|[^\\p{L}\\p{N}_])`,
    "iu"
  );
  const isRequired = criteria.some(
    (criterion) =>
      criterion.kind === "required" &&
      criterion.category === "profile_fit" &&
      [criterion.description, ...criterion.terms].some((value) =>
        candidatePattern.test(normalizeText(value))
      )
  );

  return isRequired ? candidate : undefined;
}

function getRequiredLanguageHint(
  values: readonly string[],
  criteria: WorkspaceTargetingSpec["criteria"]
): string | undefined {
  const candidates = uniqueText(values, 2);
  if (candidates.length !== 1) {
    return undefined;
  }

  const [candidate] = candidates;
  return isLanguageBackedByRequiredCriterion(candidate, criteria)
    ? candidate
    : undefined;
}

function toCriterionId(value: string, index: number): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return normalized || `criterion_${index + 1}`;
}

/**
 * Bounds and normalizes model-produced targeting data. This intentionally does
 * not infer criteria, exclusions, or search terms in application code.
 */
export function normalizeWorkspaceTargetingSpec(
  spec: WorkspaceTargetingSpec
): WorkspaceTargetingSpec {
  const usedIds = new Set<string>();
  const criteria = spec.criteria
    .slice(0, MAX_CRITERIA)
    .map((criterion, index) => {
      const baseId = toCriterionId(criterion.id || criterion.label, index);
      let id = baseId;
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${baseId.slice(0, 44)}_${suffix}`;
        suffix += 1;
      }
      usedIds.add(id);

      return {
        ...criterion,
        id,
        label: normalizeText(criterion.label).slice(0, 120),
        description: normalizeText(criterion.description).slice(0, 500),
        weight: Math.min(5, Math.max(1, Math.round(criterion.weight))),
        terms: uniqueText(criterion.terms, MAX_TERMS_PER_CRITERION),
      };
    });
  const locations = uniqueText(
    spec.searchHints.locations,
    MAX_SEARCH_HINTS_PER_GROUP
  );
  const roleTitles = uniqueText(
    spec.searchHints.roleTitles,
    MAX_SEARCH_HINTS_PER_GROUP
  );
  const languageCodes = uniqueText(
    spec.searchHints.languageCodes ?? [],
    MAX_SEARCH_HINTS_PER_GROUP
  );
  const requiredLocation = getRequiredSearchHint(locations, criteria);
  const requiredRoleTitle = getRequiredSearchHint(roleTitles, criteria);
  const requiredLanguage = getRequiredLanguageHint(languageCodes, criteria);

  return {
    version: 1,
    summary: normalizeText(spec.summary).slice(0, 600),
    criteria,
    searchHints: {
      entities: uniqueText(
        spec.searchHints.entities,
        MAX_SEARCH_HINTS_PER_GROUP
      ),
      activityPhrases: uniqueText(
        spec.searchHints.activityPhrases ?? [
          ...(spec.searchHints.positivePhrases ?? []),
          ...(spec.searchHints.frustrationPhrases ?? []),
        ],
        MAX_SEARCH_HINTS_PER_GROUP
      ),
      roleTitles,
      locations,
      industries: uniqueText(
        spec.searchHints.industries,
        MAX_SEARCH_HINTS_PER_GROUP
      ),
      companyNames: uniqueText(
        spec.searchHints.companyNames,
        MAX_SEARCH_HINTS_PER_GROUP
      ),
      languageCodes,
      exclusionTerms: uniqueText(
        spec.searchHints.exclusionTerms,
        MAX_SEARCH_HINTS_PER_GROUP
      ),
    },
    searchFilters: {
      twitter: {
        language:
          normalizeOptionalText(spec.searchFilters?.twitter.language) ??
          requiredLanguage,
        location:
          normalizeOptionalText(spec.searchFilters?.twitter.location) ??
          requiredLocation,
      },
      linkedinPeople: {
        location:
          normalizeOptionalText(spec.searchFilters?.linkedinPeople.location) ??
          requiredLocation,
        ...(spec.searchFilters?.linkedinPeople.excludeLocations?.length
          ? {
              excludeLocations: uniqueText(
                spec.searchFilters.linkedinPeople.excludeLocations,
                MAX_SEARCH_HINTS_PER_GROUP
              ),
            }
          : {}),
        profileLanguage:
          normalizeOptionalText(
            spec.searchFilters?.linkedinPeople.profileLanguage
          ) ?? requiredLanguage,
      },
      linkedinPosts: {
        authorJobTitle: normalizeLinkedInPostAuthorJobTitle(
          spec.searchFilters?.linkedinPosts.authorJobTitle ?? requiredRoleTitle
        ),
        datePosted: spec.searchFilters?.linkedinPosts.datePosted,
      },
    },
    ...(spec.platformScope
      ? { platformScope: normalizePlatformScope(spec.platformScope) }
      : {}),
  };
}

/**
 * Gives existing workspaces a generic qualification contract until their next
 * targeting regeneration. All values come from workspace-authored content.
 */
export function buildLegacyWorkspaceTargetingSpec(args: {
  description: string;
  profiles: Array<{
    title: string;
    painPoints: string[];
    qualificationKeywords?: string[];
  }>;
}): WorkspaceTargetingSpec {
  const profileTerms = uniqueText(
    args.profiles.flatMap((profile) => [
      profile.title,
      ...profile.painPoints,
      ...(profile.qualificationKeywords ?? []),
    ]),
    MAX_SEARCH_HINTS_PER_GROUP
  );

  return normalizeWorkspaceTargetingSpec({
    version: 1,
    summary: args.description,
    criteria: [
      {
        id: "workspace_intent",
        label: "Matches the workspace intent",
        description: args.description,
        kind: "required",
        category: "intent",
        evidence: "either",
        weight: 5,
        terms: profileTerms,
      },
      {
        id: "profile_alignment",
        label: "Matches an intended profile",
        description:
          "The person's role, organization, or situation aligns with at least one generated workspace profile.",
        kind: "preferred",
        category: "profile_fit",
        evidence: "either",
        weight: 4,
        terms: args.profiles.map((profile) => profile.title),
      },
      {
        id: "current_relevant_signal",
        label: "Shows a current relevant signal",
        description:
          "Recent first-party activity shows a signal relevant to the workspace goal.",
        kind: "preferred",
        category: "timing",
        evidence: "activity",
        weight: 3,
        terms: profileTerms,
      },
    ],
    searchHints: {
      entities: [],
      activityPhrases: profileTerms,
      roleTitles: args.profiles.map((profile) => profile.title),
      locations: [],
      industries: [],
      companyNames: [],
      languageCodes: [],
      exclusionTerms: [],
    },
    searchFilters: {
      twitter: {},
      linkedinPeople: {},
      linkedinPosts: {},
    },
  });
}

export function getDiscoveryStageRank(stage?: DiscoveryStage): number {
  if (stage === "strict") return 0;
  if (stage === "balanced") return 1;
  return 2;
}

export function getStricterDiscoveryStage(
  left: DiscoveryStage,
  right: DiscoveryStage
): DiscoveryStage {
  return getDiscoveryStageRank(left) <= getDiscoveryStageRank(right)
    ? left
    : right;
}

export function getAllowedDiscoveryStages(args: {
  bootstrapCycleCount?: number;
  bootstrapCompletedAt?: number;
}): DiscoveryStage[] {
  if (typeof args.bootstrapCompletedAt === "number") {
    return ["strict", "balanced", "broad"];
  }
  const cycle = Math.max(0, Math.floor(args.bootstrapCycleCount ?? 0));
  if (cycle === 0) return ["strict"];
  if (cycle === 1) return ["strict", "balanced"];
  return ["strict", "balanced", "broad"];
}

/**
 * Classifies which configured structured search filters are backed by hard
 * `required` or `exclusion` criteria on the targeting spec.
 */
export function getRequiredDiscoverySearchFilterFlags(
  spec: WorkspaceTargetingSpec | undefined
): RequiredDiscoverySearchFilterFlags {
  const criteria = spec?.criteria ?? [];
  const searchFilters = spec?.searchFilters;
  const excludeLocations = (
    searchFilters?.linkedinPeople?.excludeLocations ?? []
  ).filter((value) => value.trim().length > 0);

  return {
    twitterLanguage: isLanguageBackedByRequiredCriterion(
      searchFilters?.twitter?.language,
      criteria
    ),
    twitterLocation: isLocationBackedByRequiredCriterion(
      searchFilters?.twitter?.location,
      criteria
    ),
    linkedinPeopleLocation: isLocationBackedByRequiredCriterion(
      searchFilters?.linkedinPeople?.location,
      criteria
    ),
    linkedinPeopleProfileLanguage: isLanguageBackedByRequiredCriterion(
      searchFilters?.linkedinPeople?.profileLanguage,
      criteria
    ),
    linkedinPeopleExcludeLocations: excludeLocations.length > 0,
  };
}

/**
 * Resolves provider filters for a discovery stage. Strict discovery applies all
 * configured filters; balanced and broad discovery relax preferred filters
 * while preserving filters backed by required or exclusion criteria.
 */
export function resolveDiscoverySearchFiltersForStage(
  spec: WorkspaceTargetingSpec | undefined,
  stage: DiscoveryStage
): ResolvedDiscoverySearchFilters {
  const searchFilters = spec?.searchFilters;
  if (!searchFilters) {
    return {
      twitter: {},
      linkedinPeople: {},
      linkedinPosts: {},
    };
  }

  const excludeLocations = (
    searchFilters.linkedinPeople?.excludeLocations ?? []
  )
    .map((value) => normalizeText(value))
    .filter(Boolean);

  if (stage === "strict") {
    return {
      twitter: {
        language: normalizeOptionalText(searchFilters.twitter?.language),
        location: normalizeOptionalText(searchFilters.twitter?.location),
      },
      linkedinPeople: {
        location: normalizeOptionalText(searchFilters.linkedinPeople?.location),
        ...(excludeLocations.length > 0 ? { excludeLocations } : {}),
        profileLanguage: normalizeOptionalText(
          searchFilters.linkedinPeople?.profileLanguage
        ),
      },
      linkedinPosts: {
        authorJobTitle: normalizeOptionalText(
          searchFilters.linkedinPosts?.authorJobTitle
        ),
        datePosted: searchFilters.linkedinPosts?.datePosted,
      },
    };
  }

  const required = getRequiredDiscoverySearchFilterFlags(spec);

  return {
    twitter: {
      language: required.twitterLanguage
        ? normalizeOptionalText(searchFilters.twitter?.language)
        : undefined,
      location: required.twitterLocation
        ? normalizeOptionalText(searchFilters.twitter?.location)
        : undefined,
    },
    linkedinPeople: {
      location: required.linkedinPeopleLocation
        ? normalizeOptionalText(searchFilters.linkedinPeople?.location)
        : undefined,
      ...(excludeLocations.length > 0 ? { excludeLocations } : {}),
      profileLanguage: required.linkedinPeopleProfileLanguage
        ? normalizeOptionalText(searchFilters.linkedinPeople?.profileLanguage)
        : undefined,
    },
    linkedinPosts: {
      authorJobTitle: undefined,
      datePosted: undefined,
    },
  };
}

/**
 * A people-search result contains profile data but no prospect-authored
 * activity. Do not spend provider calls on that surface when even one explicit
 * requirement can only be proven from activity; those candidates cannot pass
 * the same qualification contract used by the rest of the pipeline.
 */
export function shouldUseLinkedInPeopleDiscovery(
  spec: WorkspaceTargetingSpec | undefined
): boolean {
  return !(spec?.criteria ?? []).some(
    (criterion) =>
      criterion.kind === "required" && criterion.evidence === "activity"
  );
}

/**
 * LinkedIn post search does not support a profileLanguage filter. When a
 * workspace requires a specific non-English profileLanguage and people
 * discovery can satisfy all requirements, skip LinkedIn post discovery so
 * unfiltered English post authors do not consume qualification budget.
 */
export function shouldUseLinkedInPostsDiscovery(
  spec: WorkspaceTargetingSpec | undefined
): boolean {
  if (!spec || !shouldUseLinkedInPeopleDiscovery(spec)) {
    return true;
  }
  const required = getRequiredDiscoverySearchFilterFlags(spec);
  if (!required.linkedinPeopleProfileLanguage) {
    return true;
  }
  const profileLanguage = normalizeOptionalText(
    spec.searchFilters?.linkedinPeople?.profileLanguage
  )?.toLowerCase();
  if (!profileLanguage) {
    return true;
  }
  const baseLanguage = profileLanguage.split(/[-_]/)[0] ?? "";
  return baseLanguage === "en";
}
