import { afterEach, describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";

const mocks = vi.hoisted(() => ({
  callJevDecisions: vi.fn(),
  qualifyProspectCore: vi.fn(),
}));

vi.mock("./jevClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./jevClient")>();
  return {
    ...actual,
    callJevDecisions: mocks.callJevDecisions,
  };
});

vi.mock("./qualificationCore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./qualificationCore")>();
  return {
    ...actual,
    qualifyProspectCore: mocks.qualifyProspectCore,
  };
});

import { evaluateQualificationWithExternalArticles } from "./qualificationEvaluationCore";

const targetingSpec: WorkspaceTargetingSpec = {
  version: 1,
  summary: "Hire senior cloud security engineers.",
  criteria: [
    {
      id: "cloud_role",
      label: "Cloud security role",
      description: "Hands-on cloud security engineering experience.",
      kind: "required",
      category: "profile_fit",
      evidence: "either",
      weight: 5,
      terms: ["cloud security"],
    },
    {
      id: "open_to_new_role",
      label: "Open to new role",
      description: "Prefer candidates open to new opportunities.",
      kind: "preferred",
      category: "intent",
      evidence: "either",
      weight: 2,
      terms: ["open to work"],
    },
  ],
  searchHints: {
    entities: [],
    activityPhrases: [],
    roleTitles: [],
    locations: [],
    industries: [],
    companyNames: [],
    languageCodes: [],
    exclusionTerms: [],
  },
};

const baseProspect = {
  _id: "prospect_1" as Id<"prospects">,
  workspaceId: "workspace_1" as Id<"workspaces">,
  userId: "user_1" as Id<"users">,
  platform: "linkedin" as const,
  discoverySource: "search_people",
  qualificationStatus: "pending" as const,
  origin: "search",
  linkedinUsername: "candidate",
  linkedinUserUrn: "ACo123",
  data: { username: "candidate", urn: "ACo123" },
  evidencePosts: [],
} as unknown as Doc<"prospects">;

const fetchedProfile = {
  id: 123,
  urn: "ACo123",
  username: "candidate",
  firstName: "Alex",
  lastName: "Smith",
  headline: "Retail Store Manager",
  summary:
    "Managing retail store operations, staffing schedules, and inventory.",
  position: [
    {
      title: "Store Manager",
      companyName: "Retail Co",
      description: "Managed 12 associates and weekly inventory.",
      start: { year: 2021, month: 3 },
    },
  ],
};

function makeCtx(prospectOverrides: Partial<Doc<"prospects">> = {}) {
  const prospect = { ...baseProspect, ...prospectOverrides };
  const workspace = {
    _id: "workspace_1" as Id<"workspaces">,
    userId: "user_1" as Id<"users">,
    description: "Hire senior cloud security engineers.",
    icps: [],
    targetingSpec,
  };
  const runQuery = vi.fn().mockImplementation(async (_ref, _args) => {
    // First call is getProspectInternal; second call is workspaces.getById.
    return runQuery.mock.calls.length === 1 ? prospect : workspace;
  });
  const runAction = vi.fn().mockImplementation(async (_ref, args) => {
    if ("includeContactInfo" in args) {
      return { success: true, profile: fetchedProfile };
    }
    return {
      posts: [
        {
          urn: "urn:li:activity:7501008973442039808",
          text: "Excited about our store opening!",
          author: { urn: "ACo123" },
        },
      ],
    };
  });
  const runMutation = vi.fn().mockResolvedValue("shadow_event_1");
  return {
    ctx: { runQuery, runAction, runMutation } as unknown as ActionCtx,
    runAction,
    runMutation,
  };
}

function makeJevResponse(posMass: number) {
  return {
    response: {
      id: "jev_1",
      model: "typesafe/jev-1.16",
      provider: "openrouter",
      answers: {
        criterion_cloud_role: {
          type: "choice" as const,
          choice: posMass <= 0.05 ? "unknown" : "matched",
          confidence: posMass <= 0.05 ? 0.96 : 0.95,
          probabilities:
            posMass <= 0.05
              ? {
                  matched: 0,
                  partial: posMass,
                  not_matched: 0.04,
                  unknown: 0.96 - posMass,
                }
              : {
                  matched: 0.95,
                  partial: 0.03,
                  not_matched: 0.01,
                  unknown: 0.01,
                },
        },
        criterion_open_to_new_role: {
          type: "choice" as const,
          choice: "unknown",
          confidence: 0.9,
          probabilities: {
            matched: 0,
            partial: 0.05,
            not_matched: 0.05,
            unknown: 0.9,
          },
        },
        goal_assessment: {
          type: "choice" as const,
          choice: "compatible",
          confidence: 0.9,
          probabilities: { compatible: 0.9, unknown: 0.1, contradicted: 0 },
        },
        likely_bot: { type: "noul" as const, noul: 0.01 },
        support_0: { type: "noul" as const, noul: 0.5 },
      },
      usage: { cost: 0.00015, inputTokens: 800, outputTokens: 0 },
    },
    latencyMs: 250,
    attempts: 1,
  };
}

const fullQualificationResult = {
  qualified: false,
  score: 40,
  scoreBreakdown: {
    profileFit: 10,
    signalQuality: 10,
    intentStrength: 10,
    recency: 10,
    total: 40,
  },
  criterionResults: [],
  status: "disqualified" as const,
  matchedKeywords: [],
  evidenceCount: 0,
  qualificationSources: [],
  qualificationVerification: {
    version: 1,
    status: "validated" as const,
    validatedAt: 1,
    candidateSourceCount: 1,
    supportedSourceCount: 0,
    discoveryQueries: [],
  },
  authenticity: { isLikelyBot: false, flags: [] },
  reasoning: "Full LLM verdict.",
};

describe("full-profile Jev gate before user.posts", () => {
  const originalMode = process.env.JEV_PREFILTER_MODE;

  afterEach(() => {
    if (originalMode === undefined) {
      delete process.env.JEV_PREFILTER_MODE;
    } else {
      process.env.JEV_PREFILTER_MODE = originalMode;
    }
    mocks.callJevDecisions.mockReset();
    mocks.qualifyProspectCore.mockReset();
  });

  test("skips getProfilePostsInternal and qualifyProspectCore when full-profile Jev kills in enforce mode", async () => {
    process.env.JEV_PREFILTER_MODE = "enforce";
    mocks.callJevDecisions.mockResolvedValueOnce(makeJevResponse(0.01));
    const mock = makeCtx();

    const result = await evaluateQualificationWithExternalArticles(mock.ctx, {
      workspaceId: "workspace_1" as Id<"workspaces">,
      prospectId: "prospect_1" as Id<"prospects">,
      platform: "linkedin",
      evidencePosts: [],
      discoveryQueries: ["cloud security"],
      totalKeywords: 1,
      profileData: baseProspect.data as Record<string, unknown>,
      targetingSpec,
      allowFullProfilePrefilter: true,
    });

    expect(result.qualified).toBe(false);
    expect(result.score).toBe(0);
    expect(result.status).toBe("disqualified");
    expect(result.matchedKeywords).toEqual([]);
    expect(result.qualificationVerification.discoveryQueries).toEqual([
      "cloud security",
    ]);
    // Only getProfile was called; getProfilePostsInternal was skipped.
    expect(mock.runAction).toHaveBeenCalledTimes(1);
    expect(mock.runAction.mock.calls[0][1]).toMatchObject({
      includeContactInfo: false,
    });
    expect(mocks.qualifyProspectCore).not.toHaveBeenCalled();

    const saveCall = mock.runMutation.mock.calls.find(
      (call) => call[1] && "markPostsFetched" in call[1]
    );
    expect(saveCall?.[1]).toMatchObject({
      markPostsFetched: false,
      evidencePosts: [],
    });
  });

  test("fetches posts and runs full LLM qualification when full-profile Jev passes", async () => {
    process.env.JEV_PREFILTER_MODE = "enforce";
    mocks.callJevDecisions.mockResolvedValueOnce(makeJevResponse(0.95));
    mocks.qualifyProspectCore.mockResolvedValueOnce(fullQualificationResult);
    const mock = makeCtx();

    const result = await evaluateQualificationWithExternalArticles(mock.ctx, {
      workspaceId: "workspace_1" as Id<"workspaces">,
      prospectId: "prospect_1" as Id<"prospects">,
      platform: "linkedin",
      evidencePosts: [],
      discoveryQueries: ["cloud security"],
      totalKeywords: 1,
      profileData: baseProspect.data as Record<string, unknown>,
      targetingSpec,
      allowFullProfilePrefilter: true,
    });

    expect(result.score).toBe(40);
    expect(mock.runAction).toHaveBeenCalledTimes(2);
    expect(mock.runAction.mock.calls[1][1]).toMatchObject({
      urn: "ACo123",
      maxPosts: 10,
    });
    expect(mocks.qualifyProspectCore).toHaveBeenCalledTimes(1);

    const saveCall = mock.runMutation.mock.calls.find(
      (call) => call[1] && "profileData" in call[1]
    );
    expect(saveCall?.[1].markPostsFetched).toBeUndefined();
  });

  test.each([
    {
      label: "setup_preview origin",
      mode: "enforce",
      allow: true,
      origin: "setup_preview",
    },
    {
      label: "audit (allowFullProfilePrefilter=false)",
      mode: "enforce",
      allow: false,
      origin: "search",
    },
    { label: "shadow mode", mode: "shadow", allow: true, origin: "search" },
    {
      label: "Jev error fallback",
      mode: "enforce",
      allow: true,
      origin: "search",
      jevError: true,
    },
  ])(
    "falls through to posts and full LLM on %s",
    async ({ mode, allow, origin, jevError }) => {
      process.env.JEV_PREFILTER_MODE = mode;
      if (jevError) {
        mocks.callJevDecisions.mockRejectedValueOnce(new Error("Jev timeout"));
      } else {
        mocks.callJevDecisions.mockResolvedValueOnce(makeJevResponse(0.01));
      }
      mocks.qualifyProspectCore.mockResolvedValueOnce(fullQualificationResult);
      const mock = makeCtx({ origin } as Partial<Doc<"prospects">>);

      const result = await evaluateQualificationWithExternalArticles(mock.ctx, {
        workspaceId: "workspace_1" as Id<"workspaces">,
        prospectId: "prospect_1" as Id<"prospects">,
        platform: "linkedin",
        evidencePosts: [],
        discoveryQueries: ["cloud security"],
        totalKeywords: 1,
        profileData: baseProspect.data as Record<string, unknown>,
        targetingSpec,
        allowFullProfilePrefilter: allow,
      });

      expect(result.score).toBe(40);
      expect(mock.runAction).toHaveBeenCalledTimes(2);
      expect(mocks.qualifyProspectCore).toHaveBeenCalledTimes(1);
    }
  );

  test("skips full-profile Jev gate when usable prospect-authored posts already exist", async () => {
    process.env.JEV_PREFILTER_MODE = "enforce";
    mocks.qualifyProspectCore.mockResolvedValueOnce(fullQualificationResult);
    const mock = makeCtx({
      evidencePosts: [
        {
          id: "urn:li:activity:7501008973442039808",
          url: "https://www.linkedin.com/feed/update/urn:li:activity:7501008973442039808",
          text: "Deploying AWS cloud security guardrails.",
          author: { urn: "ACo123" },
        },
      ],
    } as Partial<Doc<"prospects">>);

    const result = await evaluateQualificationWithExternalArticles(mock.ctx, {
      workspaceId: "workspace_1" as Id<"workspaces">,
      prospectId: "prospect_1" as Id<"prospects">,
      platform: "linkedin",
      evidencePosts: [],
      discoveryQueries: ["cloud security"],
      totalKeywords: 1,
      profileData: baseProspect.data as Record<string, unknown>,
      targetingSpec,
      allowFullProfilePrefilter: true,
    });

    expect(result.score).toBe(40);
    expect(mocks.callJevDecisions).not.toHaveBeenCalled();
    expect(mock.runAction).toHaveBeenCalledTimes(2);
    expect(mocks.qualifyProspectCore).toHaveBeenCalledTimes(1);
  });
});
