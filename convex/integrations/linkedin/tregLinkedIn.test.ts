import { afterEach, describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "../../_generated/server";
import { ProviderCircuitOpenError } from "../../lib/providerReliability";
import {
  fetchTregLinkedInCompany,
  normalizeHarvestProfileLanguage,
  searchTregLinkedInPeoplePage,
  searchTregLinkedInPostsPage,
} from "./tregOperations";
import { hasConfiguredLinkdApiKey } from "./providerConfig";
import { getContactLookupErrorMessage } from "./getProfile";
import { LinkdApiRequestError } from "./linkdapiClient";
import {
  hasConfiguredLinkedInDataProvider,
  isTregLinkedInProvider,
  resolveLinkedInDataProvider,
} from "./providerConfig";
import {
  parseTregCostUsd,
  requestTregWithFallback,
  shouldFailoverTregError,
  TregRequestError,
} from "./tregClient";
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
} from "./tregNormalizers";

describe("providerConfig", () => {
  test("respects explicit LINKEDIN_DATA_PROVIDER override", () => {
    expect(
      resolveLinkedInDataProvider({
        LINKEDIN_DATA_PROVIDER: "linkdapi",
        TREG_API_KEY: "token",
      })
    ).toBe("linkdapi");
    expect(
      resolveLinkedInDataProvider({
        LINKEDIN_DATA_PROVIDER: "TREG",
      })
    ).toBe("treg");
  });

  test("defaults to treg when TREG_API_KEY is set and linkdapi otherwise", () => {
    expect(resolveLinkedInDataProvider({ TREG_API_KEY: "token" })).toBe("treg");
    expect(isTregLinkedInProvider({ TREG_API_KEY: "token" })).toBe(true);
    expect(resolveLinkedInDataProvider({})).toBe("linkdapi");
    expect(isTregLinkedInProvider({})).toBe(false);
  });

  test("hasConfiguredLinkedInDataProvider checks the active provider's key", () => {
    expect(hasConfiguredLinkedInDataProvider({ TREG_API_KEY: "tok" })).toBe(
      true
    );
    expect(
      hasConfiguredLinkedInDataProvider({
        LINKEDIN_DATA_PROVIDER: "treg",
        LINKDAPI_API_KEY: "legacy",
      })
    ).toBe(false);
    expect(
      hasConfiguredLinkedInDataProvider({
        LINKEDIN_DATA_PROVIDER: "linkdapi",
        LINKDAPI_API_KEY: "legacy",
      })
    ).toBe(true);
    expect(hasConfiguredLinkedInDataProvider({})).toBe(false);
  });
});

describe("tregClient helpers", () => {
  test("parseTregCostUsd reads micro-USD header or _treg.charged_micro", () => {
    expect(parseTregCostUsd("2000", null)).toBeCloseTo(0.002);
    expect(parseTregCostUsd("0", null)).toBe(0);
    expect(
      parseTregCostUsd(null, { _treg: { charged_micro: 1500 } })
    ).toBeCloseTo(0.0015);
    expect(parseTregCostUsd("not-a-number", {})).toBe(0);
  });

  test("shouldFailoverTregError fails over on 429/5xx/timeouts and stops on 4xx/circuit-open", () => {
    expect(
      shouldFailoverTregError(
        new TregRequestError({
          message: "share_busy",
          toolId: "harvestapi.linkedin.post.search",
          status: 429,
          retryable: true,
          errorCode: "share_busy",
        })
      )
    ).toBe(true);

    expect(
      shouldFailoverTregError(
        new TregRequestError({
          message: "upstream 503",
          toolId: "fetchinio.linkedin.user.profile",
          status: 503,
          retryable: true,
        })
      )
    ).toBe(true);

    for (const status of [400, 401, 402, 403, 404, 422]) {
      expect(
        shouldFailoverTregError(
          new TregRequestError({
            message: `HTTP ${status}`,
            toolId: "treg.people.search",
            status,
            retryable: false,
          })
        )
      ).toBe(false);
    }

    expect(
      shouldFailoverTregError(
        new ProviderCircuitOpenError({
          provider: "linkdapi",
          reason: "rate_limit",
        })
      )
    ).toBe(false);

    expect(shouldFailoverTregError(new Error("fetch failed"))).toBe(true);
  });
});

describe("tregNormalizers", () => {
  test("maps LinkdAPI query filters to HarvestAPI and AnyAPI enums", () => {
    expect(mapDatePostedToHarvestLimit("past-24h")).toBe("24h");
    expect(mapDatePostedToHarvestLimit("past-week")).toBe("week");
    expect(mapDatePostedToHarvestLimit("past-month")).toBe("month");
    expect(mapDatePostedToHarvestLimit("past-year")).toBe("year");
    expect(mapDatePostedToHarvestLimit(undefined)).toBeUndefined();

    expect(mapDatePostedToAnyApi("past-week")).toBe("last-week");
    expect(mapSortByToHarvest("date_posted")).toBe("date");
    expect(mapSortByToHarvest("relevance")).toBe("relevance");
  });

  test("normalizes geo lookup from harvestapi.linkedin.geo.search", () => {
    expect(
      normalizeTregGeoLookup({
        elements: [{ geoId: "90000084", title: "San Francisco Bay Area" }],
      })
    ).toBe("90000084");
    expect(normalizeTregGeoLookup({ elements: [] })).toBeUndefined();
  });

  test("normalizes treg.people.search and harvestapi.linkedin.profile.search", () => {
    const routedPage = normalizeTregPeopleSearchPage(
      {
        output: {
          people: [
            {
              name: "Sara Du",
              title: "Founder",
              company: "Ando",
              location: "San Francisco Bay Area",
              profile_url: "https://linkedin.com/in/saradu",
            },
          ],
          next_cursor: "cursor-2",
          count: 25,
        },
      },
      { start: 0, count: 25 }
    );

    expect(routedPage.people).toHaveLength(1);
    expect(routedPage.people[0]).toMatchObject({
      firstName: "Sara",
      lastName: "Du",
      fullName: "Sara Du",
      headline: "Founder at Ando",
      location: "San Francisco Bay Area",
      profileID: "saradu",
      url: "https://linkedin.com/in/saradu",
    });
    expect(routedPage.hasMore).toBe(true);
    expect(routedPage.nextCursor).toBe("cursor-2");

    const harvestPage = normalizeTregPeopleSearchPage(
      {
        elements: [
          {
            id: "ACoAAD5_D4QBS2zhx2cay-MWm61d7y8pmRN__pA",
            name: "Cher Assia Zhang",
            position: "Founder",
            location: { linkedinText: "San Francisco Bay Area" },
            linkedinUrl:
              "https://www.linkedin.com/in/cher-assia-zhang-23018b253",
            publicIdentifier: "cher-assia-zhang-23018b253",
          },
        ],
        pagination: {
          totalElements: 10,
          totalPages: 2,
          pageNumber: 1,
          totalResultCount: 175755,
        },
      },
      { start: 0, count: 10 }
    );

    expect(harvestPage.people[0]).toMatchObject({
      urn: "urn:li:fsd_profile:ACoAAD5_D4QBS2zhx2cay-MWm61d7y8pmRN__pA",
      profileID: "ACoAAD5_D4QBS2zhx2cay-MWm61d7y8pmRN__pA",
      headline: "Founder",
      location: "San Francisco Bay Area",
    });
    expect(harvestPage.total).toBe(175755);
    expect(harvestPage.hasMore).toBe(true);
  });

  test("normalizes harvestapi.linkedin.post.search", () => {
    const page = normalizeTregSearchPostsPage(
      {
        elements: [
          {
            id: "7531688431618367488",
            linkedinUrl:
              "https://www.linkedin.com/posts/alex_crm-activity-7531688431618367488-sJ32",
            content: "Looking for a simpler CRM for our team.",
            author: {
              id: "ACoAA123",
              urn: "urn:li:fsd_profile:ACoAA123",
              name: "Alex Rivera",
              info: "Founder at Acme",
              linkedinUrl: "https://www.linkedin.com/in/alexrivera",
              avatar: { url: "https://cdn.example.com/alex.jpg" },
            },
            postedAt: {
              timestamp: 1795694454102,
              date: "2026-11-26T12:00:54.102Z",
            },
            engagement: {
              likes: 12,
              comments: 4,
              shares: 2,
            },
            postImages: [{ url: "https://cdn.example.com/post.png" }],
          },
        ],
        pagination: {
          totalElements: 397,
          totalPages: 8,
          pageNumber: 1,
          paginationToken: "tok-2",
        },
      },
      { start: 0 }
    );

    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]).toMatchObject({
      urn: "urn:li:activity:7531688431618367488",
      postID: "7531688431618367488",
      text: "Looking for a simpler CRM for our team.",
      author: {
        name: "Alex Rivera",
        headline: "Founder at Acme",
        urn: "urn:li:fsd_profile:ACoAA123",
        id: "ACoAA123",
        profilePictureURL: "https://cdn.example.com/alex.jpg",
      },
      engagements: {
        totalReactions: 12,
        commentsCount: 4,
        repostsCount: 2,
      },
      mediaContent: [
        { type: "image", url: "https://cdn.example.com/post.png" },
      ],
    });
    expect(page.hasMore).toBe(true);
    expect(page.nextPaginationToken).toBe("tok-2");
  });

  test("normalizes fetchinio.linkedin.user.profile with supplemental overview and websites", () => {
    const { profile, supplemental } = normalizeTregUserProfile({
      id: "urn:li:fsd_profile:ACoAAAEkwwAB9KEc2TrQgOLEQ-vzRyZeCDyc6DQ",
      memberId: "19186432",
      profileId: "ACoAAAEkwwAB9KEc2TrQgOLEQ-vzRyZeCDyc6DQ",
      publicIdentifier: "satyanadella",
      url: "https://www.linkedin.com/in/satyanadella/",
      firstName: "Satya",
      lastName: "Nadella",
      title: "Chairman and CEO at Microsoft",
      description: "Building AI infrastructure.",
      geoLocationName: "Redmond, Washington, United States",
      geoCountryName: "United States",
      countryCode: "US",
      creator: true,
      premium: true,
      followerCount: 12349598,
      connectionsCount: 833,
      profilePictureUrl: "https://cdn.example.com/satya.jpg",
      coverImageUrl: "https://cdn.example.com/cover.jpg",
      experiences: [
        {
          name: "Microsoft",
          jobTitle: "Chairman and CEO",
          dateRange: "Feb 2014 - Present",
          locationName: "Greater Seattle Area",
        },
      ],
      websites: [{ url: "https://snscratchpad.com/", category: "COMPANY" }],
      skills: ["Cloud Computing"],
    });

    expect(profile).toMatchObject({
      id: 19186432,
      urn: "urn:li:fsd_profile:ACoAAAEkwwAB9KEc2TrQgOLEQ-vzRyZeCDyc6DQ",
      username: "satyanadella",
      firstName: "Satya",
      lastName: "Nadella",
      headline: "Chairman and CEO at Microsoft",
      summary: "Building AI infrastructure.",
      isCreator: true,
      isPremium: true,
      geo: {
        city: "Redmond",
        country: "United States",
        countryCode: "US",
        full: "Redmond, Washington, United States",
      },
    });
    expect(profile.position[0]).toMatchObject({
      companyName: "Microsoft",
      title: "Chairman and CEO",
      start: { year: 2014, month: 2, day: 0 },
      end: { year: 0, month: 0, day: 0 },
    });
    expect(supplemental).toEqual({
      followerCount: 12349598,
      connectionsCount: 833,
      backgroundImageUrl: "https://cdn.example.com/cover.jpg",
      contactInfo: {
        emailAddress: null,
        phoneNumber: null,
        websites: [{ url: "https://snscratchpad.com/", category: "COMPANY" }],
      },
    });
  });

  test("keeps the full bio when a profile has several bio fields", () => {
    const tagline = "Helping small teams past their biggest obstacle to";
    const fullBio = `${tagline} growth.\n\nI spent 10 years running a bakery before I started writing about it.`;

    expect(
      normalizeTregUserProfile({ description: tagline, about: fullBio }).profile
        .summary
    ).toBe(fullBio);
    expect(
      normalizeTregUserProfile({ description: tagline, summary: fullBio })
        .profile.summary
    ).toBe(fullBio);
    expect(
      normalizeTregUserProfile({ description: fullBio, about: tagline }).profile
        .summary
    ).toBe(fullBio);
    expect(
      normalizeTregUserProfile({ description: "  ", about: tagline }).profile
        .summary
    ).toBe(tagline);
    expect(normalizeTregUserProfile({}).profile.summary).toBe("");
  });

  test("normalizes fetchinio.linkedin.user.posts and post comments", () => {
    const postsPage = normalizeTregProfilePostsPage(
      {
        posts: [
          {
            id: "urn:li:activity:7530839822152708096",
            content: "Outcome per dollar is the frontier.",
            date: "2026-11-24T03:48:49.839Z",
            reactionCount: 400,
            commentCount: 50,
            sharesCount: 25,
            shareUrl:
              "https://www.linkedin.com/feed/update/urn:li:activity:7530839822152708096/",
          },
        ],
        paginationToken: "next-posts-tok",
      },
      { maxPosts: 10 }
    );

    expect(postsPage.posts).toHaveLength(1);
    expect(postsPage.posts[0]).toMatchObject({
      urn: "urn:li:activity:7530839822152708096",
      text: "Outcome per dollar is the frontier.",
      engagements: {
        totalReactions: 400,
        commentsCount: 50,
        repostsCount: 25,
      },
    });
    expect(postsPage.nextCursor).toBe("next-posts-tok");

    const commentsPage = normalizeTregPostCommentsPage({
      comments: [
        {
          urn: "urn:li:comment:(activity:7530839822152708096,7530844556771385345)",
          text: "Congrats on the launch!",
          date: "2026-11-24T04:00:00.000Z",
          reactionCount: 7,
          replyCount: 2,
          author: {
            id: "ACoAA999",
            name: "Jordan Lee",
            headline: "VP Engineering",
            url: "https://www.linkedin.com/in/jordanlee",
            profilePictureUrl: "https://cdn.example.com/jordan.jpg",
          },
        },
      ],
      paginationToken: "next-comments-tok",
    });

    expect(commentsPage.cursor).toBe("next-comments-tok");
    expect(commentsPage.comments[0]).toMatchObject({
      id: "urn:li:comment:(activity:7530839822152708096,7530844556771385345)",
      text: "Congrats on the launch!",
      engagements: { totalReactions: 7, commentsCount: 2 },
      author: {
        id: "ACoAA999",
        name: "Jordan Lee",
        headline: "VP Engineering",
        profilePictureURL: "https://cdn.example.com/jordan.jpg",
      },
    });
  });

  test("normalizes fetchinio.linkedin.company.profile and contact enrichment", () => {
    const company = normalizeTregCompany({
      id: "urn:li:fsd_company:1035",
      companyId: "1035",
      name: "Microsoft",
      publicIdentifier: "microsoft",
      url: "https://www.linkedin.com/company/microsoft/",
      websiteUrl: "https://news.microsoft.com/",
      industry: "Software Development",
      employeeCount: 230402,
      employeeCountRange: { start: 10001 },
      headquarter: {
        line1: "1 Microsoft Way",
        city: "Redmond",
        geographicArea: "Washington",
        country: "US",
        headquarter: true,
      },
      followerCount: 29598380,
      logoUrl: "https://cdn.example.com/msft.png",
    });

    expect(company).toMatchObject({
      id: "1035",
      name: "Microsoft",
      universalName: "microsoft",
      staffCount: 230402,
      staffCountRange: "10001+",
      industriesV2: ["Software Development"],
      followerCount: 29598380,
      images: { logo: "https://cdn.example.com/msft.png", cover: "" },
    });

    expect(
      normalizeTregContactEnrichment({
        output: {
          work_email: "alex@acme.com",
          phone: "+1-555-0100",
          websites: [{ url: "https://acme.com", category: "COMPANY" }],
        },
      })
    ).toEqual({
      emailAddress: "alex@acme.com",
      phoneNumber: "+1-555-0100",
      websites: [{ url: "https://acme.com", category: "COMPANY" }],
    });
  });

  test("filters user posts locally by keyword", () => {
    const posts = normalizeTregSearchPostsPage(
      {
        elements: [
          {
            id: "1000000000001",
            content: "Switching our CRM away from HubSpot this quarter.",
            author: { name: "Alex", info: "Founder" },
          },
          {
            id: "1000000000002",
            content: "Happy Friday everyone!",
            author: { name: "Alex", info: "Founder" },
          },
        ],
      },
      { start: 0 }
    ).posts;

    const hits = filterLinkedInPostsByKeyword(posts, '"HubSpot" CRM');
    expect(hits).toHaveLength(1);
    expect(hits[0].postID).toBe("1000000000001");
  });

  test("normalizes ScrapeCreators URL-only posts and rejects out-of-range timestamps", () => {
    const page = normalizeTregSearchPostsPage(
      {
        posts: [
          {
            url: "https://www.linkedin.com/posts/alex_ai-activity-7531688431618367488-abc1",
            description: "Looking for an AI SDR replacement.",
            datePublished: "2026-11-25T10:00:00.000Z",
          },
          {
            id: "1000000000099",
            content: "Huge timestamp should not crash Date.toISOString",
            postedAt: 9_000_000_000_000_000,
          },
        ],
      },
      { start: 0 }
    );

    expect(page.posts).toHaveLength(2);
    expect(page.posts[0]).toMatchObject({
      urn: "urn:li:activity:7531688431618367488",
      postID: "7531688431618367488",
      text: "Looking for an AI SDR replacement.",
      postedAt: {
        fullDate: "2026-11-25T10:00:00.000Z",
      },
    });
    expect(Number.isFinite(Date.parse(page.posts[1].postedAt.fullDate))).toBe(
      true
    );
    expect(mapDatePostedToScrapeCreators("past-week")).toBe("last-week");
    expect(mapDatePostedToScrapeCreators("past-24h")).toBe("last-day");
  });

  test("filters user posts locally by datePosted window", () => {
    const nowMs = Date.parse("2026-11-26T12:00:00.000Z");
    const posts = normalizeTregSearchPostsPage(
      {
        elements: [
          {
            id: "1000000000001",
            content: "Recent post",
            postedAt: Date.parse("2026-11-24T12:00:00.000Z"),
          },
          {
            id: "1000000000002",
            content: "Old post",
            postedAt: Date.parse("2026-09-01T12:00:00.000Z"),
          },
        ],
      },
      { start: 0 }
    ).posts;

    expect(
      filterLinkedInPostsByDatePosted(posts, "past-week", nowMs)
    ).toHaveLength(1);
    expect(
      filterLinkedInPostsByDatePosted(posts, undefined, nowMs)
    ).toHaveLength(2);
  });

  test("stops pagination when hasMore is false and encodes Fetchin start offset when hasMore is true", () => {
    const doneComments = normalizeTregPostCommentsPage(
      {
        comments: [{ urn: "urn:li:comment:(activity:1,2)", text: "Nice!" }],
        paginationToken: "cm::same-token",
        hasMore: false,
      },
      { currentStart: 0, encodeFetchinStart: true }
    );
    expect(doneComments.comments).toHaveLength(1);
    expect(doneComments.cursor).toBeNull();

    const moreComments = normalizeTregPostCommentsPage(
      {
        comments: [
          { urn: "urn:li:comment:(activity:1,2)", text: "One" },
          { urn: "urn:li:comment:(activity:1,3)", text: "Two" },
        ],
        paginationToken: "cm::tok-1",
        hasMore: true,
      },
      { currentStart: 0, encodeFetchinStart: true }
    );
    expect(moreComments.cursor).toBe("fetchinio:2:cm::tok-1");
    expect(
      parseFetchinCommentsCursor(moreComments.cursor ?? undefined)
    ).toEqual({
      start: 2,
      paginationToken: "cm::tok-1",
    });

    const donePosts = normalizeTregProfilePostsPage({
      posts: [{ id: "urn:li:activity:7530839822152708096", content: "Hi" }],
      paginationToken: "posts-tok",
      hasMore: false,
    });
    expect(donePosts.nextCursor).toBeNull();

    const repeatedPosts = normalizeTregProfilePostsPage(
      {
        posts: [{ id: "urn:li:activity:7530839822152708096", content: "Hi" }],
        paginationToken: "same-tok",
      },
      { previousCursor: "same-tok" }
    );
    expect(repeatedPosts.nextCursor).toBeNull();
  });
});

describe("requestTregWithFallback behavior", () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.TREG_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) {
      delete process.env.TREG_API_KEY;
    } else {
      process.env.TREG_API_KEY = originalToken;
    }
    vi.restoreAllMocks();
  });

  function makeMockCtx(options: { failTelemetry?: boolean } = {}): ActionCtx {
    let mutationCall = 0;
    const runQuery = vi.fn().mockResolvedValue({ status: "closed" });
    const runMutation = vi.fn().mockImplementation(async () => {
      mutationCall += 1;
      // First mutation call is assertProviderRequestAllowed; later calls are telemetry writes.
      if (mutationCall === 1) {
        return { allowed: true };
      }
      if (options.failTelemetry) {
        throw new Error("OCC write conflict");
      }
      return null;
    });
    return {
      runQuery,
      runMutation,
    } as unknown as ActionCtx;
  }

  test("does not fail over on 401 even if reading the response body fails", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: vi.fn().mockRejectedValue(new Error("body stream timeout")),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      requestTregWithFallback(makeMockCtx(), {
        consumer: "test.401-body-fail",
        attempts: [
          { toolId: "provider.a", parse: (raw) => raw },
          { toolId: "provider.b", parse: (raw) => raw },
        ],
      })
    ).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("does not retry a paid 200 response if telemetry persistence fails", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "x-treg-cost-micro": "1500" }),
      text: vi.fn().mockResolvedValue(JSON.stringify({ ok: true })),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await requestTregWithFallback(
      makeMockCtx({ failTelemetry: true }),
      {
        consumer: "test.telemetry-fail",
        attempts: [
          { toolId: "provider.a", parse: (raw) => raw },
          { toolId: "provider.b", parse: (raw) => raw },
        ],
      }
    );

    expect(result.data).toEqual({ ok: true });
    expect(result.costUsd).toBeCloseTo(0.0015);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("throws permanent 402 instead of returning an earlier empty result", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ "x-treg-cost-micro": "0" }),
        text: vi.fn().mockResolvedValue(JSON.stringify({ items: [] })),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 402,
        headers: new Headers(),
        text: vi
          .fn()
          .mockResolvedValue(
            JSON.stringify({ message: "Insufficient balance" })
          ),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      requestTregWithFallback(makeMockCtx(), {
        consumer: "test.empty-then-402",
        attempts: [
          {
            toolId: "provider.a",
            parse: () => [] as string[],
            isEmpty: (rows) => rows.length === 0,
          },
          { toolId: "provider.b", parse: () => ["x"] },
        ],
      })
    ).rejects.toMatchObject({ status: 402 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("getContactLookupErrorMessage", () => {
  test("maps LinkdApiRequestError statuses to user-facing messages", () => {
    expect(
      getContactLookupErrorMessage(
        new LinkdApiRequestError({ message: "Unauthorized", status: 401 })
      )
    ).toBe("Contact lookup is paused on our side. Please contact support.");
    expect(
      getContactLookupErrorMessage(
        new LinkdApiRequestError({ message: "Rate limited", status: 429 })
      )
    ).toBe("Contact lookup is busy right now. Try again in a few minutes.");
  });
});

describe("routed treg primary (#229) and language/exclusion search", () => {
  const makeCtx = () =>
    ({
      runQuery: vi.fn().mockResolvedValue({ allowed: true }),
      runMutation: vi.fn().mockResolvedValue({ allowed: true }),
      runAction: vi.fn().mockResolvedValue(null),
    }) as unknown as ActionCtx;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("normalizes ISO language codes to HarvestAPI keys and checks LinkdAPI key", () => {
    expect(normalizeHarvestProfileLanguage("ru")).toBe("ru");
    expect(normalizeHarvestProfileLanguage("en-US")).toBe("en");
    expect(normalizeHarvestProfileLanguage("id")).toBe("in");
    expect(hasConfiguredLinkdApiKey({ LINKDAPI_API_KEY: "key" })).toBe(true);
    expect(hasConfiguredLinkdApiKey({ LINKDAPI_API_KEY: "  " })).toBe(false);
  });

  test("routes filtered people searches to harvestapi.linkedin.leads.search without dropping filters", async () => {
    vi.stubEnv("TREG_API_KEY", "test-token");
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        elements: [
          {
            id: "ACoAA999",
            name: "Elena K",
            position: "Senior Growth PM",
            location: { linkedinText: "Warsaw, Poland" },
            publicIdentifier: "elena-k",
          },
        ],
        pagination: { totalElements: 1, totalPages: 1, pageNumber: 1 },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const page = await searchTregLinkedInPeoplePage(makeCtx(), {
        query: "Growth Product Manager",
        searchMode: "title",
        profileLanguage: "ru",
        excludeLocations: ["Russia", "Belarus"],
        start: 0,
        count: 10,
      });

      expect(page.people).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(url.pathname).toBe("/call/harvestapi.linkedin.leads.search");
      expect(url.searchParams.get("currentJobTitles")).toBe(
        "Growth Product Manager"
      );
      expect(url.searchParams.get("profileLanguages")).toBe("ru");
      expect(url.searchParams.get("excludeLocations")).toBe("Russia,Belarus");
      expect(timeoutSpy).toHaveBeenCalledWith(60_000);
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(
        timeoutSpy.mock.results[0]?.value
      );
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  test("uses treg.people.search for unfiltered people searches", async () => {
    vi.stubEnv("TREG_API_KEY", "test-token");
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        output: {
          people: [
            {
              name: "Alex",
              title: "Engineer",
              profile_url: "https://linkedin.com/in/alex",
            },
          ],
          count: 1,
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await searchTregLinkedInPeoplePage(makeCtx(), {
      query: "Engineer",
      searchMode: "title",
      start: 0,
      count: 10,
    });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/call/treg.people.search"
    );
  });

  test("calls routed treg ids first for company profile and post search", async () => {
    vi.stubEnv("TREG_API_KEY", "test-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ output: { name: "Acme", linkedin_handle: "acme" } })
      )
      .mockResolvedValueOnce(
        Response.json({ output: { posts: [], next_cursor: null } })
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchTregLinkedInCompany(makeCtx(), { name: "acme" });
    await searchTregLinkedInPostsPage(makeCtx(), {
      query: "growth pm",
      start: 0,
      datePosted: "past-week",
      sortBy: "date_posted",
    });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/call/treg.linkedin.company.profile"
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "/call/treg.linkedin.search.posts"
    );
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({
      q: "growth pm",
      date_posted: "last-week",
      sort: "date",
    });
  });

  test("skips routed post search on tokenless page-2 continuation", async () => {
    vi.stubEnv("TREG_API_KEY", "test-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ elements: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await searchTregLinkedInPostsPage(makeCtx(), {
      query: "growth pm",
      start: 50,
      pageNumber: 2,
    });

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/call/harvestapi.linkedin.post.search");
    expect(url).toContain("page=2");
  });

  test("maps openToWork and hiring booleans from vendor profile payloads without inventing false", () => {
    const active = normalizeTregUserProfile({
      _treg: { served_by: "harvestapi.linkedin.user.profile.main" },
      output: { full_name: "Alex Doe" },
      raw: {
        element: {
          publicIdentifier: "alex-doe",
          firstName: "Alex",
          lastName: "Doe",
          openToWork: true,
          hiring: true,
        },
      },
    }).profile;
    expect(active.isOpenToWork).toBe(true);
    expect(active.isHiring).toBe(true);

    const inactive = normalizeTregUserProfile({
      _treg: { served_by: "harvestapi.linkedin.user.profile.main" },
      raw: {
        element: {
          publicIdentifier: "alex-doe",
          openToWork: false,
          hiring: false,
        },
      },
    }).profile;
    expect(inactive.isOpenToWork).toBe(false);
    expect(inactive.isHiring).toBe(false);

    const omitted = normalizeTregUserProfile({
      publicIdentifier: "alex-doe",
    }).profile;
    expect(omitted.isOpenToWork).toBeUndefined();
    expect(omitted.isHiring).toBeUndefined();
  });
});
