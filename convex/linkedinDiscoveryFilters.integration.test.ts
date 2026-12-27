import { describe, expect, test, vi } from "vitest";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  searchLinkedInInternal,
  searchTwitterInternal,
} from "./workflows/prospecting";

type Args = FunctionArgs<
  typeof internal.workflows.prospecting.searchLinkedInInternal
>;
type Result = FunctionReturnType<
  typeof internal.workflows.prospecting.searchLinkedInInternal
>;
// Convex's registered _handler is used to spy on the real orchestration's
// provider boundary without performing external searches in regression tests.
const handler = (
  searchLinkedInInternal as unknown as {
    _handler: (ctx: ActionCtx, args: Args) => Promise<Result>;
  }
)._handler;

async function execute(
  applyProviderFilters?: boolean,
  targetingSpecOverride?: Record<string, unknown>
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ctx = {
    runQuery: vi.fn(async () => ({
      userId: "test-user",
      name: "QA",
      targetingSpec: targetingSpecOverride ?? {
        searchFilters: {
          linkedinPosts: {
            authorJobTitle: "Founder",
            datePosted: "past-month",
          },
          linkedinPeople: { location: "United States", profileLanguage: "en" },
        },
      },
    })),
    runAction: async (
      ref: Parameters<typeof getFunctionName>[0],
      args: Record<string, unknown>
    ): Promise<unknown> => {
      const name = getFunctionName(ref);
      if (name === "workflows/prospecting:searchLinkedInInternal")
        return await handler(ctx as unknown as ActionCtx, args as Args);
      calls.push({ name, args });
      const queries = args.queries as string[];
      return {
        success: true,
        posts: [],
        people: [],
        matchedQueriesByPostId: {},
        matchedQueriesByPersonUrn: {},
        matchedProfileLanguageByPersonUrn: {},
        errors: [],
        queryStats: queries.map((query) => ({
          query,
          success: true,
          postsFound: 0,
          peopleFound: 0,
        })),
      };
    },
  };
  const result = await handler(ctx as unknown as ActionCtx, {
    workspaceId: "workspace" as Id<"workspaces">,
    postQueries: ["strict post", "balanced post", "broad post"],
    peopleQueries: ["strict person", "broad person"],
    relaxedQueries: ["balanced post", "broad post", "broad person"],
    applyProviderFilters,
  });
  return { calls, result };
}
describe("LinkedIn discovery stages at the provider boundary", () => {
  test("strict searches receive supported filters; balanced and broad relax preferred filters", async () => {
    const { calls, result } = await execute();
    expect(result.success).toBe(true);
    expect(result.postQueryStats).toHaveLength(3);
    expect(result.peopleQueryStats).toHaveLength(2);
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      const queries = call.args.queries as string[];
      const strict = queries[0].startsWith("strict");
      if (call.name.includes("searchPeople")) {
        expect(call.args.location).toBe(strict ? "United States" : undefined);
        expect(call.args.profileLanguage).toBe(strict ? "en" : undefined);
        expect(call.args.requireLocation).toBe(false);
        expect(call.args.requireProfileLanguage).toBe(false);
      } else {
        expect(call.args.authorJobTitle).toBe(strict ? "Founder" : undefined);
        expect(call.args.datePosted).toBe(strict ? "past-month" : undefined);
      }
    }
  });
  test("an explicit filters-off override is never re-enabled by stage splitting", async () => {
    const { calls, result } = await execute(false);
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(2);
    for (const call of calls)
      for (const key of [
        "location",
        "profileLanguage",
        "authorJobTitle",
        "datePosted",
      ])
        expect(call.args[key]).toBeUndefined();
  });
  test("preserves required profileLanguage and excludeLocations in balanced/broad, relaxes preferred location, and skips unfiltered LinkedIn posts", async () => {
    const { calls, result } = await execute(undefined, {
      criteria: [
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "Must be Russian-speaking.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Russian"],
        },
        {
          id: "berlin_preferred",
          label: "Ideally in Berlin",
          description: "Preferably located in Berlin.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["Berlin"],
        },
        {
          id: "excluded_locations",
          label: "Located in Russia or Belarus",
          description: "Located in Russia or Belarus.",
          kind: "exclusion",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russia", "Belarus"],
        },
      ],
      searchFilters: {
        twitter: { language: "ru", location: "Berlin" },
        linkedinPosts: {
          authorJobTitle: "Senior DevOps Engineer",
          datePosted: "past-month",
        },
        linkedinPeople: {
          location: "Berlin",
          excludeLocations: ["Russia", "Belarus"],
          profileLanguage: "ru",
        },
      },
    });
    expect(result.success).toBe(true);
    expect(result.postQueryStats).toEqual([]);
    const postCalls = calls.filter((call) => call.name.includes("searchPosts"));
    const peopleCalls = calls.filter((call) =>
      call.name.includes("searchPeople")
    );
    expect(postCalls).toHaveLength(0);
    expect(peopleCalls).toHaveLength(2);
    for (const call of peopleCalls) {
      const queries = call.args.queries as string[];
      const strict = queries[0].startsWith("strict");
      expect(call.args.profileLanguage).toBe("ru");
      expect(call.args.excludeLocations).toEqual(["Russia", "Belarus"]);
      expect(call.args.location).toBe(strict ? "Berlin" : undefined);
      expect(call.args.requireProfileLanguage).toBe(true);
      expect(call.args.requireLocation).toBe(false);
    }
  });
  test("preserves required location in balanced/broad discovery while still relaxing LinkedIn post filters", async () => {
    const { calls, result } = await execute(undefined, {
      criteria: [
        {
          id: "london_required",
          label: "Based in London",
          description: "Candidate must be based in London.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["London"],
        },
      ],
      searchFilters: {
        twitter: { location: "London" },
        linkedinPosts: {
          authorJobTitle: "Founder",
          datePosted: "past-month",
        },
        linkedinPeople: { location: "London" },
      },
    });
    expect(result.success).toBe(true);
    const peopleCalls = calls.filter((call) =>
      call.name.includes("searchPeople")
    );
    const postCalls = calls.filter((call) => call.name.includes("searchPosts"));
    expect(peopleCalls).toHaveLength(2);
    expect(postCalls).toHaveLength(2);
    for (const call of peopleCalls) {
      expect(call.args.location).toBe("London");
      expect(call.args.requireLocation).toBe(true);
      expect(call.args.requireProfileLanguage).toBe(false);
    }
    for (const call of postCalls) {
      const queries = call.args.queries as string[];
      const strict = queries[0].startsWith("strict");
      expect(call.args.authorJobTitle).toBe(strict ? "Founder" : undefined);
      expect(call.args.datePosted).toBe(strict ? "past-month" : undefined);
    }
  });
  test("enforces required Twitter filters at execution time for legacy stored queries", async () => {
    type TwitterArgs = FunctionArgs<
      typeof internal.workflows.prospecting.searchTwitterInternal
    >;
    type TwitterResult = FunctionReturnType<
      typeof internal.workflows.prospecting.searchTwitterInternal
    >;
    const twitterHandler = (
      searchTwitterInternal as unknown as {
        _handler: (ctx: ActionCtx, args: TwitterArgs) => Promise<TwitterResult>;
      }
    )._handler;
    const executedPlans: Array<Array<{ query: string; searchMode: string }>> =
      [];
    const ctx = {
      runQuery: vi.fn(async () => ({
        userId: "test-user",
        name: "QA",
        targetingSpec: {
          criteria: [
            {
              id: "russian_speaking",
              label: "Speaks Russian",
              description: "Must speak Russian.",
              kind: "required",
              category: "profile_fit",
              evidence: "either",
              weight: 5,
              terms: ["Russian"],
            },
          ],
          searchFilters: {
            twitter: { language: "ru" },
            linkedinPeople: { profileLanguage: "ru" },
            linkedinPosts: {},
          },
        },
      })),
      runAction: async (
        _ref: Parameters<typeof getFunctionName>[0],
        args: Record<string, unknown>
      ): Promise<unknown> => {
        const queries = args.queries as Array<{
          query: string;
          searchMode: string;
        }>;
        executedPlans.push(queries);
        return {
          success: true,
          posts: [],
          matchedQueriesByPostId: {},
          exactFallbackQueries: [],
          queryStats: queries.map((item) => ({
            query: item.query,
            postsFound: 0,
            success: true,
          })),
        };
      },
    };

    const result = await twitterHandler(ctx as unknown as ActionCtx, {
      workspaceId: "workspace" as Id<"workspaces">,
      exactQueries: ["screen recording"],
      rawQueries: ["devops terraform"],
    });

    expect(executedPlans).toEqual([
      [
        { query: '"screen recording" lang:ru', searchMode: "raw" },
        { query: "devops terraform lang:ru", searchMode: "raw" },
      ],
    ]);
    expect(result.queryStats.map((stat) => stat.query)).toEqual([
      "screen recording",
      "devops terraform",
    ]);
  });
});
