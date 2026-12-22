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

/** First identifier that is not a bare number, which is a vendor id and not a LinkedIn profile id. */
function findProfileQueryUrn(
  values: ReadonlyArray<string | null | undefined>
): string | undefined {
  return buildLinkedInProfileQueryUrnCandidates(values).find(
    (candidate) => !/^\d+$/.test(candidate)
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
  const storedUrns = [
    prospect.linkedinUserUrn,
    linkedInProfile?.urn,
    author?.urn,
    author?.id,
    data?.profileUrn,
    data?.urn,
  ].map(asString);
  const profileUrn =
    findProfileQueryUrn(storedUrns) ??
    buildLinkedInProfileQueryUrnCandidates(storedUrns)[0];

  return {
    username,
    profileUrn,
  };
}

/**
 * Carries the identifier we looked a profile up with into the normalized
 * profile when the provider payload came back without a URN.
 *
 * Some treg providers echo no id, so `urn` normalizes to "" and callers that
 * page a profile's posts treat the profile as having no posts at all. The
 * identifiers the caller already supplied are the truthful fallback.
 */
export function withLinkedInProfileUrnFallback<T extends { urn: string }>(
  profile: T,
  requestedIdentifiers: ReadonlyArray<string | null | undefined>
): T {
  if (asString(profile?.urn)) {
    return profile;
  }

  const fallback = findProfileQueryUrn(requestedIdentifiers);
  return fallback ? { ...profile, urn: fallback } : profile;
}
