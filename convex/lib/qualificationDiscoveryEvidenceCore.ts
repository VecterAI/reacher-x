"use node";

import type { ActionCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { getStringProperty, isRecord } from "./typeGuards";
import {
  areLinkedInProfileUrnsEquivalent,
  resolveLinkedInProspectProfileIdentifiers,
} from "../integrations/linkedin/profileIdentity";
import { getLearningTargetingFingerprint } from "./learningTargetingHelpers";
import {
  sanitizeLinkedInProfileForWorkflow,
  sanitizeWorkflowString,
} from "./workflowSafeProspect";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";

const MAX_QUALIFICATION_POSITIONS = 10;
const MAX_QUALIFICATION_POSITION_DESCRIPTIONS = 5;
const MAX_QUALIFICATION_POSITION_DESCRIPTION_CHARS = 4000;
const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;
const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export type QualificationPositionDate = {
  year: number;
  month?: number;
};

export type QualificationPositionRecord = {
  title: string;
  companyName: string;
  start?: QualificationPositionDate;
  end?: QualificationPositionDate;
  isCurrent?: true;
  description?: string;
};

export type QualificationExperienceSummary = {
  yearsSinceFirstRole?: number;
  yearsInCurrentRole?: number;
};

/** Normalizes a provider position date, dropping invalid/zero years and months. */
export function normalizeQualificationPositionDate(
  value: unknown
): QualificationPositionDate | undefined {
  if (!isRecord(value)) return undefined;
  const year = value.year;
  if (
    typeof year !== "number" ||
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2200
  ) {
    return undefined;
  }
  const month = value.month;
  if (
    typeof month === "number" &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12
  ) {
    return { year, month };
  }
  return { year };
}

export function formatQualificationPositionDate(
  date: QualificationPositionDate
): string {
  if (date.month !== undefined) {
    const label = MONTH_LABELS[date.month - 1];
    if (label) return `${label} ${date.year}`;
  }
  return String(date.year);
}

function getRawQualificationPositions(
  profile: Record<string, unknown>
): Record<string, unknown>[] {
  const rawPositions =
    Array.isArray(profile.fullPositions) && profile.fullPositions.length > 0
      ? profile.fullPositions
      : Array.isArray(profile.position)
        ? profile.position
        : [];
  return rawPositions.filter(isRecord);
}

/**
 * Builds up to 10 dated roles from `fullPositions` (falling back to
 * `position`), keeping descriptions only on the 5 most recent roles.
 */
export function buildQualificationPositions(
  profile: Record<string, unknown>
): QualificationPositionRecord[] {
  return getRawQualificationPositions(profile)
    .slice(0, MAX_QUALIFICATION_POSITIONS)
    .map((position, index) => {
      const start = normalizeQualificationPositionDate(position.start);
      const end = normalizeQualificationPositionDate(position.end);
      const record: QualificationPositionRecord = {
        title: getStringProperty(position, "title") ?? "",
        companyName: getStringProperty(position, "companyName") ?? "",
      };
      if (start) {
        record.start = start;
      }
      if (end) {
        record.end = end;
      } else if (start) {
        record.isCurrent = true;
      }
      if (index < MAX_QUALIFICATION_POSITION_DESCRIPTIONS) {
        record.description = sanitizeWorkflowString(
          getStringProperty(position, "description") ?? ""
        ).slice(0, MAX_QUALIFICATION_POSITION_DESCRIPTION_CHARS);
      }
      return record;
    });
}

function toPositionDateTimestampMs(date: QualificationPositionDate): number {
  return Date.UTC(date.year, (date.month ?? 1) - 1, 1);
}

function roundYears(ms: number): number {
  return Math.max(0, Math.round((ms / MS_PER_YEAR) * 10) / 10);
}

/** Computes coarse tenure totals from normalized dated roles. */
export function computeQualificationExperienceSummary(
  positions: readonly QualificationPositionRecord[],
  nowMs: number = getCurrentUTCTimestamp()
): QualificationExperienceSummary | undefined {
  let earliestStartMs: number | undefined;
  let currentStartMs: number | undefined;
  for (const position of positions) {
    if (!position.start) continue;
    const startMs = toPositionDateTimestampMs(position.start);
    if (earliestStartMs === undefined || startMs < earliestStartMs) {
      earliestStartMs = startMs;
    }
    if (currentStartMs === undefined && position.isCurrent) {
      currentStartMs = startMs;
    }
  }
  if (earliestStartMs === undefined && currentStartMs === undefined) {
    return undefined;
  }
  return {
    ...(earliestStartMs !== undefined
      ? { yearsSinceFirstRole: roundYears(nowMs - earliestStartMs) }
      : {}),
    ...(currentStartMs !== undefined
      ? { yearsInCurrentRole: roundYears(nowMs - currentStartMs) }
      : {}),
  };
}

function formatQualificationRoleLine(
  position: Record<string, unknown>
): string {
  const heading = [
    getStringProperty(position, "title"),
    getStringProperty(position, "companyName"),
  ]
    .filter((text): text is string => Boolean(text?.trim()))
    .join(", ");
  const start = normalizeQualificationPositionDate(position.start);
  const end = normalizeQualificationPositionDate(position.end);
  const dateRange = start
    ? `${formatQualificationPositionDate(start)} to ${end ? formatQualificationPositionDate(end) : "present"}`
    : end
      ? `until ${formatQualificationPositionDate(end)}`
      : undefined;
  if (!heading) return dateRange ?? "";
  return dateRange ? `${heading} (${dateRange})` : heading;
}

export type AcquiredQualificationLinkedInProfile =
  | {
      cached: true;
      profileData: Record<string, unknown>;
      evidencePosts: Record<string, unknown>[];
    }
  | {
      cached: false;
      workspace: Doc<"workspaces">;
      profileData: Record<string, unknown>;
      urn: string;
    };

/** Fetch and verify a LinkedIn people-search seed's full profile before posts. */
export async function acquireQualificationLinkedInProfile(
  ctx: ActionCtx,
  prospect: Doc<"prospects">
): Promise<AcquiredQualificationLinkedInProfile | null> {
  if (
    prospect.platform !== "linkedin" ||
    prospect.discoverySource !== "search_people"
  )
    return null;
  if (
    isRecord(prospect.qualificationProfileData) &&
    prospect.qualificationEvidenceFetchedAt
  ) {
    return {
      cached: true,
      profileData: prospect.qualificationProfileData,
      evidencePosts: (prospect.evidencePosts ?? []).filter(isRecord),
    };
  }
  const identifiers = resolveLinkedInProspectProfileIdentifiers(prospect);
  if (!identifiers.username && !identifiers.profileUrn)
    throw new Error(
      "[QualificationEvidence] LinkedIn profile identity unavailable"
    );
  const workspace = await ctx.runQuery(internal.workspaces.getById, {
    workspaceId: prospect.workspaceId,
  });
  if (!workspace)
    throw new Error("[QualificationEvidence] Workspace no longer exists");
  const result = await ctx.runAction(
    internal.integrations.linkedin.getProfile.getProfile,
    {
      username: identifiers.username,
      urn: identifiers.profileUrn,
      includeContactInfo: false,
    }
  );
  if (!result.success || !isRecord(result.profile))
    throw new Error(
      `[QualificationEvidence] ${result.error ?? "Profile fetch failed"}`
    );
  const profile = result.profile;
  const sameUsername =
    identifiers.username &&
    profile.username?.toLowerCase() === identifiers.username.toLowerCase();
  const sameUrn =
    identifiers.profileUrn &&
    [profile.urn, String(profile.id)].some((id) =>
      areLinkedInProfileUrnsEquivalent(id, identifiers.profileUrn)
    );
  // A stable known identity takes precedence over a mutable/reused username.
  if (identifiers.profileUrn ? !sameUrn : !sameUsername)
    throw new Error(
      "[QualificationEvidence] Provider returned a different profile"
    );
  const username =
    getStringProperty(profile, "username")?.trim() || identifiers.username;
  const urn = getStringProperty(profile, "urn")?.trim();
  if (!username || !/^[\p{L}\p{N}_-]+$/u.test(username) || !urn) {
    throw new Error(
      "[QualificationEvidence] Provider profile is missing a valid public username or URN"
    );
  }
  const rawPositions = getRawQualificationPositions(profile);
  const allDatedPositions = rawPositions.map((position) => {
    const start = normalizeQualificationPositionDate(position.start);
    const end = normalizeQualificationPositionDate(position.end);
    return {
      title: getStringProperty(position, "title") ?? "",
      companyName: getStringProperty(position, "companyName") ?? "",
      ...(start ? { start } : {}),
      ...(end ? { end } : start ? { isCurrent: true as const } : {}),
    };
  });
  const positions = buildQualificationPositions(profile);
  const experienceSummary = computeQualificationExperienceSummary(
    allDatedPositions,
    getCurrentUTCTimestamp()
  );
  const sanitizedProfile = sanitizeLinkedInProfileForWorkflow(profile);
  const discoveryProfileLanguage =
    prospect.discoveryContext?.linkedinProfileLanguage?.trim();
  const profileData = {
    ...sanitizedProfile,
    ...(discoveryProfileLanguage && !sanitizedProfile.profileLanguage
      ? { profileLanguage: discoveryProfileLanguage }
      : {}),
    // Retain actual responsibilities and dates; the generic workflow sanitizer keeps only company names.
    position: positions,
    ...(experienceSummary ? { experienceSummary } : {}),
    url: `https://www.linkedin.com/in/${encodeURIComponent(username)}`,
  };
  return { cached: false, workspace, profileData, urn };
}

/** Fetch recent posts for a verified profile and persist both profile and posts. */
export async function completeQualificationLinkedInPostsEvidence(
  ctx: ActionCtx,
  args: {
    prospect: Doc<"prospects">;
    workspace: Doc<"workspaces">;
    profileData: Record<string, unknown>;
    urn: string;
  }
): Promise<{
  profileData: Record<string, unknown>;
  evidencePosts: Record<string, unknown>[];
}> {
  const activity = await ctx.runAction(
    internal.integrations.linkedin.getProfilePosts.getProfilePostsInternal,
    {
      urn: args.urn,
      maxPosts: 10,
    }
  );
  // Empty/private activity is a successful bounded lookup; network failures throw and retry.
  const evidencePosts = activity.posts.map((post) => ({
    ...post,
    id: post.urn,
    url: post.url ?? `https://www.linkedin.com/feed/update/${post.urn}`,
  }));
  await ctx.runMutation(
    internal.prospects.saveQualificationDiscoveryEvidenceInternal,
    {
      prospectId: args.prospect._id,
      workspaceId: args.prospect.workspaceId,
      expectedTargetingFingerprint: getLearningTargetingFingerprint(
        args.workspace
      ),
      profileData: args.profileData,
      evidencePosts,
    }
  );
  return { profileData: args.profileData, evidencePosts };
}

/** Persist only the fetched profile without marking posts as fetched. */
export async function persistQualificationLinkedInProfileOnly(
  ctx: ActionCtx,
  args: {
    prospect: Doc<"prospects">;
    workspace: Doc<"workspaces">;
    profileData: Record<string, unknown>;
  }
): Promise<void> {
  await ctx.runMutation(
    internal.prospects.saveQualificationDiscoveryEvidenceInternal,
    {
      prospectId: args.prospect._id,
      workspaceId: args.prospect.workspaceId,
      expectedTargetingFingerprint: getLearningTargetingFingerprint(
        args.workspace
      ),
      profileData: args.profileData,
      evidencePosts: [],
      markPostsFetched: false,
    }
  );
}

/** Bounded evidence acquisition for people-search seeds, before any fit verdict. */
export async function collectQualificationDiscoveryEvidence(
  ctx: ActionCtx,
  prospect: Doc<"prospects">
): Promise<{
  profileData: Record<string, unknown>;
  evidencePosts: Record<string, unknown>[];
} | null> {
  const acquired = await acquireQualificationLinkedInProfile(ctx, prospect);
  if (!acquired) return null;
  if (acquired.cached) {
    return {
      profileData: acquired.profileData,
      evidencePosts: acquired.evidencePosts,
    };
  }
  return await completeQualificationLinkedInPostsEvidence(ctx, {
    prospect,
    workspace: acquired.workspace,
    profileData: acquired.profileData,
    urn: acquired.urn,
  });
}

function formatLanguageProficiency(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (!/^[A-Z0-9_]+$/.test(trimmed)) return trimmed;
  const words = trimmed.toLowerCase().split("_").filter(Boolean);
  if (words.length === 0) return "";
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return words.join(" ");
}

function formatProfileLanguageCode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "";
  try {
    const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
    const displayName = displayNames.of(trimmed);
    if (displayName && displayName.toLowerCase() !== trimmed.toLowerCase()) {
      return `${displayName} (${trimmed})`;
    }
  } catch {
    // Fall back to the raw code if Intl cannot resolve it.
  }
  return trimmed;
}

function formatQualificationLanguages(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const formatted = value
    .flatMap((entry) => {
      if (typeof entry === "string") {
        const name = entry.trim();
        return name ? [name] : [];
      }
      if (!isRecord(entry)) return [];
      const name =
        getStringProperty(entry, "name") ??
        getStringProperty(entry, "language") ??
        getStringProperty(entry, "title");
      if (!name?.trim()) return [];
      const rawProficiency =
        getStringProperty(entry, "proficiency") ??
        getStringProperty(entry, "level") ??
        "";
      const proficiency = formatLanguageProficiency(rawProficiency);
      return [proficiency ? `${name.trim()} (${proficiency})` : name.trim()];
    })
    .filter(Boolean);
  return formatted.length > 0
    ? `Languages: ${formatted.join(", ")}`
    : undefined;
}

/** Real provider profile text, not search snippets or synthetic persona data. */
export function getQualificationProfileText(
  profile: Record<string, unknown>
): string {
  const positions = Array.isArray(profile.position)
    ? profile.position.filter(isRecord).slice(0, MAX_QUALIFICATION_POSITIONS)
    : [];
  const summaryParts: string[] = [];
  if (isRecord(profile.experienceSummary)) {
    const { yearsSinceFirstRole, yearsInCurrentRole } =
      profile.experienceSummary;
    if (
      typeof yearsSinceFirstRole === "number" &&
      Number.isFinite(yearsSinceFirstRole)
    ) {
      summaryParts.push(`${yearsSinceFirstRole} years since first role`);
    }
    if (
      typeof yearsInCurrentRole === "number" &&
      Number.isFinite(yearsInCurrentRole)
    ) {
      summaryParts.push(`${yearsInCurrentRole} years in current role`);
    }
  }
  const profileLanguage = getStringProperty(profile, "profileLanguage")?.trim();
  const isOpenToWork =
    profile.isOpenToWork === true || profile.openToWork === true;
  const isHiring = profile.isHiring === true || profile.hiring === true;
  return [
    getStringProperty(profile, "headline"),
    getStringProperty(profile, "summary"),
    isOpenToWork ? "LinkedIn profile badge: Open to work" : undefined,
    isHiring ? "LinkedIn profile badge: Hiring" : undefined,
    formatQualificationLanguages(profile.languages),
    profileLanguage
      ? `LinkedIn profile language: ${formatProfileLanguageCode(profileLanguage)}`
      : undefined,
    summaryParts.length > 0
      ? `Experience summary: ${summaryParts.join(", ")}`
      : undefined,
    ...positions.flatMap((position) => [
      formatQualificationRoleLine(position),
      getStringProperty(position, "description"),
    ]),
  ]
    .filter((text): text is string => Boolean(text?.trim()))
    .join("\n");
}
