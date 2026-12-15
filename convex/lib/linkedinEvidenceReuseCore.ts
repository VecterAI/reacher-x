import { getStringProperty, isRecord } from "./typeGuards";

/** Default window during which stored LinkedIn profile and post evidence can be reused. */
export const DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_HOURS = 24;
export const DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS =
  DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_HOURS * 60 * 60 * 1000;

/** Default per-prospect cap on LinkedIn finance keyword post-search calls during enrichment. */
export const DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS = 3;
export const MAX_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS = 20;

/** Finance-related keywords searched in a prospect's posts when finance signals matter. */
export const LINKEDIN_FINANCE_KEYWORDS = [
  "MRR",
  "ARR",
  "revenue",
  "raised",
  "funding",
  "Series A",
  "Series B",
  "profit",
  "valuation",
] as const;

const FINANCE_TARGETING_SIGNAL_REGEX =
  /\b(mrr|arr|revenue|funding|funded|fundrais\w*|raised|series\s+[a-d]|seed\s+round|pre-seed|profit|profitable|profitability|valuation|bootstrapped|venture\s+capital|vc-backed|investors?|capital\s+raise|runway|burn\s+rate|ebitda)\b/i;

export interface WorkspaceFinanceTargetingShape {
  description?: string;
  seedDescription?: string;
  improvedDescription?: string;
  icps?: Array<{
    title?: string;
    description?: string;
    painPoints?: string[];
    qualificationKeywords?: string[];
  }>;
  targetingSpec?: {
    summary?: string;
    criteria?: Array<{
      label?: string;
      description?: string;
      terms?: string[];
    }>;
    searchHints?: {
      entities?: string[];
      activityPhrases?: string[];
      industries?: string[];
    };
  };
}

/**
 * Parse `LINKEDIN_EVIDENCE_FRESHNESS_HOURS` into milliseconds.
 * Falls back to 24 hours when unset or invalid.
 */
export function resolveLinkedInEvidenceFreshnessMs(value?: string): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS;
  }

  const parsedHours = Number(trimmed);
  if (!Number.isFinite(parsedHours) || parsedHours <= 0) {
    return DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS;
  }

  return Math.round(parsedHours * 60 * 60 * 1000);
}

/**
 * Parse `LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS` (0 disables extra search).
 * Falls back to 3 when unset or invalid, clamped to [0, 20].
 */
export function resolveLinkedInFinanceKeywordSearchMaxCalls(
  value?: string
): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS;
  }

  if (!/^\d+$/.test(trimmed)) {
    return DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS;
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS;
  }

  return Math.min(
    MAX_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS,
    Math.max(0, parsed)
  );
}

/** True when `fetchedAt` is valid and within `freshnessMs` of `nowMs`. */
export function isLinkedInEvidenceTimestampFresh(
  fetchedAt: number | undefined,
  nowMs: number,
  freshnessMs: number = DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS
): boolean {
  if (
    typeof fetchedAt !== "number" ||
    !Number.isFinite(fetchedAt) ||
    fetchedAt <= 0
  ) {
    return false;
  }
  if (!Number.isFinite(freshnessMs) || freshnessMs <= 0) {
    return false;
  }
  return nowMs - fetchedAt <= freshnessMs;
}

/** True when stored qualification profile data has usable profile fields. */
export function hasUsableQualificationProfileData(
  profileData: unknown
): profileData is Record<string, unknown> {
  if (!isRecord(profileData)) {
    return false;
  }

  return Boolean(
    getStringProperty(profileData, "urn") ||
    getStringProperty(profileData, "username") ||
    getStringProperty(profileData, "publicIdentifier") ||
    getStringProperty(profileData, "firstName") ||
    getStringProperty(profileData, "lastName") ||
    getStringProperty(profileData, "name") ||
    getStringProperty(profileData, "headline") ||
    getStringProperty(profileData, "linkedinUrl") ||
    getStringProperty(profileData, "url")
  );
}

/**
 * True when LinkedIn enrichment can skip live profile and recent-posts reads
 * and reuse what qualification already fetched and saved.
 */
export function canReuseQualificationEvidenceForEnrichment(args: {
  qualificationProfileData: unknown;
  qualificationEvidenceFetchedAt: number | undefined;
  hasStoredEvidencePosts: boolean;
  nowMs: number;
  freshnessMs?: number;
}): boolean {
  return (
    args.hasStoredEvidencePosts &&
    hasUsableQualificationProfileData(args.qualificationProfileData) &&
    isLinkedInEvidenceTimestampFresh(
      args.qualificationEvidenceFetchedAt,
      args.nowMs,
      args.freshnessMs
    )
  );
}

/** Return the most recent timestamp when a prospect's LinkedIn posts were fetched. */
export function getStoredLinkedInEvidenceFetchedAt(prospect: {
  qualificationEvidenceFetchedAt?: unknown;
  enrichmentEvidenceFetchedAt?: unknown;
}): number | undefined {
  const qualificationTs =
    typeof prospect.qualificationEvidenceFetchedAt === "number" &&
    Number.isFinite(prospect.qualificationEvidenceFetchedAt) &&
    prospect.qualificationEvidenceFetchedAt > 0
      ? prospect.qualificationEvidenceFetchedAt
      : undefined;
  const enrichmentTs =
    typeof prospect.enrichmentEvidenceFetchedAt === "number" &&
    Number.isFinite(prospect.enrichmentEvidenceFetchedAt) &&
    prospect.enrichmentEvidenceFetchedAt > 0
      ? prospect.enrichmentEvidenceFetchedAt
      : undefined;

  if (qualificationTs === undefined) return enrichmentTs;
  if (enrichmentTs === undefined) return qualificationTs;
  return Math.max(qualificationTs, enrichmentTs);
}

/**
 * True when outreach can reuse stored `prospect.evidencePosts` instead of
 * making live LinkedIn profile + recent-posts provider calls.
 */
export function canReuseStoredLinkedInPosts(args: {
  fetchedAt: number | undefined;
  evidencePosts: unknown;
  nowMs: number;
  freshnessMs?: number;
}): boolean {
  return (
    Array.isArray(args.evidencePosts) &&
    isLinkedInEvidenceTimestampFresh(
      args.fetchedAt,
      args.nowMs,
      args.freshnessMs
    )
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Check if already-fetched posts contain any finance keyword.
 * Uses word boundaries so short acronyms like "ARR" do not match "array".
 */
export function postsContainFinanceKeyword(
  posts: ReadonlyArray<{ text?: string }>,
  keywords: ReadonlyArray<string> = LINKEDIN_FINANCE_KEYWORDS
): boolean {
  if (posts.length === 0 || keywords.length === 0) {
    return false;
  }

  const patterns = keywords
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0)
    .map((keyword) => new RegExp(`\\b${escapeRegex(keyword)}\\b`, "i"));

  return posts.some((post) => {
    const text = post.text?.trim();
    if (!text) return false;
    return patterns.some((pattern) => pattern.test(text));
  });
}

/**
 * Determine whether a workspace's targeting signals involve finance, revenue,
 * funding, or profitability so non-finance workspaces skip extra finance post
 * searches during LinkedIn enrichment.
 */
export function workspaceTargetingUsesFinanceSignals(
  workspace: WorkspaceFinanceTargetingShape | null | undefined
): boolean {
  if (!workspace) {
    return false;
  }

  const textParts: string[] = [];

  if (workspace.description) textParts.push(workspace.description);
  if (workspace.seedDescription) textParts.push(workspace.seedDescription);
  if (workspace.improvedDescription)
    textParts.push(workspace.improvedDescription);

  if (workspace.targetingSpec) {
    if (workspace.targetingSpec.summary) {
      textParts.push(workspace.targetingSpec.summary);
    }
    for (const criterion of workspace.targetingSpec.criteria ?? []) {
      if (criterion.label) textParts.push(criterion.label);
      if (criterion.description) textParts.push(criterion.description);
      if (criterion.terms?.length) textParts.push(...criterion.terms);
    }
    const hints = workspace.targetingSpec.searchHints;
    if (hints) {
      if (hints.entities?.length) textParts.push(...hints.entities);
      if (hints.activityPhrases?.length)
        textParts.push(...hints.activityPhrases);
      if (hints.industries?.length) textParts.push(...hints.industries);
    }
  }

  for (const icp of workspace.icps ?? []) {
    if (icp.title) textParts.push(icp.title);
    if (icp.description) textParts.push(icp.description);
    if (icp.painPoints?.length) textParts.push(...icp.painPoints);
    if (icp.qualificationKeywords?.length) {
      textParts.push(...icp.qualificationKeywords);
    }
  }

  return textParts.some((part) => FINANCE_TARGETING_SIGNAL_REGEX.test(part));
}

export type FinanceKeywordSearchDecision =
  | { shouldRun: false; reason: "disabled_by_cap" }
  | { shouldRun: false; reason: "already_satisfied_by_posts" }
  | { shouldRun: false; reason: "workspace_not_targeting_finance" }
  | { shouldRun: true; reason: "run"; maxCalls: number };

/**
 * Decide whether LinkedIn enrichment should spend extra provider calls on a
 * finance keyword post search.
 */
export function shouldRunLinkedInFinanceKeywordSearch(args: {
  maxCalls: number;
  workspace: WorkspaceFinanceTargetingShape | null | undefined;
  existingPosts: ReadonlyArray<{ text?: string }>;
}): FinanceKeywordSearchDecision {
  if (args.maxCalls <= 0) {
    return { shouldRun: false, reason: "disabled_by_cap" };
  }

  if (postsContainFinanceKeyword(args.existingPosts)) {
    return { shouldRun: false, reason: "already_satisfied_by_posts" };
  }

  if (!workspaceTargetingUsesFinanceSignals(args.workspace)) {
    return { shouldRun: false, reason: "workspace_not_targeting_finance" };
  }

  return { shouldRun: true, reason: "run", maxCalls: args.maxCalls };
}
