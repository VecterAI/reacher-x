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

function decodeLinkedInProfileUrnMemberBytes(
  normalizedUrn: string
): { family: number; memberBytes: Uint8Array } | null {
  if (!/^(ACo|ACw)[A-Za-z0-9_-]{10,}$/.test(normalizedUrn)) {
    return null;
  }
  const base64 = normalizedUrn.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    if (binary.length < 9) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytes[0] !== 0x00 || (bytes[1] !== 0x2a && bytes[1] !== 0x2c)) {
      return null;
    }
    return { family: bytes[1], memberBytes: bytes.subarray(2, 9) };
  } catch {
    return null;
  }
}

/**
 * LinkedIn search returns `ACw...` URNs while profile fetches return canonical
 * `ACo...` URNs for the same member. Both encode the same member ID at byte
 * offsets 2..8, so compare those bytes only across `ACw`/`ACo` families.
 */
export function areLinkedInProfileUrnsEquivalent(
  left?: string | null,
  right?: string | null
): boolean {
  const normalizedLeft = normalizeLinkedInProfileQueryUrn(left);
  const normalizedRight = normalizeLinkedInProfileQueryUrn(right);
  if (!normalizedLeft || !normalizedRight) {
    return false;
  }
  if (normalizedLeft === normalizedRight) {
    return true;
  }
  const decodedLeft = decodeLinkedInProfileUrnMemberBytes(normalizedLeft);
  const decodedRight = decodeLinkedInProfileUrnMemberBytes(normalizedRight);
  if (!decodedLeft || !decodedRight) {
    return false;
  }
  // Same-family URNs (both ACo or both ACw) must match their full string.
  if (decodedLeft.family === decodedRight.family) {
    return false;
  }
  for (let i = 0; i < decodedLeft.memberBytes.length; i += 1) {
    if (decodedLeft.memberBytes[i] !== decodedRight.memberBytes[i]) {
      return false;
    }
  }
  return true;
}
