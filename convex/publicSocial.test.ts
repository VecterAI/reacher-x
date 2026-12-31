/// <reference types="vite/client" />

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function createBlogAuthorTest() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  return t;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("testimonials after public thread removal", () => {
  test("replacement trims and deduplicates IDs, preserves ordering, and supports clearing", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("publicTestimonials", {
        tweetId: "old",
        position: 0,
        isActive: true,
      });
    });
    expect(
      await t.mutation(
        internal.publicSocial.replacePublicSocialConfigInternal,
        {
          testimonialTweetIds: [" 200 ", "", "100", "200", "   "],
        }
      )
    ).toEqual({ testimonials: 2 });
    expect(
      await t.query(
        internal.publicSocial.getPublicTestimonialsConfigInternal,
        {}
      )
    ).toEqual(["200", "100"]);
    expect(
      await t.query(internal.publicSocial.getPublicTestimonialsConfigInternal, {
        limit: 1,
      })
    ).toEqual(["200"]);
    await t.mutation(internal.publicSocial.replacePublicSocialConfigInternal, {
      testimonialTweetIds: [],
    });
    expect(
      await t.query(
        internal.publicSocial.getPublicTestimonialsConfigInternal,
        {}
      )
    ).toEqual([]);
  });

  test("inactive testimonials are excluded and invalid limits preserve existing behavior", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (const row of [
        { tweetId: "hidden", position: 0, isActive: false },
        { tweetId: "later", position: 3, isActive: true },
        { tweetId: "first", position: 1, isActive: true },
      ])
        await ctx.db.insert("publicTestimonials", row);
    });
    for (const limit of [undefined, 0, -1]) {
      expect(
        await t.query(
          internal.publicSocial.getPublicTestimonialsConfigInternal,
          { limit }
        )
      ).toEqual(["first", "later"]);
    }
    expect(
      await t.query(internal.publicSocial.getPublicTestimonialsConfigInternal, {
        limit: 1.9,
      })
    ).toEqual(["first"]);
  });

  test("anonymous testimonial reads hydrate X text, author, quote and media in configured order", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.publicSocial.replacePublicSocialConfigInternal, {
      testimonialTweetIds: ["200", "100", "missing"],
    });
    vi.stubEnv("X_API_BEARER_TOKEN", "test-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "100", text: "Second", author_id: "author" },
            {
              id: "200",
              text: "First",
              author_id: "author",
              attachments: { media_keys: ["photo"] },
              referenced_tweets: [{ type: "quoted", id: "quote" }],
            },
          ],
          includes: {
            users: [{ id: "author", name: "Test author", username: "tester" }],
            tweets: [{ id: "quote", text: "Quoted post", author_id: "author" }],
            media: [
              {
                media_key: "photo",
                type: "photo",
                url: "https://pbs.twimg.com/media/test.jpg",
                width: 800,
                height: 600,
              },
            ],
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await t.action(api.publicSocial.getPublicTestimonials, {});
    expect(result.tweets.map((tweet) => tweet.id_str)).toEqual(["200", "100"]);
    expect(result.tweets[0]).toMatchObject({
      full_text: "First",
      user: { screen_name: "tester" },
      quoted_status: { full_text: "Quoted post" },
      entities: {
        media: [
          {
            type: "photo",
            media_url_https: "https://pbs.twimg.com/media/test.jpg",
          },
        ],
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/2/tweets?");
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("/users/");
  });

  test("empty config makes no provider request; missing credentials and provider failures return empty testimonials", async () => {
    const t = convexTest(schema, modules);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("X_API_BEARER_TOKEN", "");
    expect(await t.action(api.publicSocial.getPublicTestimonials, {})).toEqual({
      tweets: [],
    });
    await t.mutation(internal.publicSocial.replacePublicSocialConfigInternal, {
      testimonialTweetIds: ["100"],
    });
    expect(await t.action(api.publicSocial.getPublicTestimonials, {})).toEqual({
      tweets: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv("X_API_BEARER_TOKEN", "test-token");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "rate limited" }), { status: 429 })
    );
    expect(await t.action(api.publicSocial.getPublicTestimonials, {})).toEqual({
      tweets: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("agent thread cleanup still works without a publicThreads schema", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.publicSocial.replacePublicSocialConfigInternal, {
      testimonialTweetIds: ["keep"],
    });
    expect(
      await t.mutation(
        internal.lib.deleteWorkspaceCore.deleteThreadLocalRowsInternal,
        { threadId: "absent-agent-thread" }
      )
    ).toEqual({ deleted: 0 });
    expect(
      await t.query(
        internal.publicSocial.getPublicTestimonialsConfigInternal,
        {}
      )
    ).toEqual(["keep"]);
  });
});

describe("blog author profile cache", () => {
  test("cold miss fetches SocialAPI once and subsequent reads are case-insensitive query hits", async () => {
    const t = createBlogAuthorTest();
    vi.stubEnv("SOCIALAPI_API_KEY", "test-socialapi-key");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          name: "Salman",
          screen_name: "ReacherXfounder",
          profile_image_url_https:
            "https://pbs.twimg.com/profile_images/1/a.jpg",
          verified: true,
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const initial = await t.query(api.publicSocial.getBlogAuthorProfile, {
      username: "ReacherXfounder",
    });
    expect(initial).toEqual({
      profile: null,
      isFresh: false,
      shouldRefresh: true,
    });

    const refreshed = await t.action(
      api.publicSocial.refreshBlogAuthorProfile,
      { username: "ReacherXfounder" }
    );
    expect(refreshed).toEqual({
      profile: {
        name: "Salman",
        screen_name: "ReacherXfounder",
        profile_image_url_https: "https://pbs.twimg.com/profile_images/1/a.jpg",
        verified: true,
      },
      isFresh: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cached = await t.query(api.publicSocial.getBlogAuthorProfile, {
      username: "reacherxfounder",
    });
    expect(cached).toEqual({
      profile: refreshed.profile,
      isFresh: true,
      shouldRefresh: false,
    });

    const repeat = await t.action(api.publicSocial.refreshBlogAuthorProfile, {
      username: "REACHERXFOUNDER",
    });
    expect(repeat).toEqual({
      profile: refreshed.profile,
      isFresh: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("active refresh lease blocks concurrent SocialAPI refreshes", async () => {
    const t = createBlogAuthorTest();
    vi.stubEnv("SOCIALAPI_API_KEY", "test-socialapi-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("blogAuthorProfiles", {
        username: "reacherxfounder",
        refreshLeaseUntil: now + 60_000,
        refreshLeaseToken: "lease-active",
      });
    });

    expect(
      await t.query(api.publicSocial.getBlogAuthorProfile, {
        username: "ReacherXfounder",
      })
    ).toEqual({ profile: null, isFresh: false, shouldRefresh: false });

    expect(
      await t.action(api.publicSocial.refreshBlogAuthorProfile, {
        username: "ReacherXfounder",
      })
    ).toEqual({ profile: null, isFresh: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("late completions with a stale lease token leave newer profile and lease unchanged", async () => {
    const t = createBlogAuthorTest();
    const now = Date.now();
    const claimA = await t.mutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: "ReacherXfounder",
        now,
        leaseToken: "lease-a",
      }
    );
    expect(claimA.shouldFetch).toBe(true);

    // Simulate lease A expiring and lease B claiming the row.
    const later = now + 6 * 60 * 1000;
    const claimB = await t.mutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: "ReacherXfounder",
        now: later,
        leaseToken: "lease-b",
      }
    );
    expect(claimB.shouldFetch).toBe(true);

    // Late success from A must not overwrite state or clear B's lease.
    await t.mutation(internal.publicSocial.completeBlogAuthorRefreshInternal, {
      username: "ReacherXfounder",
      now: later + 1,
      leaseToken: "lease-a",
      profile: {
        name: "Stale A",
        screen_name: "ReacherXfounder",
        profile_image_url_https: "https://pbs.twimg.com/stale-a.jpg",
        verified: false,
      },
    });
    // Late failure from A must not record failure cooldown or clear B's lease.
    await t.mutation(internal.publicSocial.completeBlogAuthorRefreshInternal, {
      username: "ReacherXfounder",
      now: later + 2,
      leaseToken: "lease-a",
    });

    const rowDuringB = await t.run(async (ctx) => {
      return await ctx.db
        .query("blogAuthorProfiles")
        .withIndex("by_username", (q) => q.eq("username", "reacherxfounder"))
        .unique();
    });
    expect(rowDuringB?.refreshLeaseToken).toBe("lease-b");
    expect(rowDuringB?.name).toBeUndefined();
    expect(rowDuringB?.lastFailedAt).toBeUndefined();

    // B completes normally.
    const newerProfile = {
      name: "Fresh B",
      screen_name: "ReacherXfounder",
      profile_image_url_https: "https://pbs.twimg.com/fresh-b.jpg",
      verified: true,
    };
    await t.mutation(internal.publicSocial.completeBlogAuthorRefreshInternal, {
      username: "ReacherXfounder",
      now: later + 3,
      leaseToken: "lease-b",
      profile: newerProfile,
    });

    // Another late write from A after B finished must not overwrite B's profile.
    await t.mutation(internal.publicSocial.completeBlogAuthorRefreshInternal, {
      username: "ReacherXfounder",
      now: later + 4,
      leaseToken: "lease-a",
      profile: {
        name: "Old A",
        screen_name: "ReacherXfounder",
        verified: false,
      },
    });

    const cached = await t.query(api.publicSocial.getBlogAuthorProfile, {
      username: "ReacherXfounder",
    });
    expect(cached).toEqual({
      profile: newerProfile,
      isFresh: true,
      shouldRefresh: false,
    });
  });

  test("stale profile preserves last-known-good data and applies 1h cooldown on failure", async () => {
    const t = createBlogAuthorTest();
    vi.stubEnv("SOCIALAPI_API_KEY", "test-socialapi-key");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("upstream error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const staleProfile = {
      name: "Salman",
      screen_name: "ReacherXfounder",
      profile_image_url_https: "https://pbs.twimg.com/old.jpg",
      verified: true,
    };
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("blogAuthorProfiles", {
        username: "reacherxfounder",
        screenName: staleProfile.screen_name,
        name: staleProfile.name,
        profileImageUrlHttps: staleProfile.profile_image_url_https,
        verified: staleProfile.verified,
        fetchedAt: eightDaysAgo,
      });
    });

    expect(
      await t.query(api.publicSocial.getBlogAuthorProfile, {
        username: "ReacherXfounder",
      })
    ).toEqual({
      profile: staleProfile,
      isFresh: false,
      shouldRefresh: true,
    });

    const failed = await t.action(api.publicSocial.refreshBlogAuthorProfile, {
      username: "ReacherXfounder",
    });
    expect(failed).toEqual({ profile: staleProfile, isFresh: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const duringCooldown = await t.query(
      api.publicSocial.getBlogAuthorProfile,
      { username: "ReacherXfounder" }
    );
    expect(duringCooldown).toEqual({
      profile: staleProfile,
      isFresh: false,
      shouldRefresh: false,
    });

    const skipped = await t.action(api.publicSocial.refreshBlogAuthorProfile, {
      username: "ReacherXfounder",
    });
    expect(skipped).toEqual({ profile: staleProfile, isFresh: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("invalid usernames make no SocialAPI calls and insert no rows", async () => {
    const t = createBlogAuthorTest();
    vi.stubEnv("SOCIALAPI_API_KEY", "test-socialapi-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(
      await t.query(api.publicSocial.getBlogAuthorProfile, {
        username: "../evil",
      })
    ).toEqual({ profile: null, isFresh: false, shouldRefresh: false });
    expect(
      await t.action(api.publicSocial.refreshBlogAuthorProfile, {
        username: "../evil",
      })
    ).toEqual({ profile: null, isFresh: false });
    expect(fetchMock).not.toHaveBeenCalled();

    const rows = await t.run(async (ctx) => {
      return await ctx.db.query("blogAuthorProfiles").collect();
    });
    expect(rows).toEqual([]);
  });

  test("exhausting unknown discovery budget does not block founder or known contributor refreshes", async () => {
    const t = createBlogAuthorTest();
    const now = Date.now();
    const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("blogAuthorProfiles", {
        username: "known_contrib",
        screenName: "known_contrib",
        name: "Known Contributor",
        verified: false,
        fetchedAt: eightDaysAgo,
      });
    });

    for (let i = 0; i < 10; i += 1) {
      const claim = await t.mutation(
        internal.publicSocial.claimBlogAuthorRefreshInternal,
        {
          username: `unknown_${i}`,
          now,
          leaseToken: `discovery-${i}`,
        }
      );
      expect(claim.shouldFetch).toBe(true);
    }

    const blockedUnknown = await t.mutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: "unknown_10",
        now,
        leaseToken: "discovery-10",
      }
    );
    expect(blockedUnknown).toEqual({
      shouldFetch: false,
      isFresh: false,
      profile: null,
    });

    const founderClaim = await t.mutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: "ReacherXfounder",
        now,
        leaseToken: "known-founder",
      }
    );
    expect(founderClaim.shouldFetch).toBe(true);

    const contributorClaim = await t.mutation(
      internal.publicSocial.claimBlogAuthorRefreshInternal,
      {
        username: "known_contrib",
        now,
        leaseToken: "known-contrib",
      }
    );
    expect(contributorClaim.shouldFetch).toBe(true);
  });
});
