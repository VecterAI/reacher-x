import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  query,
} from "./lib/functionBuilders";
import { components, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  fetchPublicTestimonialTweetsByIds,
  normalizeOrderedConfigIds,
} from "./lib/publicSocialCore";
import { fetchSocialApi } from "./lib/socialApiFetch";
import { getStringProperty, isRecord } from "./lib/typeGuards";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const SOCIALAPI_BASE_URL = "https://api.socialapi.me";
const BLOG_AUTHOR_USERNAME_PATTERN = /^[a-zA-Z0-9_]{1,15}$/;
const BLOG_AUTHOR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const BLOG_AUTHOR_REFRESH_LEASE_MS = 5 * 60 * 1000;
const BLOG_AUTHOR_FAILURE_COOLDOWN_MS = 60 * 60 * 1000;

const blogAuthorRefreshRateLimiter = new RateLimiter(components.rateLimiter, {
  blogAuthorProfileRefresh: {
    kind: "token bucket",
    rate: 20,
    period: HOUR,
    capacity: 20,
  },
});

type CachedBlogAuthorProfilePayload = {
  name: string;
  screen_name: string;
  profile_image_url_https?: string;
  verified: boolean;
};

const cachedBlogAuthorProfileValidator = v.object({
  name: v.string(),
  screen_name: v.string(),
  profile_image_url_https: v.optional(v.string()),
  verified: v.boolean(),
});

function normalizeBlogAuthorUsername(raw: string): string | null {
  const trimmed = raw.trim();
  if (!BLOG_AUTHOR_USERNAME_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed.toLowerCase();
}

function toCachedBlogAuthorProfile(
  row: Doc<"blogAuthorProfiles"> | null
): CachedBlogAuthorProfilePayload | null {
  if (!row?.name || !row.screenName) {
    return null;
  }
  return {
    name: row.name,
    screen_name: row.screenName,
    ...(row.profileImageUrlHttps
      ? { profile_image_url_https: row.profileImageUrlHttps }
      : {}),
    verified: row.verified === true,
  };
}

function computeBlogAuthorRefreshState(
  row: Doc<"blogAuthorProfiles"> | null,
  now: number
) {
  const isFresh =
    row?.fetchedAt !== undefined &&
    row.name !== undefined &&
    row.screenName !== undefined &&
    now - row.fetchedAt < BLOG_AUTHOR_CACHE_TTL_MS;
  const isInFlight =
    row?.refreshLeaseUntil !== undefined && row.refreshLeaseUntil > now;
  const isCoolingDown =
    row?.lastFailedAt !== undefined &&
    now - row.lastFailedAt < BLOG_AUTHOR_FAILURE_COOLDOWN_MS;
  return {
    isFresh,
    isInFlight,
    isCoolingDown,
    shouldRefresh: !isFresh && !isInFlight && !isCoolingDown,
  };
}

function parseBlogAuthorProfileFromSocialApi(
  rawProfile: unknown
): CachedBlogAuthorProfilePayload | null {
  const name = getStringProperty(rawProfile, "name")?.trim();
  const screenName = getStringProperty(rawProfile, "screen_name")?.trim();
  if (!name || !screenName || !BLOG_AUTHOR_USERNAME_PATTERN.test(screenName)) {
    return null;
  }
  const rawImage = getStringProperty(rawProfile, "profile_image_url_https");
  let profileImageUrlHttps: string | undefined;
  try {
    const url = new URL(rawImage ?? "");
    if (
      url.protocol === "https:" &&
      url.hostname === "pbs.twimg.com" &&
      !url.username &&
      !url.password &&
      !url.port
    ) {
      profileImageUrlHttps = url.href;
    }
  } catch {
    // Omit avatar URL when the provider leaves it empty or malformed.
  }
  return {
    name,
    screen_name: screenName,
    ...(profileImageUrlHttps
      ? { profile_image_url_https: profileImageUrlHttps }
      : {}),
    verified: isRecord(rawProfile) && rawProfile.verified === true,
  };
}

function asPositiveLimit(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return value > 0 ? Math.floor(value) : undefined;
}

async function getPublicTestimonialRows(
  ctx: any,
  options?: { includeInactive?: boolean }
) {
  if (options?.includeInactive) {
    return await ctx.db
      .query("publicTestimonials")
      .withIndex("by_position")
      .collect();
  }

  return await ctx.db
    .query("publicTestimonials")
    .withIndex("by_isActive_position", (q: any) => q.eq("isActive", true))
    .collect();
}

export const getPublicTestimonialsConfigInternal = internalQuery({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const rows = await getPublicTestimonialRows(ctx);
    return normalizeOrderedConfigIds(rows, "tweetId", {
      limit: asPositiveLimit(args.limit),
    });
  },
});

export const getPublicTestimonials = action({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const tweetIds = (await ctx.runQuery(
      internal.publicSocial.getPublicTestimonialsConfigInternal,
      {
        limit: args.limit,
      }
    )) as string[];

    const tweets = await fetchPublicTestimonialTweetsByIds(tweetIds);

    return { tweets };
  },
});

export const replacePublicSocialConfigInternal = internalMutation({
  args: {
    testimonialTweetIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const normalizedTestimonialIds = normalizeOrderedConfigIds(
      args.testimonialTweetIds.map((tweetId, position) => ({
        isActive: true,
        position,
        tweetId,
      })),
      "tweetId"
    );

    const existingTestimonialRows = await ctx.db
      .query("publicTestimonials")
      .collect();
    await Promise.all(
      existingTestimonialRows.map((row) => ctx.db.delete(row._id))
    );

    for (const [position, tweetId] of normalizedTestimonialIds.entries()) {
      await ctx.db.insert("publicTestimonials", {
        isActive: true,
        position,
        tweetId,
      });
    }

    return {
      testimonials: normalizedTestimonialIds.length,
    };
  },
});

/** Reads a cached public blog author profile and reports whether it needs a refresh. */
export const getBlogAuthorProfile = query({
  args: {
    username: v.string(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    profile: CachedBlogAuthorProfilePayload | null;
    shouldRefresh: boolean;
  }> => {
    const usernameKey = normalizeBlogAuthorUsername(args.username);
    if (!usernameKey) {
      return { profile: null, shouldRefresh: false };
    }
    const row = await ctx.db
      .query("blogAuthorProfiles")
      .withIndex("by_username", (q) => q.eq("username", usernameKey))
      .unique();
    const { shouldRefresh } = computeBlogAuthorRefreshState(
      row,
      getCurrentUTCTimestamp()
    );
    return {
      profile: toCachedBlogAuthorProfile(row),
      shouldRefresh,
    };
  },
});

/** Atomically claims a single-flight refresh lease for a stale or missing blog author. */
export const claimBlogAuthorRefreshInternal = internalMutation({
  args: {
    username: v.string(),
    now: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    shouldFetch: boolean;
    profile: CachedBlogAuthorProfilePayload | null;
  }> => {
    const usernameKey = normalizeBlogAuthorUsername(args.username);
    if (!usernameKey) {
      return { shouldFetch: false, profile: null };
    }
    const row = await ctx.db
      .query("blogAuthorProfiles")
      .withIndex("by_username", (q) => q.eq("username", usernameKey))
      .unique();
    const existingProfile = toCachedBlogAuthorProfile(row);
    if (!computeBlogAuthorRefreshState(row, args.now).shouldRefresh) {
      return { shouldFetch: false, profile: existingProfile };
    }
    const rateLimit = await blogAuthorRefreshRateLimiter.limit(
      ctx,
      "blogAuthorProfileRefresh",
      { key: "global" }
    );
    if (!rateLimit.ok) {
      return { shouldFetch: false, profile: existingProfile };
    }
    const refreshLeaseUntil = args.now + BLOG_AUTHOR_REFRESH_LEASE_MS;
    if (row) {
      await ctx.db.patch(row._id, { refreshLeaseUntil });
    } else {
      await ctx.db.insert("blogAuthorProfiles", {
        username: usernameKey,
        refreshLeaseUntil,
      });
    }
    return { shouldFetch: true, profile: existingProfile };
  },
});

/** Stores a refreshed author profile or records a failure cooldown while keeping stale data. */
export const completeBlogAuthorRefreshInternal = internalMutation({
  args: {
    username: v.string(),
    now: v.number(),
    profile: v.optional(cachedBlogAuthorProfileValidator),
  },
  handler: async (ctx, args): Promise<void> => {
    const usernameKey = normalizeBlogAuthorUsername(args.username);
    if (!usernameKey) {
      return;
    }
    const row = await ctx.db
      .query("blogAuthorProfiles")
      .withIndex("by_username", (q) => q.eq("username", usernameKey))
      .unique();
    if (args.profile) {
      const patch = {
        screenName: args.profile.screen_name,
        name: args.profile.name,
        profileImageUrlHttps: args.profile.profile_image_url_https,
        verified: args.profile.verified,
        fetchedAt: args.now,
        refreshLeaseUntil: undefined,
        lastFailedAt: undefined,
      };
      if (row) {
        await ctx.db.patch(row._id, patch);
      } else {
        await ctx.db.insert("blogAuthorProfiles", {
          username: usernameKey,
          ...patch,
        });
      }
      return;
    }
    if (row) {
      await ctx.db.patch(row._id, {
        refreshLeaseUntil: undefined,
        lastFailedAt: args.now,
      });
    } else {
      await ctx.db.insert("blogAuthorProfiles", {
        username: usernameKey,
        lastFailedAt: args.now,
      });
    }
  },
});

/** Refreshes a missing or expired blog author profile via SocialAPI under a single-flight lease. */
export const refreshBlogAuthorProfile = action({
  args: {
    username: v.string(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{ profile: CachedBlogAuthorProfilePayload | null }> => {
    const trimmed = args.username.trim();
    if (!BLOG_AUTHOR_USERNAME_PATTERN.test(trimmed)) {
      return { profile: null };
    }
    const claim = await ctx.runMutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: trimmed,
        now: getCurrentUTCTimestamp(),
      }
    );
    if (!claim.shouldFetch) {
      return { profile: claim.profile };
    }

    const recordFailure = async () => {
      try {
        await ctx.runMutation(
          internal.publicSocial.completeBlogAuthorRefreshInternal,
          {
            username: trimmed,
            now: getCurrentUTCTimestamp(),
          }
        );
      } catch {
        // Best-effort lease release and failure cooldown update.
      }
    };

    try {
      const apiKey = process.env.SOCIALAPI_API_KEY;
      if (!apiKey) {
        await recordFailure();
        return { profile: claim.profile };
      }
      const response = await fetchSocialApi(
        ctx,
        "publicSocial.refreshBlogAuthorProfile",
        `${SOCIALAPI_BASE_URL}/twitter/user/${encodeURIComponent(trimmed)}`,
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: "application/json",
          },
        }
      );
      if (!response.ok) {
        await recordFailure();
        return { profile: claim.profile };
      }
      const freshProfile = parseBlogAuthorProfileFromSocialApi(
        await response.json()
      );
      if (!freshProfile) {
        await recordFailure();
        return { profile: claim.profile };
      }
      await ctx.runMutation(
        internal.publicSocial.completeBlogAuthorRefreshInternal,
        {
          username: trimmed,
          now: getCurrentUTCTimestamp(),
          profile: freshProfile,
        }
      );
      return { profile: freshProfile };
    } catch {
      await recordFailure();
      return { profile: claim.profile };
    }
  },
});
