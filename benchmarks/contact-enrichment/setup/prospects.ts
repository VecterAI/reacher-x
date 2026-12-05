import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeDomain, type PersonaBucket } from "./schema";

/**
 * Issue #171: candidate people from the development deployment's prospects
 * (a private `npx convex data prospects --format jsonl` export), mapped to the
 * dataset's input records. Each record is checked by the freeze like any
 * other input. Nothing personal is printed; IDs are hashes of the Convex
 * document ID, never of a name or profile.
 */

// Link hubs, social sites and hosted blogs: a link to one is not a company domain.
const NOT_A_COMPANY = [
  "linktr.ee",
  "beacons.ai",
  "bio.link",
  "link.bio",
  "lnk.bio",
  "carrd.co",
  "bit.ly",
  "t.co",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "instagram.com",
  "facebook.com",
  "tiktok.com",
  "youtube.com",
  "youtu.be",
  "github.com",
  "medium.com",
  "substack.com",
  "calendly.com",
  "gumroad.com",
  "patreon.com",
  "notion.site",
  "google.com",
  "apple.com",
];

/** A company domain from a website, or null for link hubs and social sites. */
export function companyDomainOf(website: string | null | undefined) {
  if (!website) return null;
  const domain = normalizeDomain(website);
  if (typeof domain !== "string" || !/\.[a-z]{2,}$|\.xn--/.test(domain))
    return null;
  return NOT_A_COMPANY.some(
    (blocked) => domain === blocked || domain.endsWith(`.${blocked}`)
  )
    ? null
    : domain;
}

// "Owner" and "managing director" are left out: Product Owners and bank
// managing directors are employees.
const FOUNDER = /\b(?:co-?founder|founder|founding|ceo)\b/i;
const CREATOR =
  /\b(?:creator|youtuber|influencer|podcaster|newsletter|author|coach)\b/i;
// Job-seeking wording only: "seeking investors" is not a candidate.
const CANDIDATE =
  /\b(?:open to work|(?:seeking|looking for) (?:an? )?(?:new )?(?:role|position|job|opportunit))/i;

/** LinkedIn founders, creators and candidates apart from everyone else. */
export function linkedInBucket(headline: string | null): {
  bucket: PersonaBucket;
  subType: string | null;
} {
  const text = headline ?? "";
  if (FOUNDER.test(text))
    return { bucket: "founder_creator_candidate", subType: "founder" };
  if (CREATOR.test(text))
    return { bucket: "founder_creator_candidate", subType: "creator" };
  if (CANDIDATE.test(text))
    return { bucket: "founder_creator_candidate", subType: "candidate" };
  return { bucket: "linkedin_b2b", subType: null };
}

/** First and last name only for a plain two-word name; anything else stays whole. */
function splitName(name: string | null) {
  const parts = (name ?? "").trim().split(/\s+/);
  return parts.length === 2 &&
    parts.every((part) => /^\p{L}[\p{L}'-]*$/u.test(part))
    ? { firstName: parts[0]!, lastName: parts[1]! }
    : { firstName: null, lastName: null };
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const loose = z.record(z.string(), z.unknown()).catch({});

const prospectSchema = z.object({
  _id: z.string(),
  platform: z.string(),
  qualificationStatus: z.string().optional(),
  data: z.unknown(),
  qualificationProfileData: z.unknown().optional(),
  company: z.unknown().optional(),
  websiteUrl: z.unknown().optional(),
  websiteHref: z.unknown().optional(),
});

const idOf = (documentId: string) =>
  `ce-dev-${createHash("sha256").update(documentId).digest("hex").slice(0, 12)}`;

/**
 * One prospect as an input record, or null when it has too little to look up
 * (no name, or neither a profile URL nor a handle). `resolveLink` turns an X
 * profile's short link into the site it points to.
 */
export async function prospectRecord(
  document: unknown,
  resolveLink: (url: string) => Promise<string | null>
) {
  const prospect = prospectSchema.safeParse(document);
  if (!prospect.success) return null;
  const { platform } = prospect.data;
  const data = loose.parse(prospect.data.data);
  const profile = loose.parse(prospect.data.qualificationProfileData);
  const signalTier = text(prospect.data.qualificationStatus);
  if (platform === "linkedin") {
    const fullName =
      text(data.name) ??
      ([text(data.firstName), text(data.lastName)].filter(Boolean).join(" ") ||
        null);
    const linkedinUrl = text(data.linkedinUrl) ?? text(data.url);
    if (!fullName || !linkedinUrl) return null;
    const headline = text(data.headline) ?? text(profile.headline);
    const [position] = z.array(loose).catch([]).parse(profile.position);
    const { bucket, subType } = linkedInBucket(headline);
    return {
      id: idOf(prospect.data._id),
      platform: "linkedin",
      personaBucket: bucket,
      personaSubType: subType,
      signalTier,
      fullName,
      firstName: text(data.firstName),
      lastName: text(data.lastName),
      linkedinUrl,
      xHandle: null,
      company: text(prospect.data.company) ?? text(position?.companyName),
      companyDomain: companyDomainOf(text(prospect.data.websiteUrl)),
      title: headline,
      location: null,
    };
  }
  if (platform === "twitter") {
    const user = loose.parse(data.user);
    const xHandle = text(user.screen_name);
    const fullName = text(user.name);
    if (!xHandle || !fullName) return null;
    // The first site that is a company domain; a link hub falls through.
    let companyDomain: string | null = null;
    for (const site of [
      text(prospect.data.websiteUrl),
      text(prospect.data.websiteHref),
    ])
      companyDomain ??= companyDomainOf(site);
    if (companyDomain === null && text(user.url))
      companyDomain = companyDomainOf(await resolveLink(text(user.url)!));
    const names = splitName(fullName);
    // "X with a domain" needs a real name and a company domain; anything
    // else is handle-only.
    const withDomain = companyDomain !== null && names.firstName !== null;
    return {
      id: idOf(prospect.data._id),
      platform: "x",
      personaBucket: withDomain ? "x_with_domain" : "x_handle_only",
      personaSubType: null,
      signalTier,
      fullName,
      ...names,
      linkedinUrl: null,
      xHandle,
      company: null,
      companyDomain: withDomain ? companyDomain : null,
      title: null,
      location: text(user.location),
    };
  }
  return null;
}

/**
 * Where an X short link (t.co) points, read from its redirect without
 * following it; null when it does not redirect.
 */
export async function resolveShortLink(
  url: string,
  fetcher: typeof fetch = fetch
): Promise<string | null> {
  if (!/^https:\/\/t\.co\/[A-Za-z0-9]+$/.test(url)) return url;
  try {
    const response = await fetcher(url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    // Only a redirect says where the link points.
    return response.status >= 300 && response.status < 400
      ? response.headers.get("location")
      : null;
  } catch {
    return null;
  }
}
