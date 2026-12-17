import { extractLinkedInUsername } from "../../../shared/lib/utils/url/socialProfiles";

type LooseRecord = Record<string, unknown>;

const LINKEDIN_POST_URN_PREFIXES = [
  "urn:li:activity:",
  "urn:li:ugcpost:",
  "urn:li:share:",
];
const LINKEDIN_PROFILE_URN_PREFIXES = ["urn:li:fsd_profile:", "urn:li:member:"];

function asRecord(value: unknown): LooseRecord | null {
  return typeof value === "object" && value !== null
    ? (value as LooseRecord)
    : null;
}

function asString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isLinkedInPostUrn(value?: string | null): boolean {
  const trimmed = asString(value)?.toLowerCase();
  return trimmed
    ? LINKEDIN_POST_URN_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
    : false;
}

export function normalizeLinkedInProfileQueryUrn(
  value?: string | null
): string | undefined {
  const trimmed = asString(value);
  if (!trimmed || isLinkedInPostUrn(trimmed)) {
    return undefined;
  }

  const lowerCased = trimmed.toLowerCase();
  const prefix = LINKEDIN_PROFILE_URN_PREFIXES.find((candidate) =>
    lowerCased.startsWith(candidate)
  );
  return prefix ? asString(trimmed.slice(prefix.length)) : trimmed;
}

export function requireLinkedInProfileQueryUrn(value?: string | null): string {
  const profileUrn = normalizeLinkedInProfileQueryUrn(value);
  if (!profileUrn) {
    throw new Error(
      "LinkedIn profile URN required; received a post/activity URN or an empty value."
    );
  }
  return profileUrn;
}

const LINKEDIN_MEMBER_ID_PATTERN = /^\d+$/;

/**
 * A bare numeric value (e.g. "546552") is a LinkedIn member id, not a profile
 * urn or vanity id. The profile and posts queries reject it, so callers should
 * prefer any other identifier when one is available.
 */
export function isLinkedInMemberIdOnly(value?: string | null): boolean {
  const normalized = normalizeLinkedInProfileQueryUrn(value);
  return normalized ? LINKEDIN_MEMBER_ID_PATTERN.test(normalized) : false;
}

/**
 * Picks the most usable profile urn from an ordered candidate list: the first
 * value that is not a bare member id, falling back to the first usable value.
 */
export function pickLinkedInProfileQueryUrn(
  values: ReadonlyArray<string | null | undefined>
): string | undefined {
  const normalized = values
    .map((value) => normalizeLinkedInProfileQueryUrn(value))
    .filter((value): value is string => Boolean(value));

  return (
    normalized.find((value) => !LINKEDIN_MEMBER_ID_PATTERN.test(value)) ??
    normalized[0]
  );
}

export function buildLinkedInProfileQueryUrnCandidates(
  values: ReadonlyArray<string | null | undefined>
): string[] {
  const candidates = new Set<string>();
  for (const value of values) {
    const normalized = normalizeLinkedInProfileQueryUrn(value);
    if (normalized) {
      candidates.add(normalized);
    }
  }
  return [...candidates];
}

export function resolveLinkedInProspectProfileIdentifiers(
  prospect: Record<string, unknown>
): {
  username?: string;
  profileUrn?: string;
} {
  const data = asRecord(prospect.data);
  const socialProfiles = asRecord(prospect.socialProfiles);
  const linkedInProfile = asRecord(socialProfiles?.linkedin);
  const author = asRecord(data?.author);

  const profileUrl =
    asString(linkedInProfile?.url) ??
    asString(author?.url) ??
    asString(prospect.profileUrl);
  const username =
    asString(linkedInProfile?.username) ??
    asString(data?.username) ??
    (profileUrl ? extractLinkedInUsername(profileUrl) : undefined);
  const profileUrn = pickLinkedInProfileQueryUrn([
    asString(prospect.linkedinUserUrn),
    asString(linkedInProfile?.urn),
    asString(author?.urn),
    asString(author?.id),
    asString(data?.profileUrn),
    asString(data?.urn),
  ]);

  return {
    username,
    profileUrn,
  };
}
