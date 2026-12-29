import { describe, expect, test } from "vitest";
import {
  buildFastOneShotSocialQueryPrompt,
  buildJevQueryFilterRequest,
  deriveSeedKeywordsFromQueryPool,
  FAST_QUERY_FINAL_LIMIT_PER_GROUP,
  FAST_QUERY_POOL_LIMIT_PER_GROUP,
  isFastSocialQueryGenEnabled,
  selectTopQueriesWithJevScores,
  type FastSocialQueryPool,
} from "./fastSocialQueryGenCore";
import { buildLegacyWorkspaceTargetingSpec } from "./targetingSpecCore";

const baseSpec = buildLegacyWorkspaceTargetingSpec({
  description: "Find creative directors evaluating AI video tools",
  profiles: [],
});

const specWithEntities = {
  ...baseSpec,
  searchHints: {
    ...baseSpec.searchHints,
    entities: ["Midjourney", "OpenArt", "ImagineArt"],
    roleTitles: ["Creative Director", "VP of Brand"],
  },
};

const samplePool: FastSocialQueryPool = {
  twitterQueries: [
    {
      query: "evaluating creative tools",
      stage: "strict",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "creative tools",
      searchMode: "raw",
    },
    {
      query: "creative workspace",
      stage: "balanced",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "creative workspace",
      searchMode: "raw",
    },
    {
      query: "marketing tool selection",
      stage: "strict",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "tool selection",
      searchMode: "raw",
    },
    {
      query: "brand asset chaos",
      stage: "balanced",
      criterionIds: ["current_relevant_signal"],
      sourceKeyword: "asset chaos",
      searchMode: "raw",
    },
    {
      query: "ai video stack",
      stage: "balanced",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "ai video stack",
      searchMode: "raw",
    },
    {
      query: "switching image generators",
      stage: "strict",
      criterionIds: ["current_relevant_signal"],
      sourceKeyword: "image generators",
      searchMode: "raw",
    },
    {
      query: "Midjourney",
      stage: "broad",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "Midjourney",
      searchMode: "exact",
    },
  ],
  linkedinPostQueries: [
    {
      query: "creative production at scale",
      stage: "strict",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "creative production",
    },
    {
      query: "visual content review",
      stage: "balanced",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "content review",
    },
    {
      query: "brand consistency workflows",
      stage: "balanced",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "brand consistency",
    },
    {
      query: "creative ops tooling",
      stage: "strict",
      criterionIds: ["current_relevant_signal"],
      sourceKeyword: "creative ops",
    },
    {
      query: "enterprise asset pipeline",
      stage: "balanced",
      criterionIds: ["workspace_intent"],
      sourceKeyword: "asset pipeline",
    },
    {
      query: "design team scaling",
      stage: "broad",
      criterionIds: ["profile_alignment"],
      sourceKeyword: "design scaling",
    },
  ],
  linkedinPeopleQueries: [
    {
      query: "Creative Director",
      stage: "strict",
      criterionIds: ["profile_alignment"],
      sourceKeyword: "Creative Director",
    },
    {
      query: "VP of Brand",
      stage: "strict",
      criterionIds: ["profile_alignment"],
      sourceKeyword: "VP of Brand",
    },
  ],
  reasoning: "Sample candidate pool for unit tests.",
};

describe("isFastSocialQueryGenEnabled", () => {
  test("defaults to false and accepts only trimmed true or 1", () => {
    expect(isFastSocialQueryGenEnabled(undefined)).toBe(false);
    expect(isFastSocialQueryGenEnabled("")).toBe(false);
    expect(isFastSocialQueryGenEnabled("   ")).toBe(false);
    expect(isFastSocialQueryGenEnabled("false")).toBe(false);
    expect(isFastSocialQueryGenEnabled("0")).toBe(false);
    expect(isFastSocialQueryGenEnabled("yes")).toBe(false);
    expect(isFastSocialQueryGenEnabled("true")).toBe(true);
    expect(isFastSocialQueryGenEnabled(" TRUE ")).toBe(true);
    expect(isFastSocialQueryGenEnabled("1")).toBe(true);
    expect(isFastSocialQueryGenEnabled(" 1\n")).toBe(true);
  });
});

describe("buildFastOneShotSocialQueryPrompt", () => {
  test("encodes all three retrieval rules and active surface gating", () => {
    const { system, prompt } = buildFastOneShotSocialQueryPrompt({
      useCaseKey: "customer_prospecting",
      syntheticPosts: ["We are comparing AI video tools for our brand team."],
      businessContext: "Creative AI workspace for enterprise marketing teams",
      targetingSpec: specWithEntities,
      includeTwitter: true,
      includeLinkedInPosts: true,
      includeLinkedInPeople: false,
    });

    expect(system).toContain("No cross-surface mirroring");
    expect(system).toContain('searchMode: "raw"');
    expect(system).toContain("Clean dynamic named-entity anchor");
    expect(system).toContain(`up to ${FAST_QUERY_POOL_LIMIT_PER_GROUP}`);
    expect(prompt).toContain("Midjourney");
    expect(prompt).toContain("OpenArt");
    expect(prompt).toContain("DISABLED, return []");
    expect(prompt).toContain("distinct from Twitter queries");
  });
});

describe("buildJevQueryFilterRequest and selectTopQueriesWithJevScores", () => {
  test("builds one parallel score request across active surfaces only", () => {
    const built = buildJevQueryFilterRequest({
      workspaceName: "ImagineArt",
      useCaseKey: "customer_prospecting",
      syntheticPosts: ["Comparing AI video tools"],
      businessContext: "Enterprise creative platform",
      targetingSpec: specWithEntities,
      pool: samplePool,
      includeTwitter: true,
      includeLinkedInPosts: true,
      includeLinkedInPeople: false,
    });

    expect(built.questionCount).toBe(
      samplePool.twitterQueries.length + samplePool.linkedinPostQueries.length
    );
    expect(built.request.questions["twitter_post_0"]?.type).toBe("score");
    expect(built.request.questions["linkedin_post_0"]?.type).toBe("score");
    expect(built.request.questions["linkedin_people_0"]).toBeUndefined();
    expect(built.candidatesByQuestionId["twitter_post_6"]).toEqual({
      groupKey: "twitterQueries",
      index: 6,
    });
  });

  test("ranks by Jev score, caps at 5, promotes pool entity, and appends anchor when absent", () => {
    const built = buildJevQueryFilterRequest({
      workspaceName: "ImagineArt",
      useCaseKey: "customer_prospecting",
      syntheticPosts: ["Comparing AI video tools"],
      businessContext: "Enterprise creative platform",
      targetingSpec: specWithEntities,
      pool: samplePool,
      includeTwitter: true,
      includeLinkedInPosts: true,
      includeLinkedInPeople: true,
    });

    const answers = {
      twitter_post_0: { type: "score" as const, score: 3.9, confidence: 0.8 },
      twitter_post_1: { type: "score" as const, score: 3.5, confidence: 0.7 },
      twitter_post_2: { type: "score" as const, score: 1.2, confidence: 0.9 },
      twitter_post_3: { type: "score" as const, score: 3.1, confidence: 0.6 },
      twitter_post_4: { type: "score" as const, score: 3.3, confidence: 0.7 },
      twitter_post_5: { type: "score" as const, score: 3.4, confidence: 0.75 },
      // Midjourney is scored lower than the top 5 and must be promoted by entity guard.
      twitter_post_6: { type: "score" as const, score: 2.0, confidence: 0.5 },
      linkedin_post_0: { type: "score" as const, score: 3.8, confidence: 0.8 },
      linkedin_post_1: { type: "score" as const, score: 3.4, confidence: 0.7 },
      linkedin_post_2: { type: "score" as const, score: 3.2, confidence: 0.6 },
      linkedin_post_3: { type: "score" as const, score: 3.6, confidence: 0.75 },
      linkedin_post_4: { type: "score" as const, score: 3.1, confidence: 0.65 },
      linkedin_post_5: { type: "score" as const, score: 2.9, confidence: 0.6 },
      linkedin_people_0: {
        type: "score" as const,
        score: 3.9,
        confidence: 0.9,
      },
      linkedin_people_1: {
        type: "score" as const,
        score: 3.5,
        confidence: 0.8,
      },
    };

    const result = selectTopQueriesWithJevScores({
      pool: samplePool,
      answers,
      candidatesByQuestionId: built.candidatesByQuestionId,
      targetingSpec: specWithEntities,
      includeTwitter: true,
      includeLinkedInPosts: true,
      includeLinkedInPeople: true,
    });

    expect(result.fallbackUsed).toBe(false);
    expect(result.selected.twitterQueries).toHaveLength(
      FAST_QUERY_FINAL_LIMIT_PER_GROUP
    );
    expect(
      result.selected.twitterQueries.map((item) => item.query)
    ).not.toContain("marketing tool selection");
    expect(result.selected.twitterQueries.map((item) => item.query)).toContain(
      "Midjourney"
    );
    expect(
      result.decisions.twitterQueries.find((d) => d.query === "Midjourney")
        ?.protectedEntity
    ).toBe(true);

    // LinkedIn posts had zero entity queries in the pool, so the first supplied entity is appended.
    expect(result.selected.linkedinPostQueries).toHaveLength(
      FAST_QUERY_FINAL_LIMIT_PER_GROUP
    );
    expect(
      result.selected.linkedinPostQueries.map((item) => item.query)
    ).toContain("Midjourney");
    expect(
      result.decisions.linkedinPostQueries.find((d) => d.appendedAnchor)?.query
    ).toBe("Midjourney");
    expect(
      result.selected.linkedinPeopleQueries.map((item) => item.query)
    ).toEqual(["Creative Director", "VP of Brand"]);
  });

  test("does not append anchors when targetingSpec entities are empty", () => {
    const emptyEntitiesSpec = {
      ...baseSpec,
      searchHints: { ...baseSpec.searchHints, entities: [] },
    };
    const result = selectTopQueriesWithJevScores({
      pool: {
        ...samplePool,
        twitterQueries: samplePool.twitterQueries.slice(0, 6),
      },
      answers: {},
      candidatesByQuestionId: {},
      targetingSpec: emptyEntitiesSpec,
      includeTwitter: true,
      includeLinkedInPosts: true,
      includeLinkedInPeople: false,
    });

    expect(result.fallbackUsed).toBe(true);
    expect(result.selected.twitterQueries).toHaveLength(5);
    expect(result.selected.linkedinPostQueries).toHaveLength(5);
    expect(result.selected.linkedinPeopleQueries).toHaveLength(0);
    expect(result.decisions.twitterQueries.some((d) => d.appendedAnchor)).toBe(
      false
    );
    expect(
      result.decisions.linkedinPostQueries.some((d) => d.appendedAnchor)
    ).toBe(false);
  });

  test("deriveSeedKeywordsFromQueryPool deduplicates sourceKeywords and falls back to query text", () => {
    const seeds = deriveSeedKeywordsFromQueryPool({
      ...samplePool,
      twitterQueries: [
        {
          query: "first query",
          stage: "strict",
          criterionIds: [],
          sourceKeyword: "Shared Seed",
          searchMode: "raw",
        },
        {
          query: "second query",
          stage: "balanced",
          criterionIds: [],
          sourceKeyword: "shared seed",
          searchMode: "raw",
        },
        {
          query: "fallback seed",
          stage: "broad",
          criterionIds: [],
          searchMode: "raw",
        },
      ],
      linkedinPostQueries: [],
      linkedinPeopleQueries: [],
    });

    expect(seeds).toEqual(["Shared Seed", "fallback seed"]);
  });
});
