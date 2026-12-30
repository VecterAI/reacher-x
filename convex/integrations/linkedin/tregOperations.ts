"use node";

import type { ActionCtx } from "../../_generated/server";
import type { LinkdApiPurpose } from "../../lib/benchmarkLinkdApiCap";
import type { LinkedInCompany } from "./getCompany";
import type { LinkedInContactInfo, LinkedInProfile } from "./getProfile";
import type { LinkedInProfilePost } from "./getProfilePosts";
import type { LinkedInPerson } from "./searchPeople";
import type { LinkedInPost } from "./searchPosts";
import { requestTregWithFallback, type TregCallAttempt } from "./tregClient";
import {
  filterLinkedInPostsByDatePosted,
  filterLinkedInPostsByKeyword,
  mapDatePostedToAnyApi,
  mapDatePostedToHarvestLimit,
  mapDatePostedToScrapeCreators,
  mapSortByToHarvest,
  normalizeTregCompany,
  normalizeTregContactEnrichment,
  normalizeTregGeoLookup,
  normalizeTregPeopleSearchPage,
  normalizeTregPostCommentsPage,
  normalizeTregProfilePostsPage,
  normalizeTregSearchPostsPage,
  normalizeTregUserProfile,
  parseFetchinCommentsCursor,
  toLinkedInSearchPostFromProfilePost,
  type TregProfileSupplemental,
} from "./tregNormalizers";

function isRawProfileUrnId(value: string): boolean {
  return /^ACoA[A-Za-z0-9_-]{8,}$/.test(value) || value.startsWith("urn:li:");
}

function toLinkedInProfileUrl(identifier: string): string {
  if (/^https?:\/\//i.test(identifier)) return identifier;
  const clean = identifier.replace(/^urn:li:fsd_profile:/i, "").trim();
  return `https://www.linkedin.com/in/${clean}`;
}

function toLinkedInPostUrn(urnOrId: string): string {
  const trimmed = urnOrId.trim();
  if (trimmed.startsWith("urn:li:") || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^\d+$/.test(trimmed)) {
    return `urn:li:activity:${trimmed}`;
  }
  return trimmed;
}

/** Resolve a location string into a LinkedIn numeric geoId via treg.to (free). */
export async function lookupTregLinkedInGeoId(
  ctx: ActionCtx,
  location: string
): Promise<string | undefined> {
  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.searchPeople.geoLookup:${location}`,
    attempts: [
      {
        toolId: "harvestapi.linkedin.geo.search",
        method: "GET",
        query: { search: location },
        parse: normalizeTregGeoLookup,
      },
    ],
  });
  return result.data;
}

/**
 * Normalizes language codes to HarvestAPI `profileLanguages` keys (e.g. "ru",
 * "en"; Indonesian uses "in" in HarvestAPI's SDK map).
 */
export function normalizeHarvestProfileLanguage(code: string): string {
  const base = code.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  if (base === "id") return "in";
  return base || code.trim();
}

function mapDatePostedToTreg(datePosted?: string): string | undefined {
  switch (datePosted) {
    case "past-24h":
      return "last-day";
    case "past-week":
      return "last-week";
    case "past-month":
      return "last-month";
    case "past-year":
      return "last-year";
    default:
      return undefined;
  }
}

/** Search LinkedIn people via harvestapi leads search when language/exclusions apply, else treg.people.search. */
export async function searchTregLinkedInPeoplePage(
  ctx: ActionCtx,
  args: {
    query: string;
    searchMode: "title" | "keyword";
    geoUrn?: string;
    location?: string;
    excludeLocations?: string[];
    profileLanguage?: string;
    start: number;
    count: number;
    cursor?: string;
  }
): Promise<{
  people: LinkedInPerson[];
  total: number;
  start: number;
  hasMore: boolean;
  nextCursor: string | null;
}> {
  const limit = Math.min(Math.max(args.count, 10), 25);
  const page = Math.max(
    1,
    Math.floor(args.start / Math.max(args.count, 1)) + 1
  );
  const excludeLocations = (args.excludeLocations ?? [])
    .map((value) => value.trim())
    .filter(Boolean);
  const profileLanguage = args.profileLanguage?.trim();

  // Routed people search endpoints do not accept profileLanguage or
  // excludeLocations. When either filter is active, use HarvestAPI leads search
  // exclusively so we never silently drop the filter.
  if (profileLanguage || excludeLocations.length > 0) {
    const result = await requestTregWithFallback(ctx, {
      consumer: `linkedin.searchPeople.filtered:${args.searchMode}:${args.query}`,
      attempts: [
        {
          toolId: "harvestapi.linkedin.leads.search",
          method: "GET",
          // Filtered HarvestAPI leads searches (profileLanguages /
          // excludeLocations) can exceed the 25s default Treg timeout.
          timeoutMs: 60_000,
          query: {
            ...(args.searchMode === "title"
              ? { currentJobTitles: args.query }
              : { search: args.query }),
            geoIds: args.geoUrn,
            locations: args.geoUrn ? undefined : args.location,
            profileLanguages: profileLanguage
              ? normalizeHarvestProfileLanguage(profileLanguage)
              : undefined,
            excludeLocations:
              excludeLocations.length > 0
                ? excludeLocations.join(",")
                : undefined,
            page,
          },
          parse: (raw) =>
            normalizeTregPeopleSearchPage(raw, {
              start: args.start,
              count: limit,
            }),
        },
      ],
    });
    return result.data;
  }

  const attempts: TregCallAttempt<{
    people: LinkedInPerson[];
    total: number;
    start: number;
    hasMore: boolean;
    nextCursor: string | null;
  }>[] = [];

  if (args.searchMode === "title" && !args.location) {
    attempts.push({
      toolId: "treg.people.search",
      method: "POST",
      body: {
        title: args.query,
        limit,
        ...(args.cursor ? { cursor: args.cursor } : {}),
      },
      headers: {
        "X-Treg-Route-Prefer": "quickenrich,blitzapi",
        "X-Treg-Route-Max-Cost": "0.05",
      },
      parse: (raw) =>
        normalizeTregPeopleSearchPage(raw, { start: args.start, count: limit }),
      isEmpty: (parsed) => parsed.people.length === 0,
    });
  } else if (args.start === 0 && !args.cursor) {
    // Semantic people search (exa) honors city/region location text in `q` and
    // does not paginate with cursors, so only run it on the initial page.
    const semanticQuery = args.location
      ? `${args.query} in ${args.location}`
      : args.query;
    attempts.push({
      toolId: "treg.people.search",
      method: "POST",
      body: {
        q: semanticQuery,
        limit,
      },
      headers: {
        "X-Treg-Route-Max-Cost": "0.05",
      },
      parse: (raw) =>
        normalizeTregPeopleSearchPage(raw, { start: args.start, count: limit }),
      isEmpty: (parsed) => parsed.people.length === 0,
    });
  }

  attempts.push({
    toolId: "harvestapi.linkedin.profile.search",
    method: "GET",
    query: {
      ...(args.searchMode === "title"
        ? { title: args.query }
        : { search: args.query }),
      geoId: args.geoUrn,
      location: args.geoUrn ? undefined : args.location,
      page,
    },
    parse: (raw) =>
      normalizeTregPeopleSearchPage(raw, { start: args.start, count: limit }),
  });

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.searchPeople:${args.searchMode}:${args.query}`,
    attempts,
  });
  return result.data;
}

/** Search LinkedIn posts by keyword via harvestapi with anyapi and scrapecreators fallback. */
export async function searchTregLinkedInPostsPage(
  ctx: ActionCtx,
  args: {
    query: string;
    searchMode?: string;
    start: number;
    pageNumber?: number;
    paginationToken?: string;
    sortBy?: "relevance" | "date_posted";
    datePosted?: string;
    authorJobTitle?: string;
  }
): Promise<{
  posts: LinkedInPost[];
  total: number;
  start: number;
  count: number;
  hasMore: boolean;
  nextPaginationToken: string | null;
}> {
  const page = args.pageNumber ?? Math.max(1, Math.floor(args.start / 50) + 1);
  const isInitialPage = args.start === 0 && !args.paginationToken && page <= 1;
  const attempts: TregCallAttempt<{
    posts: LinkedInPost[];
    total: number;
    start: number;
    count: number;
    hasMore: boolean;
    nextPaginationToken: string | null;
  }>[] = [];

  // Call the routed id first so treg's internal waterfall handles vendor
  // outages (#229). Keep harvestapi first when authorJobTitle is requested or
  // on tokenless numeric continuations (routed search only accepts a cursor).
  if (
    !args.authorJobTitle &&
    (isInitialPage || Boolean(args.paginationToken))
  ) {
    const tregDatePosted = mapDatePostedToTreg(args.datePosted);
    attempts.push({
      toolId: "treg.linkedin.search.posts",
      method: "POST",
      body: {
        q: args.query,
        ...(tregDatePosted ? { date_posted: tregDatePosted } : {}),
        sort: args.sortBy === "date_posted" ? "date" : "relevance",
        ...(args.paginationToken ? { cursor: args.paginationToken } : {}),
      },
      parse: (raw) => normalizeTregSearchPostsPage(raw, { start: args.start }),
    });
  }

  attempts.push({
    toolId: "harvestapi.linkedin.post.search",
    method: "GET",
    query: {
      search: args.query,
      sortBy: mapSortByToHarvest(args.sortBy),
      postedLimit: mapDatePostedToHarvestLimit(args.datePosted),
      authorKeywords: args.authorJobTitle,
      page,
      paginationToken: args.paginationToken,
    },
    parse: (raw) => normalizeTregSearchPostsPage(raw, { start: args.start }),
  });

  // Page-1-only fallbacks: never serve page 1 results for a continuation request.
  if (isInitialPage) {
    attempts.push(
      {
        toolId: "anyapi.linkedin.search.posts",
        method: "POST",
        body: {
          query: args.query,
          ...(mapDatePostedToAnyApi(args.datePosted)
            ? { datePosted: mapDatePostedToAnyApi(args.datePosted) }
            : {}),
        },
        parse: (raw) =>
          normalizeTregSearchPostsPage(raw, { start: args.start }),
      },
      {
        toolId: "scrapecreators.x.v1-linkedin-search-posts",
        method: "GET",
        query: {
          query: args.query,
          date_posted: mapDatePostedToScrapeCreators(args.datePosted),
        },
        parse: (raw) =>
          normalizeTregSearchPostsPage(raw, { start: args.start }),
      }
    );
  }

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.searchPosts:${args.searchMode ?? "plain_relevance"}:${args.query}`,
    attempts,
  });
  return result.data;
}

/**
 * Search a specific LinkedIn member's posts (optionally filtered by keyword).
 *
 * Uses harvestapi post search when a public handle is available, and falls back
 * to harvestapi (when a raw URN is known) / fetchinio profile posts + local keyword filtering.
 */
export async function searchTregLinkedInUserPosts(
  ctx: ActionCtx,
  args: {
    profileUrn: string;
    username?: string;
    keyword?: string;
    datePosted?: string;
    maxPosts: number;
    purpose?: LinkdApiPurpose;
  }
): Promise<LinkedInPost[]> {
  const handle =
    args.username?.trim() ||
    (!isRawProfileUrnId(args.profileUrn) ? args.profileUrn : undefined);
  const fetchCount = Math.min(Math.max(args.maxPosts * 2, 20), 50);

  const attempts: TregCallAttempt<LinkedInPost[]>[] = [];

  if (handle && args.keyword) {
    attempts.push({
      toolId: "harvestapi.linkedin.post.search",
      method: "GET",
      query: {
        profile: handle,
        search: args.keyword,
        sortBy: "date",
        postedLimit: mapDatePostedToHarvestLimit(args.datePosted),
        page: 1,
      },
      parse: (raw) =>
        normalizeTregSearchPostsPage(raw, { start: 0 }).posts.slice(
          0,
          args.maxPosts
        ),
      isEmpty: (posts) => posts.length === 0,
    });
  }

  const profileIdentifier = handle ?? args.profileUrn;
  const parseAndFilterFeedPosts = (raw: unknown): LinkedInPost[] => {
    const page = normalizeTregProfilePostsPage(raw, { maxPosts: fetchCount });
    const searchPosts = page.posts.map((post) =>
      toLinkedInSearchPostFromProfilePost(post, args.profileUrn)
    );
    const dateFiltered = filterLinkedInPostsByDatePosted(
      searchPosts,
      args.datePosted
    );
    return filterLinkedInPostsByKeyword(dateFiltered, args.keyword).slice(
      0,
      args.maxPosts
    );
  };

  if (!isRawProfileUrnId(profileIdentifier)) {
    attempts.push({
      toolId: "treg.linkedin.user.posts",
      method: "POST",
      body: {
        linkedin_url: toLinkedInProfileUrl(profileIdentifier),
      },
      headers: { "X-Treg-Route-Prefer": "harvestapi,fetchinio" },
      parse: parseAndFilterFeedPosts,
      isEmpty: (posts) => posts.length === 0,
    });
  }

  if (isRawProfileUrnId(profileIdentifier)) {
    attempts.push({
      toolId: "harvestapi.linkedin.user.posts",
      method: "GET",
      query: {
        profileId: profileIdentifier.replace(/^urn:li:fsd_profile:/i, ""),
        page: 1,
      },
      parse: parseAndFilterFeedPosts,
      isEmpty: (posts) => posts.length === 0,
    });
  }

  attempts.push({
    toolId: "fetchinio.linkedin.user.posts",
    method: "GET",
    query: {
      profileUrlOrUrn: profileIdentifier,
      count: fetchCount,
    },
    parse: parseAndFilterFeedPosts,
  });

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.searchUserPosts:${args.profileUrn}:${args.keyword ?? "all"}`,
    purpose: args.purpose,
    attempts,
  });
  return result.data;
}

/**
 * Look up a person's email and phone by LinkedIn URL, without fetching the full
 * profile. Costs at most $0.02: $0.01 per lookup, and nothing when not found.
 */
export async function fetchTregLinkedInContactInfo(
  ctx: ActionCtx,
  args: {
    username?: string;
    urn?: string;
    profileUrl?: string;
  }
): Promise<LinkedInContactInfo> {
  const identifier =
    args.profileUrl?.trim() || args.username?.trim() || args.urn?.trim() || "";
  if (!identifier) {
    throw new Error(
      "A LinkedIn profile URL, username, or URN is required to fetch contact info."
    );
  }

  const resolvedUrl = toLinkedInProfileUrl(identifier);
  const lookUp = async (toolId: string) => {
    const { data } = await requestTregWithFallback(ctx, {
      consumer: `linkedin.getProfileContactInfo:${args.username?.trim() || identifier}`,
      attempts: [
        {
          toolId,
          method: "POST",
          body: { linkedin_url: resolvedUrl },
          headers: { "X-Treg-Route-Max-Cost": "0.01" },
          // Treg asks several vendors in turn, so 1 in 20 email lookups takes
          // about 50 seconds.
          timeoutMs: 60_000,
          parse: normalizeTregContactEnrichment,
        },
      ],
    });
    return data;
  };

  const [email, phone] = await Promise.allSettled([
    lookUp("treg.people.email.find:flash"),
    lookUp("treg.people.phone.find:flash"),
  ]);
  const contactInfo: LinkedInContactInfo = {
    emailAddress:
      email.status === "fulfilled" ? email.value.emailAddress : null,
    phoneNumber: phone.status === "fulfilled" ? phone.value.phoneNumber : null,
    websites: [],
    incomplete: email.status === "rejected" || phone.status === "rejected",
  };

  // "Nothing found" is only true when both lookups answered.
  if (!contactInfo.emailAddress && !contactInfo.phoneNumber) {
    if (email.status === "rejected") throw email.reason;
    if (phone.status === "rejected") throw phone.reason;
  }
  return contactInfo;
}

/**
 * Fetch full LinkedIn user profile (plus overview fields and websites in 1 call)
 * via fetchinio with harvestapi and routed treg fallbacks.
 */
export async function fetchTregLinkedInProfile(
  ctx: ActionCtx,
  args: {
    username?: string;
    urn?: string;
    includeContactInfo?: boolean;
  }
): Promise<{
  profile: LinkedInProfile;
  supplemental: TregProfileSupplemental;
  contactInfo?: LinkedInContactInfo;
}> {
  const identifier = args.username?.trim() || args.urn?.trim() || "";
  const profileUrl = toLinkedInProfileUrl(identifier);
  const isEmpty = ({ profile }: { profile: LinkedInProfile }) =>
    !profile.firstName && !profile.username;

  const attempts: TregCallAttempt<{
    profile: LinkedInProfile;
    supplemental: TregProfileSupplemental;
  }>[] = [];

  if (!isRawProfileUrnId(identifier)) {
    attempts.push({
      toolId: "treg.linkedin.user.profile",
      method: "POST",
      body: { linkedin_url: profileUrl },
      headers: {
        "X-Treg-Route-Prefer": "fetchinio,harvestapi",
        "X-Treg-Route-Max-Cost": "0.02",
      },
      parse: normalizeTregUserProfile,
      isEmpty,
    });
  }

  attempts.push(
    {
      toolId: "fetchinio.linkedin.user.profile",
      method: "GET",
      query: { profileUrlOrUrn: identifier },
      parse: normalizeTregUserProfile,
      isEmpty,
    },
    {
      toolId: "harvestapi.linkedin.user.profile",
      method: "GET",
      query: args.username
        ? { publicIdentifier: args.username }
        : { profileId: identifier.replace(/^urn:li:fsd_profile:/i, "") },
      parse: normalizeTregUserProfile,
      isEmpty,
    }
  );

  const { data } = await requestTregWithFallback(ctx, {
    consumer: `linkedin.getProfile:${identifier || "unknown"}`,
    attempts,
  });

  let contactInfo = data.supplemental.contactInfo;

  if (args.includeContactInfo && !contactInfo?.emailAddress) {
    try {
      const enriched = await fetchTregLinkedInContactInfo(ctx, {
        username: data.profile.username || args.username,
        urn: args.urn,
        profileUrl: data.profile.username
          ? toLinkedInProfileUrl(data.profile.username)
          : profileUrl,
      });
      contactInfo = {
        emailAddress:
          enriched.emailAddress ?? contactInfo?.emailAddress ?? null,
        phoneNumber: enriched.phoneNumber ?? contactInfo?.phoneNumber ?? null,
        websites:
          (contactInfo?.websites?.length ?? 0) > 0
            ? contactInfo!.websites
            : enriched.websites,
      };
    } catch {
      // Optional contact enrichment should never fail the profile read.
    }
  }

  return {
    profile: data.profile,
    supplemental: data.supplemental,
    contactInfo,
  };
}

/** Fetch a LinkedIn member's recent posts via treg routed and harvestapi with fetchinio fallback. */
export async function fetchTregLinkedInProfilePosts(
  ctx: ActionCtx,
  args: {
    profileUrn: string;
    cursor?: string;
    maxPosts?: number;
  }
): Promise<{
  posts: LinkedInProfilePost[];
  nextCursor: string | null;
}> {
  const count = Math.min(Math.max(args.maxPosts ?? 20, 1), 50);
  const identifier = args.profileUrn.trim();
  // A first page that parses to zero posts is a thin vendor response, not proof
  // that the member never posted. Fail it over so the panel cannot render "no
  // posts" while another provider has them. Later pages are left alone: an
  // empty cursor page legitimately means the feed ended.
  const failOverOnEmpty = args.cursor
    ? undefined
    : (page: { posts: LinkedInProfilePost[] }) => page.posts.length === 0;
  // `linkedin_url` only accepts a public handle/URL; a raw ACoAA…/urn id is only
  // usable on the providers that take a profile id, so skip the wasted call.
  const profileUrl = isRawProfileUrnId(identifier)
    ? null
    : toLinkedInProfileUrl(identifier);

  const attempts: TregCallAttempt<{
    posts: LinkedInProfilePost[];
    nextCursor: string | null;
  }>[] = [];

  if (profileUrl) {
    attempts.push({
      toolId: "treg.linkedin.user.posts",
      method: "POST",
      body: {
        linkedin_url: profileUrl,
        limit: count,
        ...(args.cursor ? { cursor: args.cursor } : {}),
      },
      headers: { "X-Treg-Route-Prefer": "harvestapi,fetchinio" },
      parse: (raw) =>
        normalizeTregProfilePostsPage(raw, {
          maxPosts: args.maxPosts,
          previousCursor: args.cursor,
        }),
      isEmpty: failOverOnEmpty,
    });
  }

  attempts.push(
    {
      toolId: "harvestapi.linkedin.user.posts",
      method: "GET",
      query: {
        profileId: args.profileUrn.replace(/^urn:li:fsd_profile:/i, ""),
        page: 1,
        paginationToken: args.cursor,
      },
      parse: (raw) =>
        normalizeTregProfilePostsPage(raw, {
          maxPosts: args.maxPosts,
          previousCursor: args.cursor,
        }),
      isEmpty: failOverOnEmpty,
    },
    {
      toolId: "fetchinio.linkedin.user.posts",
      method: "GET",
      query: {
        profileUrlOrUrn: args.profileUrn,
        count,
        paginationToken: args.cursor,
      },
      parse: (raw) =>
        normalizeTregProfilePostsPage(raw, {
          maxPosts: args.maxPosts,
          previousCursor: args.cursor,
        }),
      isEmpty: failOverOnEmpty,
    }
  );

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.getProfilePosts:${args.profileUrn}:${args.cursor ?? "first"}`,
    attempts,
  });
  return result.data;
}

/** Fetch LinkedIn post comments via fetchinio with treg and harvestapi fallbacks. */
export async function fetchTregLinkedInPostComments(
  ctx: ActionCtx,
  args: {
    urn: string;
    start?: number;
    count?: number;
    cursor?: string;
  }
): Promise<{
  comments: Array<Record<string, unknown>>;
  cursor: string | null;
}> {
  const postUrn = toLinkedInPostUrn(args.urn);
  const count = Math.min(Math.max(args.count ?? 20, 1), 100);
  const parsedFetchinCursor = parseFetchinCommentsCursor(args.cursor);
  const fetchinStart = parsedFetchinCursor.start ?? args.start ?? 0;
  const isInitialPage = !args.cursor && (!args.start || args.start === 0);
  const tregCommentsAttempt: TregCallAttempt<{
    comments: Array<Record<string, unknown>>;
    cursor: string | null;
  }> = {
    toolId: "treg.linkedin.post.comments",
    method: "POST",
    body: {
      post_urn: postUrn,
      limit: count,
      ...(parsedFetchinCursor.paginationToken
        ? { cursor: parsedFetchinCursor.paginationToken }
        : {}),
    },
    parse: (raw) =>
      normalizeTregPostCommentsPage(raw, {
        previousCursor: args.cursor,
      }),
  };
  const fetchinCommentsAttempt: TregCallAttempt<{
    comments: Array<Record<string, unknown>>;
    cursor: string | null;
  }> = {
    toolId: "fetchinio.linkedin.post.comments",
    method: "GET",
    query: {
      postUrlOrUrn: postUrn,
      count,
      start: fetchinStart,
      paginationToken: parsedFetchinCursor.paginationToken,
    },
    parse: (raw) =>
      normalizeTregPostCommentsPage(raw, {
        currentStart: fetchinStart,
        encodeFetchinStart: true,
        previousCursor: args.cursor,
      }),
  };
  const attempts: TregCallAttempt<{
    comments: Array<Record<string, unknown>>;
    cursor: string | null;
  }>[] = parsedFetchinCursor.start
    ? [fetchinCommentsAttempt, tregCommentsAttempt]
    : [tregCommentsAttempt, fetchinCommentsAttempt];

  // Harvest comments fallback only serves page 1 reliably; skip for continuations.
  if (isInitialPage) {
    attempts.push({
      toolId: "harvestapi.linkedin.post.comments",
      method: "GET",
      query: {
        post: postUrn,
        page: 1,
      },
      parse: (raw) =>
        normalizeTregPostCommentsPage(raw, {
          previousCursor: args.cursor,
        }),
    });
  }

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.getPostComments:${args.urn}`,
    attempts,
  });
  return result.data;
}

/** Fetch LinkedIn company info via fetchinio with treg and harvestapi fallbacks. */
export async function fetchTregLinkedInCompany(
  ctx: ActionCtx,
  args: {
    id?: string;
    name?: string;
  }
): Promise<LinkedInCompany> {
  const identifier = args.name?.trim() || args.id?.trim() || "";
  const companyUrl = args.name?.trim()
    ? `https://www.linkedin.com/company/${args.name.trim()}/`
    : `https://www.linkedin.com/company/${identifier}/`;

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.getCompany:${identifier || "unknown"}`,
    attempts: [
      {
        toolId: "treg.linkedin.company.profile",
        method: "POST",
        body: { linkedin_url: companyUrl },
        parse: normalizeTregCompany,
      },
      {
        toolId: "fetchinio.linkedin.company.profile",
        method: "GET",
        query: { companyUrlOrUrn: identifier },
        parse: normalizeTregCompany,
      },
      {
        toolId: "harvestapi.linkedin.company.profile",
        method: "GET",
        query: args.name?.trim()
          ? { universalName: args.name.trim() }
          : { companyId: args.id?.trim() },
        parse: normalizeTregCompany,
      },
    ],
  });
  return result.data;
}

/** Fetch LinkedIn company posts via harvestapi with tikhub fallback. */
export async function fetchTregLinkedInCompanyPosts(
  ctx: ActionCtx,
  args: {
    companyId: string;
    companyUniversalName?: string;
    cursor?: string;
  }
): Promise<{
  posts: LinkedInProfilePost[];
  nextCursor: string | null;
}> {
  const trimmedCursor = args.cursor?.trim();
  const numericPage =
    trimmedCursor && /^\d+$/.test(trimmedCursor)
      ? Math.max(1, Number.parseInt(trimmedCursor, 10))
      : 1;
  const paginationToken =
    trimmedCursor && !/^\d+$/.test(trimmedCursor) ? trimmedCursor : undefined;
  const companySlug = args.companyUniversalName?.trim() || args.companyId;

  const isInitialPage = !paginationToken && numericPage === 1;
  const attempts: TregCallAttempt<{
    posts: LinkedInProfilePost[];
    nextCursor: string | null;
  }>[] = [];

  if (isInitialPage) {
    attempts.push({
      toolId: "treg.linkedin.company.posts",
      method: "POST",
      body: {
        linkedin_url: `https://www.linkedin.com/company/${companySlug}/`,
        linkedin_id: args.companyId,
        limit: 20,
      },
      parse: (raw) =>
        normalizeTregProfilePostsPage(raw, { previousCursor: args.cursor }),
    });
  }

  attempts.push({
    toolId: "harvestapi.linkedin.company.posts",
    method: "GET",
    query: {
      companyId: args.companyId,
      companyUniversalName: args.companyUniversalName,
      page: paginationToken ? undefined : numericPage,
      paginationToken,
    },
    parse: (raw) =>
      normalizeTregProfilePostsPage(raw, { previousCursor: args.cursor }),
  });

  // TikHub company posts has no cursor/page param; only use as a page-1 fallback.
  if (isInitialPage) {
    attempts.push({
      toolId: "tikhub.x.linkedin-web-v2-get-company-posts",
      method: "GET",
      query: {
        url: `https://www.linkedin.com/company/${companySlug}/`,
      },
      parse: (raw) =>
        normalizeTregProfilePostsPage(raw, { previousCursor: args.cursor }),
    });
  }

  const result = await requestTregWithFallback(ctx, {
    consumer: `linkedin.getCompanyPosts:${args.companyId}:${args.cursor ?? "first"}`,
    attempts,
  });
  return result.data;
}
