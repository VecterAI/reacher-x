/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { robustGenerateObject } from "./lib/ai";
import { buildLegacyWorkspaceTargetingSpec } from "./lib/targetingSpecCore";
vi.mock("./lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/ai")>()),
  robustGenerateObject: vi.fn(),
}));
const modules = import.meta.glob("./**/*.ts");
const item = (query: string) => ({
  query,
  sourceKeyword: query,
  stage: "balanced" as const,
  criterionIds: [],
  searchMode: "raw" as const,
});
function generation(
  twitter: string[],
  linkedin: string[],
  people: string[] = []
) {
  return {
    object: {
      twitterQueries: twitter.map(item),
      linkedinPostQueries: linkedin.map(item),
      linkedinPeopleQueries: people.map(item),
      reasoning: "Grounded retrieval plan",
    },
    model: "sol",
    usage: {},
  } as never;
}
const spec = buildLegacyWorkspaceTargetingSpec({
  description: "Find users of Screen Studio",
  profiles: [],
});
spec.searchHints.entities = ["Screen Studio"];
afterEach(() => vi.clearAllMocks());
test("Sol planning bounds every retained platform group to five queries", async () => {
  const terms = Array.from({ length: 8 }, (_, i) => `software demo ${i}`);
  vi.mocked(robustGenerateObject).mockResolvedValue(
    generation(terms, terms, terms)
  );
  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    { keywords: terms, platforms: ["twitter", "linkedin"] }
  );
  expect(
    result.queryMetadata?.filter((x) => x.platformTargets.includes("twitter"))
  ).toHaveLength(5);
  expect(result.queriesByPlatform?.linkedin.posts).toHaveLength(5);
  expect(result.queriesByPlatform?.linkedin.people).toHaveLength(5);
  expect(vi.mocked(robustGenerateObject).mock.calls[0][0].routing).toBe(
    "onboarding"
  );
});
test("discarded platform groups cannot satisfy named entity coverage", async () => {
  vi.mocked(robustGenerateObject)
    .mockResolvedValueOnce(generation(["software demos"], ["Screen Studio"]))
    .mockResolvedValueOnce(generation(["Screen Studio"], []));
  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["software demos"],
      platforms: ["twitter"],
      targetingSpec: spec,
    }
  );
  expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  expect(result.queriesByPlatform?.twitter).toContain("Screen Studio");
  expect(result.queriesByPlatform?.linkedin.posts).toHaveLength(0);
});
test("failed bounded repair falls back with named context instead of silently losing it", async () => {
  vi.mocked(robustGenerateObject).mockResolvedValue(
    generation(["software demos"], [])
  );
  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["software demos"],
      platforms: ["twitter"],
      targetingSpec: spec,
    }
  );
  expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  expect(result.queriesByPlatform?.twitter).toContain("Screen Studio");
  expect(result.reasoning).toContain("fallback");
});

test("preserves required Twitter language across stages and skips LinkedIn posts when non-English profileLanguage is required", async () => {
  const recruitingSpec = {
    ...buildLegacyWorkspaceTargetingSpec({
      description:
        "Find Russian-speaking Senior DevOps Engineers ideally in Berlin",
      profiles: [],
    }),
    criteria: [
      {
        id: "devops_role",
        label: "Senior DevOps Engineer",
        description: "Experienced Senior DevOps Engineer.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "profile" as const,
        weight: 5,
        terms: ["Senior DevOps Engineer", "Kubernetes"],
      },
      {
        id: "russian_speaking",
        label: "Speaks Russian",
        description: "Must speak Russian.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "either" as const,
        weight: 5,
        terms: ["Russian"],
      },
      {
        id: "berlin_preferred",
        label: "Ideally in Berlin",
        description: "Preferably located in Berlin.",
        kind: "preferred" as const,
        category: "profile_fit" as const,
        evidence: "profile" as const,
        weight: 3,
        terms: ["Berlin"],
      },
    ],
    searchHints: {
      ...spec.searchHints,
      entities: ["Kubernetes"],
      roleTitles: ["Senior DevOps Engineer"],
      locations: ["Berlin"],
      languageCodes: ["ru"],
    },
    searchFilters: {
      twitter: { language: "ru", location: "Berlin" },
      linkedinPeople: {
        location: "Berlin",
        excludeLocations: ["Russia", "Belarus"],
        profileLanguage: "ru",
      },
      linkedinPosts: {},
    },
  };

  vi.mocked(robustGenerateObject).mockResolvedValue({
    object: {
      twitterQueries: [
        {
          query: "Kubernetes",
          sourceKeyword: "Kubernetes",
          stage: "strict" as const,
          criterionIds: ["devops_role"],
          searchMode: "raw" as const,
        },
        {
          query: "DevOps Terraform",
          sourceKeyword: "DevOps",
          stage: "balanced" as const,
          criterionIds: ["devops_role"],
          searchMode: "raw" as const,
        },
        {
          query: "SRE platform",
          sourceKeyword: "SRE",
          stage: "broad" as const,
          criterionIds: ["devops_role"],
          searchMode: "raw" as const,
        },
      ],
      linkedinPostQueries: [
        {
          query: "Senior DevOps Engineer",
          sourceKeyword: "Senior DevOps Engineer",
          stage: "strict" as const,
          criterionIds: ["devops_role"],
        },
      ],
      linkedinPeopleQueries: [
        {
          query: "Senior DevOps Engineer",
          sourceKeyword: "Senior DevOps Engineer",
          stage: "strict" as const,
          criterionIds: ["devops_role"],
        },
        {
          query: "Site Reliability Engineer",
          sourceKeyword: "SRE",
          stage: "broad" as const,
          criterionIds: ["devops_role"],
        },
      ],
      reasoning: "Preserves required language across stages",
    },
    model: "sol",
    usage: {},
  } as never);

  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["Kubernetes", "Senior DevOps Engineer"],
      platforms: ["twitter", "linkedin"],
      targetingSpec: recruitingSpec,
    }
  );

  expect(robustGenerateObject).toHaveBeenCalledTimes(1);
  expect(result.queriesByPlatform?.twitter).toEqual([
    'Kubernetes lang:ru near:"Berlin"',
    "DevOps Terraform lang:ru",
    "SRE platform lang:ru",
  ]);
  expect(result.queriesByPlatform?.linkedin.posts).toEqual([]);
  expect(result.queriesByPlatform?.linkedin.people).toEqual([
    "Senior DevOps Engineer",
    "Site Reliability Engineer",
  ]);

  const workspaceId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "workos-discovery-filter-test",
      email: "discovery-filter@example.com",
    });
    const id = await ctx.db.insert("workspaces", {
      userId,
      name: "B2Broker DevOps",
      description: "Find Russian-speaking Senior DevOps Engineers",
      isDefault: true,
      entitlementSlot: 1,
      icps: [],
      targetingSpec: recruitingSpec,
      updatedAt: 1,
    });
    await ctx.db.insert("keywords", {
      workspaceId: id,
      type: "social_query",
      value: "senior devops engineer",
      originalValue: "Senior DevOps Engineer",
      source: "agent",
      platformTargets: ["linkedin"],
      linkedinSurface: "posts",
      linkedinSurfaceTargets: ["posts"],
      discoveryStage: "strict",
    });
    await ctx.db.insert("keywords", {
      workspaceId: id,
      type: "social_query",
      value: "site reliability engineer",
      originalValue: "Site Reliability Engineer",
      source: "agent",
      platformTargets: ["linkedin"],
      linkedinSurface: "people",
      linkedinSurfaceTargets: ["people"],
      discoveryStage: "broad",
    });
    return id;
  });

  const postQueue = await t.query(
    internal.keywords.getPrioritizedLinkedInQueries,
    {
      workspaceId,
      surface: "posts",
      allowedDiscoveryStages: ["strict", "balanced", "broad"],
    }
  );
  const peopleQueue = await t.query(
    internal.keywords.getPrioritizedLinkedInQueries,
    {
      workspaceId,
      surface: "people",
      allowedDiscoveryStages: ["strict", "balanced", "broad"],
    }
  );
  expect(postQueue).toEqual([]);
  expect(peopleQueue.map((item) => item.value)).toEqual([
    "Site Reliability Engineer",
  ]);
});

test("keyword fallback keeps usable LinkedIn people queries when posts are skipped and keywords have no role hints", async () => {
  const russianLinkedInSpec = {
    ...buildLegacyWorkspaceTargetingSpec({
      description: "Find Russian-speaking Kubernetes specialists",
      profiles: [],
    }),
    criteria: [
      {
        id: "russian_speaking",
        label: "Speaks Russian",
        description: "Must speak Russian.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "either" as const,
        weight: 5,
        terms: ["Russian"],
      },
    ],
    searchHints: {
      ...spec.searchHints,
      entities: [],
      roleTitles: [],
      languageCodes: ["ru"],
    },
    searchFilters: {
      twitter: { language: "ru" },
      linkedinPeople: { profileLanguage: "ru" },
      linkedinPosts: {},
    },
  };

  vi.mocked(robustGenerateObject).mockRejectedValue(
    new Error("provider timeout")
  );
  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["Kubernetes", "Terraform"],
      platforms: ["linkedin"],
      targetingSpec: russianLinkedInSpec,
    }
  );

  expect(result.queriesByPlatform?.linkedin.posts).toEqual([]);
  expect(result.queriesByPlatform?.linkedin.people).toEqual([
    "Kubernetes",
    "Terraform",
  ]);
  expect(result.reasoning).toContain("fallback");
});

test("repairs or falls back to role titles when LinkedIn posts are disabled and AI omits people queries", async () => {
  const russianLinkedInSpec = {
    ...buildLegacyWorkspaceTargetingSpec({
      description: "Find Russian-speaking Finance Managers",
      profiles: [],
    }),
    criteria: [
      {
        id: "russian_speaking",
        label: "Speaks Russian",
        description: "Must speak Russian.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "either" as const,
        weight: 5,
        terms: ["Russian"],
      },
    ],
    searchHints: {
      ...spec.searchHints,
      entities: [],
      roleTitles: ["Finance Manager"],
      languageCodes: ["ru"],
    },
    searchFilters: {
      twitter: { language: "ru" },
      linkedinPeople: { profileLanguage: "ru" },
      linkedinPosts: {},
    },
  };

  // Both initial and repair responses omit linkedinPeopleQueries -> triggers fallback.
  vi.mocked(robustGenerateObject).mockResolvedValue(
    generation([], ["Kubernetes"], [])
  );
  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["lead generation", "Kubernetes"],
      platforms: ["linkedin"],
      targetingSpec: russianLinkedInSpec,
    }
  );

  expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  expect(result.queriesByPlatform?.linkedin.posts).toEqual([]);
  // Supplied roleTitles come first rather than being shadowed by "lead generation".
  expect(result.queriesByPlatform?.linkedin.people[0]).toBe("Finance Manager");
  expect(result.reasoning).toContain("fallback");
});

test("preserves exact phrase quoting on balanced Twitter queries when required language is appended", async () => {
  const russianTwitterSpec = {
    ...buildLegacyWorkspaceTargetingSpec({
      description: "Find Russian-speaking screen recording users",
      profiles: [],
    }),
    criteria: [
      {
        id: "russian_speaking",
        label: "Speaks Russian",
        description: "Must speak Russian.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "either" as const,
        weight: 5,
        terms: ["Russian"],
      },
    ],
    searchHints: {
      ...spec.searchHints,
      entities: [],
      languageCodes: ["ru"],
    },
    searchFilters: {
      twitter: { language: "ru" },
      linkedinPeople: { profileLanguage: "ru" },
      linkedinPosts: {},
    },
  };

  vi.mocked(robustGenerateObject).mockResolvedValue({
    object: {
      twitterQueries: [
        {
          query: "screen recording",
          sourceKeyword: "screen recording",
          stage: "balanced" as const,
          criterionIds: [],
          searchMode: "exact" as const,
        },
      ],
      linkedinPostQueries: [],
      linkedinPeopleQueries: [],
      reasoning: "Exact phrase test",
    },
    model: "sol",
    usage: {},
  } as never);

  const t = convexTest(schema, modules);
  const result = await t.action(
    internal.agents.internal.convertToSocialQueriesAction,
    {
      keywords: ["screen recording"],
      platforms: ["twitter"],
      targetingSpec: russianTwitterSpec,
    }
  );

  expect(result.queriesByPlatform?.twitter).toEqual([
    '"screen recording" lang:ru',
  ]);
});
