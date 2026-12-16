/**
 * Canonical URL and handle normalization for Benchmark #172 (Cross-Platform
 * Profile Discovery). All identity comparisons happen locally without paid
 * verifier APIs.
 */

export const TARGET_PLATFORMS = [
  "linkedin",
  "x",
  "github",
  "website",
  "blog",
  "youtube",
  "instagram",
  "threads",
  "bluesky",
] as const;

export type TargetPlatform = (typeof TARGET_PLATFORMS)[number];

export const ENTITY_KINDS = ["person", "company"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const PERSON_SEED_TYPES = [
  "x",
  "linkedin",
  "github",
  "web",
  "email",
] as const;
export type PersonSeedType = (typeof PERSON_SEED_TYPES)[number];

export const COMPANY_SEED_TYPES = ["x", "linkedin"] as const;
export type CompanySeedType = (typeof COMPANY_SEED_TYPES)[number];

export type SeedType = PersonSeedType | CompanySeedType;

const PLACEHOLDER_TOKENS = new Set([
  "",
  "-",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "unknown",
  "placeholder",
  "tbd",
  "example",
  "test",
]);

const PLACEHOLDER_HOSTS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "localhost",
  "127.0.0.1",
  "test.com",
  "foo.com",
  "bar.com",
]);

const SOCIAL_DOMAINS = new Set([
  "linkedin.com",
  "x.com",
  "twitter.com",
  "github.com",
  "instagram.com",
  "instagr.am",
  "youtube.com",
  "youtu.be",
  "threads.net",
  "threads.com",
  "bsky.app",
  "facebook.com",
  "fb.com",
  "tiktok.com",
]);

const X_RESERVED = new Set([
  "home",
  "explore",
  "notifications",
  "messages",
  "i",
  "search",
  "settings",
  "compose",
  "hashtag",
  "intent",
  "share",
  "login",
  "signup",
  "tos",
  "privacy",
  "about",
  "jobs",
  "status",
  "statuses",
]);

const LINKEDIN_RESERVED = new Set([
  "example",
  "username",
  "john-doe",
  "jane-doe",
  "your-name",
  "profile",
  "edit",
  "add",
  "dir",
  "search",
  "unavailable",
]);

const GITHUB_RESERVED = new Set([
  "features",
  "enterprise",
  "pricing",
  "topics",
  "trending",
  "collections",
  "events",
  "sponsors",
  "about",
  "site",
  "security",
  "login",
  "join",
  "explore",
  "marketplace",
  "settings",
  "notifications",
  "pulls",
  "issues",
  "orgs",
  "users",
  "search",
  "apps",
  "codespaces",
  "copilot",
  "readme",
  "customer-stories",
  "solutions",
  "resources",
]);

const INSTAGRAM_RESERVED = new Set([
  "p",
  "reel",
  "reels",
  "stories",
  "explore",
  "accounts",
  "direct",
  "tv",
  "tags",
  "locations",
  "about",
  "legal",
  "developer",
]);

const TRACKING_PARAM_PREFIXES = ["utm_", "mc_"];
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "ref",
  "ref_src",
  "ref_url",
  "s",
  "t",
  "trk",
  "trkinfo",
  "originalsubdomain",
  "locale",
  "hl",
  "si",
  "feature",
]);

const BLOG_HOSTS = new Set([
  "medium.com",
  "dev.to",
  "substack.com",
  "hashnode.dev",
]);

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function cleanHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function isSubdomainOrHost(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

/** Parses an arbitrary user-provided URL string safely after rejecting placeholders and emails. */
export function parseCandidateUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())) return null;
  if (/\s/.test(trimmed)) return null;
  // Reject bare email addresses from being misparsed as HTTP URLs.
  if (
    !/^https?:\/\//i.test(trimmed) &&
    /^[^/\s@]+@[^/\s@]+\.[^/\s@]+$/.test(trimmed)
  ) {
    return null;
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith("//")
      ? `https:${trimmed}`
      : trimmed.includes(".")
        ? `https://${trimmed}`
        : "";
  if (!withScheme) return null;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = cleanHost(parsed.hostname);
  if (!host || !host.includes(".") || PLACEHOLDER_HOSTS.has(host)) return null;
  return parsed;
}

function stripTrackingParams(url: URL): string {
  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams.entries()) {
    const lower = key.toLowerCase();
    const isTracking =
      TRACKING_PARAMS.has(lower) ||
      TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix));
    if (!isTracking) kept.append(key, value);
  }
  const query = kept.toString();
  return query ? `?${query}` : "";
}

function pathSegments(url: URL): string[] {
  return url.pathname
    .split("/")
    .map((part) => safeDecode(part).trim())
    .filter((part) => part.length > 0);
}

/** Extracts an X handle from either a profile URL or `@handle` text. */
export function normalizeXHandle(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_TOKENS.has(trimmed.toLowerCase())) return null;
  if (!trimmed.includes("/") && !trimmed.includes(".")) {
    const bare = trimmed.replace(/^@+/, "");
    if (
      /^[a-zA-Z0-9_]{1,15}$/.test(bare) &&
      !X_RESERVED.has(bare.toLowerCase())
    ) {
      return bare.toLowerCase();
    }
    return null;
  }
  const parsed = parseCandidateUrl(trimmed);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (
    host !== "x.com" &&
    host !== "twitter.com" &&
    host !== "mobile.twitter.com"
  ) {
    return null;
  }
  const parts = pathSegments(parsed);
  if (parts.length === 0) return null;
  if (
    parts.some(
      (p) => p.toLowerCase() === "status" || p.toLowerCase() === "statuses"
    )
  ) {
    return null;
  }
  const handle = parts[0].replace(/^@+/, "");
  if (
    !/^[a-zA-Z0-9_]{1,15}$/.test(handle) ||
    X_RESERVED.has(handle.toLowerCase())
  ) {
    return null;
  }
  return handle.toLowerCase();
}

export type NormalizedPlatformUrl = Readonly<{
  platform: TargetPlatform;
  url: string;
  handle: string;
  kindMismatch: boolean;
}>;

export function normalizeLinkedInUrl(
  raw: string,
  expectedKind?: EntityKind
): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
  const parts = pathSegments(parsed);
  if (parts.length < 2) return null;
  const prefix = parts[0].toLowerCase();
  const slug = parts[1].toLowerCase();
  if (!slug || LINKEDIN_RESERVED.has(slug)) return null;
  if (prefix === "in") {
    return {
      platform: "linkedin",
      url: `https://www.linkedin.com/in/${slug}`,
      handle: slug,
      kindMismatch: expectedKind !== undefined && expectedKind !== "person",
    };
  }
  if (prefix === "company" || prefix === "school") {
    return {
      platform: "linkedin",
      url: `https://www.linkedin.com/${prefix}/${slug}`,
      handle: slug,
      kindMismatch: expectedKind !== undefined && expectedKind !== "company",
    };
  }
  return null;
}

export function normalizeGitHubUrl(
  raw: string,
  expectedKind?: EntityKind
): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "github.com") return null;
  const parts = pathSegments(parsed);
  if (parts.length === 0) return null;

  let handle: string;
  if (parts.length === 2 && parts[0].toLowerCase() === "orgs") {
    if (expectedKind === "person") return null;
    handle = parts[1].toLowerCase();
  } else if (parts.length === 1) {
    handle = parts[0].toLowerCase();
  } else {
    // Multi-segment repository, blob, or issue paths are not user/org profile URLs.
    return null;
  }

  if (
    GITHUB_RESERVED.has(handle) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(handle)
  ) {
    return null;
  }
  return {
    platform: "github",
    url: `https://github.com/${handle}`,
    handle,
    kindMismatch: false,
  };
}

export function normalizeInstagramUrl(
  raw: string
): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "instagram.com" && host !== "instagr.am") return null;
  const parts = pathSegments(parsed);
  if (parts.length !== 1) return null;
  const handle = parts[0].replace(/^@+/, "").toLowerCase();
  if (
    !handle ||
    INSTAGRAM_RESERVED.has(handle) ||
    !/^[a-z0-9._]{1,30}$/.test(handle)
  ) {
    return null;
  }
  return {
    platform: "instagram",
    url: `https://www.instagram.com/${handle}`,
    handle,
    kindMismatch: false,
  };
}

export function normalizeYouTubeUrl(raw: string): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "youtube.com" && host !== "m.youtube.com") return null;
  const parts = pathSegments(parsed);
  if (parts.length === 0) return null;
  const first = parts[0];
  const lowerFirst = first.toLowerCase();
  if (first.startsWith("@")) {
    const handle = first.slice(1).toLowerCase();
    if (!handle || !/^[a-z0-9._-]{2,64}$/.test(handle)) return null;
    return {
      platform: "youtube",
      url: `https://www.youtube.com/@${handle}`,
      handle: `@${handle}`,
      kindMismatch: false,
    };
  }
  if (
    lowerFirst === "channel" &&
    parts.length >= 2 &&
    /^uc[a-z0-9_-]{8,}$/i.test(parts[1])
  ) {
    return {
      platform: "youtube",
      url: `https://www.youtube.com/channel/${parts[1]}`,
      handle: parts[1],
      kindMismatch: false,
    };
  }
  if ((lowerFirst === "c" || lowerFirst === "user") && parts.length >= 2) {
    const slug = parts[1].toLowerCase();
    if (!slug) return null;
    return {
      platform: "youtube",
      url: `https://www.youtube.com/${lowerFirst}/${slug}`,
      handle: slug,
      kindMismatch: false,
    };
  }
  return null;
}

export function normalizeThreadsUrl(raw: string): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "threads.net" && host !== "threads.com") return null;
  const parts = pathSegments(parsed);
  if (parts.length !== 1) return null;
  const handle = parts[0].replace(/^@+/, "").toLowerCase();
  if (!handle || !/^[a-z0-9._]{1,30}$/.test(handle)) return null;
  return {
    platform: "threads",
    url: `https://www.threads.net/@${handle}`,
    handle: `@${handle}`,
    kindMismatch: false,
  };
}

export function normalizeBlueskyUrl(raw: string): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (host !== "bsky.app") return null;
  const parts = pathSegments(parsed);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "profile") return null;
  const handle = parts[1].toLowerCase();
  if (!handle) return null;
  return {
    platform: "bluesky",
    url: `https://bsky.app/profile/${handle}`,
    handle,
    kindMismatch: false,
  };
}

/** Keeps a non-default port; 80 and 443 collapse because output is always https. */
function portSuffix(parsed: URL): string {
  return parsed.port && parsed.port !== "80" && parsed.port !== "443"
    ? `:${parsed.port}`
    : "";
}

export function normalizeWebOrBlogUrl(
  raw: string,
  platform: "website" | "blog"
): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  for (const social of SOCIAL_DOMAINS) {
    if (isSubdomainOrHost(host, social)) return null;
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const query = stripTrackingParams(parsed);
  const authority = `${host}${portSuffix(parsed)}`;
  const url = `https://${authority}${normalizedPath}${query}`;
  return {
    platform,
    url,
    handle: `${authority}${normalizedPath}`,
    kindMismatch: false,
  };
}

/** Normalizes a URL when the caller knows which target platform slot it belongs to. */
export function normalizeProfileUrl(
  platform: TargetPlatform,
  raw: string,
  expectedKind?: EntityKind
): NormalizedPlatformUrl | null {
  switch (platform) {
    case "x": {
      const handle = normalizeXHandle(raw);
      return handle
        ? {
            platform: "x",
            url: `https://x.com/${handle}`,
            handle,
            kindMismatch: false,
          }
        : null;
    }
    case "linkedin":
      return normalizeLinkedInUrl(raw, expectedKind);
    case "github":
      return normalizeGitHubUrl(raw, expectedKind);
    case "instagram":
      return normalizeInstagramUrl(raw);
    case "youtube":
      return normalizeYouTubeUrl(raw);
    case "threads":
      return normalizeThreadsUrl(raw);
    case "bluesky":
      return normalizeBlueskyUrl(raw);
    case "website":
    case "blog":
      return normalizeWebOrBlogUrl(raw, platform);
  }
}

/** Infers the canonical target platform from an arbitrary discovered URL. */
export function classifyProfileUrl(
  raw: string,
  expectedKind?: EntityKind
): NormalizedPlatformUrl | null {
  const parsed = parseCandidateUrl(raw);
  if (!parsed) return null;
  const host = cleanHost(parsed.hostname);
  if (
    host === "x.com" ||
    host === "twitter.com" ||
    host === "mobile.twitter.com"
  ) {
    return normalizeProfileUrl("x", raw, expectedKind);
  }
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
    return normalizeLinkedInUrl(raw, expectedKind);
  }
  if (host === "github.com") {
    return normalizeGitHubUrl(raw, expectedKind);
  }
  if (host === "instagram.com" || host === "instagr.am") {
    return normalizeInstagramUrl(raw);
  }
  if (host === "youtube.com" || host === "m.youtube.com") {
    return normalizeYouTubeUrl(raw);
  }
  if (host === "threads.net" || host === "threads.com") {
    return normalizeThreadsUrl(raw);
  }
  if (host === "bsky.app") {
    return normalizeBlueskyUrl(raw);
  }
  for (const social of SOCIAL_DOMAINS) {
    if (isSubdomainOrHost(host, social)) return null;
  }
  const pathLower = parsed.pathname.toLowerCase();
  const isBlog =
    BLOG_HOSTS.has(host) ||
    host.endsWith(".substack.com") ||
    host.endsWith(".hashnode.dev") ||
    host.endsWith(".bearblog.dev") ||
    host.startsWith("blog.") ||
    pathLower === "/blog" ||
    pathLower.startsWith("/blog/") ||
    pathLower === "/writing" ||
    pathLower === "/essays";
  return normalizeWebOrBlogUrl(raw, isBlog ? "blog" : "website");
}

/** Normalizes an email address cleanly without logging or mutating domain ownership rules. */
export function normalizeEmail(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return null;
  return trimmed;
}

/** Checks whether a normalized candidate URL matches any accepted ground-truth URL for that platform. */
export function urlsMatchForPlatform(
  platform: TargetPlatform,
  candidateRaw: string,
  acceptedRawList: readonly string[],
  expectedKind?: EntityKind
): boolean {
  const candidate = normalizeProfileUrl(platform, candidateRaw, expectedKind);
  if (!candidate || candidate.kindMismatch) return false;

  for (const expectedRaw of acceptedRawList) {
    const expected = normalizeProfileUrl(platform, expectedRaw, expectedKind);
    if (!expected) continue;
    if (candidate.url === expected.url) return true;

    // For website root URLs, allow exact host match when expected has no path and candidate is root or locale root.
    if (platform === "website") {
      const cUrl = new URL(candidate.url);
      const eUrl = new URL(expected.url);
      const cPath = cUrl.pathname.replace(/\/+$/, "");
      const ePath = eUrl.pathname.replace(/\/+$/, "");
      if (
        cleanHost(cUrl.hostname) === cleanHost(eUrl.hostname) &&
        cUrl.port === eUrl.port &&
        ePath === "" &&
        (cPath === "" || cPath === "/en" || cPath === "/index.html")
      ) {
        return true;
      }
    }
  }
  return false;
}
