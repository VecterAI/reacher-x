/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { api, internal } from "./_generated/api";
import { buildProspectSummaryRecord } from "./lib/readModelHelpers";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

const { workflowCapture } = vi.hoisted(() => ({
  workflowCapture: {
    handler: undefined as
      | ((step: unknown, args: unknown) => Promise<unknown>)
      | undefined,
  },
}));

vi.mock("./lib/workflow", () => ({
  workflow: {
    define: (definition: { handler: typeof workflowCapture.handler }) => {
      workflowCapture.handler = definition.handler;
      return {};
    },
    start: vi.fn(async () => "mock-wf-id"),
    cancel: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ type: "completed" })),
  },
}));

import "./workflows/prospecting";

function makeTargetingSpec(platformScope?: {
  platforms: ("twitter" | "linkedin")[];
  fallbackPolicy: "strict" | "allow_fallback";
  source: "prompt" | "user_override" | "default";
}) {
  return {
    version: 1 as const,
    summary: "Find tech founders",
    criteria: [
      {
        id: "founder",
        label: "Tech founder",
        description: "The person is a tech founder.",
        kind: "required" as const,
        category: "profile_fit" as const,
        evidence: "either" as const,
        weight: 5,
        terms: ["founder", "cto"],
      },
    ],
    searchHints: {
      entities: [],
      activityPhrases: ["building startup"],
      roleTitles: ["Founder"],
      locations: [],
      industries: ["Software"],
      companyNames: [],
      languageCodes: [],
      exclusionTerms: [],
    },
    ...(platformScope ? { platformScope } : {}),
  };
}

function createMockWorkflowStep(args: {
  workspace: Record<string, unknown>;
  twitterCircuitUsable?: boolean;
  linkedinCircuitUsable?: boolean;
}) {
  const calls: Array<{
    kind: "query" | "action" | "mutation";
    name: string;
    args: Record<string, unknown>;
  }> = [];
  const counts = {
    twitterQueueQueries: 0,
    linkedinQueueQueries: 0,
    twitterCircuitChecks: 0,
    linkedinCircuitChecks: 0,
    twitterProviderCalls: 0,
    linkedinProviderCalls: 0,
    seedPromotionCalls: 0,
  };

  const step = {
    workflowId: "wf-platform-scope-test",
    runQuery: vi.fn(async (ref, queryArgs: Record<string, unknown>) => {
      const name = getFunctionName(ref);
      calls.push({ kind: "query", name, args: queryArgs });
      if (name === "workflows/prospecting:checkProspectLimitInternal") {
        return { limitReached: false, currentCount: 0, limit: 100 };
      }
      if (name === "workspaces:getById") {
        return args.workspace;
      }
      if (name === "workflows/prospecting:getDiscoveryConfigurationInternal") {
        return { configured: true };
      }
      if (name === "keywords:getPrioritizedTwitterQueries") {
        counts.twitterQueueQueries += 1;
        return [{ id: "kw_x", value: "building in public", searchMode: "raw" }];
      }
      if (name === "keywords:getPrioritizedLinkedInQueries") {
        counts.linkedinQueueQueries += 1;
        return [
          { id: "kw_li", value: "tech founder", discoveryStage: "strict" },
        ];
      }
      if (
        name === "providerReliability:checkProviderCircuitUsabilityInternal"
      ) {
        if (queryArgs.platform === "twitter") {
          counts.twitterCircuitChecks += 1;
          return {
            usable: args.twitterCircuitUsable ?? true,
            reason:
              args.twitterCircuitUsable === false ? "rate_limit" : undefined,
          };
        }
        if (queryArgs.platform === "linkedin") {
          counts.linkedinCircuitChecks += 1;
          return {
            usable: args.linkedinCircuitUsable ?? true,
            reason:
              args.linkedinCircuitUsable === false ? "rate_limit" : undefined,
          };
        }
      }
      return null;
    }),
    runAction: vi.fn(async (ref, actionArgs: Record<string, unknown>) => {
      const name = getFunctionName(ref);
      calls.push({ kind: "action", name, args: actionArgs });
      if (name === "agents/internal:generateProspectingKeywordsAction") {
        return { success: true, prospectingKeywords: ["tech founder"] };
      }
      if (name === "agents/internal:convertToSocialQueriesAction") {
        return {
          success: true,
          socialQueries: ["building in public"],
          queryMetadata: [
            {
              query: "building in public",
              platformTargets: actionArgs.platforms,
            },
          ],
        };
      }
      if (name === "memory:screenDiscoveryQueryCandidatesInternal") {
        return {
          accepted: [{ rawValue: "building in public" }],
          counts: { exactDuplicates: 0, semanticDuplicates: 0 },
        };
      }
      if (name === "workflows/prospecting:searchTwitterInternal") {
        counts.twitterProviderCalls += 1;
        return {
          saved: 3,
          queryStats: [],
          posts: [{ id: "tweet_1", text: "shipping" }],
          matchedQueriesByPostId: { tweet_1: ["building in public"] },
        };
      }
      if (name === "workflows/prospecting:searchLinkedInInternal") {
        counts.linkedinProviderCalls += 1;
        return {
          success: true,
          saved: 4,
          postQueryStats: [],
          peopleQueryStats: [],
        };
      }
      if (name === "xConversationDiscovery:promoteConversationSeedsInternal") {
        counts.seedPromotionCalls += 1;
        return { createdOrUpdated: 1, seedIds: [] };
      }
      return {};
    }),
    runMutation: vi.fn(async (ref, mutationArgs: Record<string, unknown>) => {
      const name = getFunctionName(ref);
      calls.push({ kind: "mutation", name, args: mutationArgs });
      return null;
    }),
  };

  return { step, calls, counts };
}

describe("prospectingWorkflow platformScope execution gating", () => {
  const baseWorkspace = {
    _id: "ws_1",
    name: "Founders",
    description: "Find tech founders",
    improvedDescription: "Find tech founders",
    icps: [
      {
        title: "Founders",
        description: "Software founders",
        painPoints: ["distribution"],
        channels: ["twitter", "linkedin"],
        syntheticPosts: ["Building in public"],
      },
    ],
  };

  test("X-only workspace incurs ZERO LinkedIn queue, circuit, or provider calls even when LinkedIn circuit is open", async () => {
    const { step, calls, counts } = createMockWorkflowStep({
      workspace: {
        ...baseWorkspace,
        targetingSpec: makeTargetingSpec({
          platforms: ["twitter"],
          fallbackPolicy: "strict",
          source: "prompt",
        }),
      },
      twitterCircuitUsable: true,
      linkedinCircuitUsable: false,
    });

    const result = (await workflowCapture.handler!(step, {
      workspaceId: "ws_1",
    })) as Record<string, unknown>;

    const convertCall = calls.find(
      (c) => c.name === "agents/internal:convertToSocialQueriesAction"
    );
    expect(convertCall?.args.platforms).toEqual(["twitter"]);
    expect(counts.twitterProviderCalls).toBe(1);
    expect(counts.linkedinQueueQueries).toBe(0);
    expect(counts.linkedinCircuitChecks).toBe(0);
    expect(counts.linkedinProviderCalls).toBe(0);
    expect(counts.seedPromotionCalls).toBe(1);
    expect(result).toMatchObject({
      status: "completed",
      prospectsFound: 3,
      twitterSaved: 3,
      linkedinSaved: 0,
    });
    expect(result.failedPlatforms).toBeUndefined();
    const searchFailedSet = calls.some(
      (c) =>
        c.name === "workspaces:setOnboardingIssueStateInternal" &&
        c.args.statusCode === "search_failed"
    );
    expect(searchFailedSet).toBe(false);
  });

  test("LinkedIn-only workspace incurs ZERO X queue, circuit, provider, or seed-promotion calls even when X circuit is open", async () => {
    const { step, calls, counts } = createMockWorkflowStep({
      workspace: {
        ...baseWorkspace,
        targetingSpec: makeTargetingSpec({
          platforms: ["linkedin"],
          fallbackPolicy: "strict",
          source: "prompt",
        }),
      },
      twitterCircuitUsable: false,
      linkedinCircuitUsable: true,
    });

    const result = (await workflowCapture.handler!(step, {
      workspaceId: "ws_1",
    })) as Record<string, unknown>;

    const convertCall = calls.find(
      (c) => c.name === "agents/internal:convertToSocialQueriesAction"
    );
    expect(convertCall?.args.platforms).toEqual(["linkedin"]);
    expect(counts.twitterQueueQueries).toBe(0);
    expect(counts.twitterCircuitChecks).toBe(0);
    expect(counts.twitterProviderCalls).toBe(0);
    expect(counts.seedPromotionCalls).toBe(0);
    expect(counts.linkedinProviderCalls).toBe(1);
    expect(result).toMatchObject({
      status: "completed",
      prospectsFound: 4,
      twitterSaved: 0,
      linkedinSaved: 4,
    });
    expect(result.failedPlatforms).toBeUndefined();
  });

  test("legacy workspace without platformScope preserves dual-platform discovery", async () => {
    const { step, calls, counts } = createMockWorkflowStep({
      workspace: baseWorkspace,
      twitterCircuitUsable: true,
      linkedinCircuitUsable: true,
    });

    const result = (await workflowCapture.handler!(step, {
      workspaceId: "ws_1",
    })) as Record<string, unknown>;

    const convertCall = calls.find(
      (c) => c.name === "agents/internal:convertToSocialQueriesAction"
    );
    expect(convertCall?.args.platforms).toEqual(["twitter", "linkedin"]);
    expect(counts.twitterProviderCalls).toBe(1);
    expect(counts.linkedinProviderCalls).toBe(1);
    expect(result).toMatchObject({
      status: "completed",
      prospectsFound: 7,
      twitterSaved: 3,
      linkedinSaved: 4,
    });
  });

  test("enabled provider outage on X-only workspace reports search_failed for twitter only", async () => {
    const { step, counts } = createMockWorkflowStep({
      workspace: {
        ...baseWorkspace,
        targetingSpec: makeTargetingSpec({
          platforms: ["twitter"],
          fallbackPolicy: "allow_fallback",
          source: "prompt",
        }),
      },
      twitterCircuitUsable: false,
      linkedinCircuitUsable: true,
    });

    const result = (await workflowCapture.handler!(step, {
      workspaceId: "ws_1",
    })) as Record<string, unknown>;

    expect(counts.twitterProviderCalls).toBe(0);
    expect(counts.linkedinProviderCalls).toBe(0);
    expect(result).toMatchObject({
      status: "error",
      failedPlatforms: ["twitter"],
    });
  });
});

describe("Convex workspace platformScope mutations, auth, concurrency, and fallback", () => {
  async function seedUserAndWorkspace(
    t: ReturnType<typeof convexTest>,
    args: {
      subject: string;
      name: string;
      targetingSpec?: ReturnType<typeof makeTargetingSpec>;
      bootstrapCycleCount?: number;
      onboardingIssueSource?: "search" | "setup" | "system" | "workflow";
      onboardingIssueStatusCode?: "search_failed" | "workflow_failed";
    }
  ) {
    const now = Date.now();
    const userId = await t.run(async (ctx) =>
      ctx.db.insert("users", {
        workosUserId: args.subject,
        email: `${args.subject}@example.com`,
        firstName: args.subject,
      })
    );
    const workspaceId = await t.run(async (ctx) =>
      ctx.db.insert("workspaces", {
        userId,
        name: args.name,
        description: "Find tech founders",
        improvedDescription: "Find tech founders",
        isDefault: true,
        prospectingWorkflowStatus: "running",
        prospectingBootstrapStartedAt: now - 120_000,
        prospectingBootstrapCycleCount: args.bootstrapCycleCount ?? 0,
        onboardingIssueSource: args.onboardingIssueSource,
        onboardingIssueStatusCode: args.onboardingIssueStatusCode,
        targetingSpec: args.targetingSpec,
        updatedAt: now,
      })
    );
    return { userId, workspaceId };
  }

  test("enforces ownership authorization and non-empty platform validation", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedUserAndWorkspace(t, {
      subject: "owner_user",
      name: "Owner WS",
      targetingSpec: makeTargetingSpec(),
    });
    await seedUserAndWorkspace(t, {
      subject: "other_user",
      name: "Other WS",
      targetingSpec: makeTargetingSpec(),
    });

    const asOther = t.withIdentity({ subject: "other_user" });
    await expect(
      asOther.mutation(api.workspaces.updateWorkspaceDiscoveryPlatforms, {
        workspaceId: owner.workspaceId,
        platforms: ["twitter"],
      })
    ).rejects.toThrow(/not authorized/i);

    const asOwner = t.withIdentity({ subject: "owner_user" });
    await expect(
      asOwner.mutation(api.workspaces.updateWorkspaceDiscoveryPlatforms, {
        workspaceId: owner.workspaceId,
        platforms: [],
      })
    ).rejects.toThrow(/at least one discovery platform/i);
  });

  test("supports legacy workspace update without destructive migration and clears stale search issues", async () => {
    const t = convexTest(schema, modules);
    const { workspaceId } = await seedUserAndWorkspace(t, {
      subject: "legacy_user",
      name: "Legacy WS",
      targetingSpec: undefined,
      onboardingIssueSource: "search",
      onboardingIssueStatusCode: "search_failed",
    });

    const asLegacy = t.withIdentity({ subject: "legacy_user" });
    const res = await asLegacy.mutation(
      api.workspaces.updateWorkspaceDiscoveryPlatforms,
      {
        workspaceId,
        platforms: ["twitter"],
        fallbackPolicy: "strict",
      }
    );

    expect(res.platformScope).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "user_override",
    });

    const updated = await t.run(async (ctx) => ctx.db.get(workspaceId));
    expect(updated?.targetingSpec?.platformScope).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "user_override",
    });
    expect(updated?.onboardingIssueStatusCode).toBeUndefined();
  });

  test("defense-in-depth skips provider search when platformScope disables LinkedIn mid-flight", async () => {
    const t = convexTest(schema, modules);
    const { workspaceId } = await seedUserAndWorkspace(t, {
      subject: "midflight_user",
      name: "Midflight WS",
      targetingSpec: makeTargetingSpec({
        platforms: ["twitter"],
        fallbackPolicy: "strict",
        source: "user_override",
      }),
    });

    const result = await t.action(
      internal.workflows.prospecting.searchLinkedInInternal,
      {
        workspaceId,
        postQueries: ["tech founder"],
        peopleQueries: ["CTO"],
      }
    );
    expect(result).toEqual({
      success: true,
      saved: 0,
      postQueryStats: [],
      peopleQueryStats: [],
    });
  });

  test("concurrent workspaces evaluate circuits and fallback offers independently, unaffected by disconnected outreach accounts", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const wsX = await seedUserAndWorkspace(t, {
      subject: "concurrent_x",
      name: "X-only allow fallback",
      targetingSpec: makeTargetingSpec({
        platforms: ["twitter"],
        fallbackPolicy: "allow_fallback",
        source: "prompt",
      }),
      bootstrapCycleCount: 3,
    });
    const wsLi = await seedUserAndWorkspace(t, {
      subject: "concurrent_li",
      name: "LinkedIn-only strict",
      targetingSpec: makeTargetingSpec({
        platforms: ["linkedin"],
        fallbackPolicy: "strict",
        source: "prompt",
      }),
      bootstrapCycleCount: 3,
    });

    // Open LinkedIn circuit only; X circuit stays closed
    await t.run(async (ctx) => {
      await ctx.db.insert("providerCircuitStates", {
        provider: "treg",
        status: "open",
        consecutiveFailures: 3,
        retryAfterAt: now + 300_000,
        updatedAt: now,
      });
      await ctx.db.insert("providerCircuitStates", {
        provider: "linkdapi",
        status: "open",
        consecutiveFailures: 3,
        retryAfterAt: now + 300_000,
        updatedAt: now,
      });
      // Disconnecting LinkedIn outreach account does NOT alter wsLi discovery scope
      await ctx.db.insert("linkedinAccounts", {
        userId: wsLi.userId,
        accountId: "li_acc_1",
        status: "disconnected",
        updatedAt: now,
      });
    });

    const [schedX, schedLi] = await Promise.all([
      t.query(
        internal.workflows.prospecting.getProspectingSchedulingStateInternal,
        { workspaceId: wsX.workspaceId }
      ),
      t.query(
        internal.workflows.prospecting.getProspectingSchedulingStateInternal,
        { workspaceId: wsLi.workspaceId }
      ),
    ]);

    // X-only workspace ignores LinkedIn circuit outage
    expect(schedX?.providerRetryAfterAt).toBeUndefined();
    // LinkedIn-only workspace sees LinkedIn circuit outage
    expect(schedLi?.providerRetryAfterAt).toBe(now + 300_000);

    const asX = t.withIdentity({ subject: "concurrent_x" });
    const asLi = t.withIdentity({ subject: "concurrent_li" });

    const [statusX, statusLi] = await Promise.all([
      asX.query(api.workspaces.getWorkspaceDiscoveryScopeStatus, {
        workspaceId: wsX.workspaceId,
      }),
      asLi.query(api.workspaces.getWorkspaceDiscoveryScopeStatus, {
        workspaceId: wsLi.workspaceId,
      }),
    ]);

    // allow_fallback after 3 cycles with 0 matches surfaces opt-in fallback offer
    expect(statusX?.fallbackOffer).toEqual({
      primaryPlatform: "twitter",
      suggestedPlatform: "linkedin",
      reason: "low_matches",
    });
    // strict policy NEVER offers fallback even when its provider circuit is open
    expect(statusLi?.platformScope.platforms).toEqual(["linkedin"]);
    expect(statusLi?.connectedAccounts.linkedinConnected).toBe(false);
    expect(statusLi?.fallbackOffer).toBeNull();

    // Dismissing hides the offer cleanly
    await asX.mutation(api.workspaces.dismissPlatformFallbackOffer, {
      workspaceId: wsX.workspaceId,
    });
    const afterDismiss = await asX.query(
      api.workspaces.getWorkspaceDiscoveryScopeStatus,
      { workspaceId: wsX.workspaceId }
    );
    expect(afterDismiss?.fallbackOffer).toBeNull();
  });

  test("setup session platform override persists with source=user_override and enforces ownership", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const userId = await t.run(async (ctx) =>
      ctx.db.insert("users", {
        workosUserId: "setup_owner",
        email: "setup_owner@example.com",
      })
    );
    await t.run(async (ctx) =>
      ctx.db.insert("users", {
        workosUserId: "setup_other",
        email: "setup_other@example.com",
      })
    );
    const sessionId = await t.run(async (ctx) =>
      ctx.db.insert("workspaceSetupSessions", {
        userId,
        mode: "new_workspace",
        status: "awaiting_icp_confirmation",
        useCaseKey: "customer_prospecting",
        draftOrdinal: 1,
        setupThreadId: "thread_setup_290",
        generationRevision: 1,
        targetingSpec: makeTargetingSpec(),
        statusUpdatedAt: now,
        lastActiveAt: now,
      })
    );

    const asOther = t.withIdentity({ subject: "setup_other" });
    await expect(
      asOther.mutation(api.setupSessions.updateSetupSessionPlatformScope, {
        sessionId,
        platforms: ["twitter"],
      })
    ).rejects.toThrow(/not found|not authorized/i);

    const asOwner = t.withIdentity({ subject: "setup_owner" });
    const updated = await asOwner.mutation(
      api.setupSessions.updateSetupSessionPlatformScope,
      {
        sessionId,
        platforms: ["twitter"],
        fallbackPolicy: "strict",
      }
    );
    expect(updated.platformScope).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "user_override",
    });

    const doc = await t.run(async (ctx) => ctx.db.get(sessionId));
    expect(doc?.targetingSpec?.platformScope).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "user_override",
    });
  });

  test("stale ready leads on disabled platform do not hide fallback offer, and toggling discovery never alters connected outreach accounts", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const { userId, workspaceId } = await seedUserAndWorkspace(t, {
      subject: "adversarial_scope_user",
      name: "Switched to X",
      targetingSpec: makeTargetingSpec({
        platforms: ["twitter"],
        fallbackPolicy: "allow_fallback",
        source: "user_override",
      }),
      bootstrapCycleCount: 3,
    });

    // Seed 5 ready LinkedIn prospects from BEFORE the user switched to X-only,
    // plus active connected X and LinkedIn outreach accounts.
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i += 1) {
        const prospectId = await ctx.db.insert("prospects", {
          workspaceId,
          userId,
          platform: "linkedin",
          origin: "workspace_discovery",
          externalId: `li_old_${i}`,
          data: {},
          displayName: `Old LinkedIn Lead ${i}`,
          qualificationStatus: "qualified",
          qualificationScore: 85,
          enrichmentStatus: "enriched",
          status: "new",
          updatedAt: now,
        });
        const prospectDoc = (await ctx.db.get(prospectId))!;
        await ctx.db.insert("prospectSummaries", {
          ...buildProspectSummaryRecord(prospectDoc),
          readyQualifiedEnriched: true,
          actionableReady: true,
        });
      }
      await ctx.db.insert("xAccounts", {
        userId,
        xUserId: "x_outreach_1",
        username: "founder_x",
        status: "connected",
        accessToken: "test_token",
        expiresAt: now + 3_600_000,
        grantedScopes: ["tweet.read", "dm.write"],
        tokenType: "bearer",
        updatedAt: now,
      });
      await ctx.db.insert("linkedinAccounts", {
        userId,
        accountId: "li_outreach_1",
        status: "connected",
        updatedAt: now,
      });
    });

    const asUser = t.withIdentity({ subject: "adversarial_scope_user" });
    // Even with 5 ready LinkedIn prospects, X has 0 ready matches so fallback offer MUST surface
    const status = await asUser.query(
      api.workspaces.getWorkspaceDiscoveryScopeStatus,
      { workspaceId }
    );
    expect(status?.fallbackOffer).toEqual({
      primaryPlatform: "twitter",
      suggestedPlatform: "linkedin",
      reason: "low_matches",
    });

    // Toggling discovery to LinkedIn-only must NOT disconnect or mutate connected outreach accounts
    await asUser.mutation(api.workspaces.updateWorkspaceDiscoveryPlatforms, {
      workspaceId,
      platforms: ["linkedin"],
      fallbackPolicy: "strict",
    });
    const [xAcc, liAcc] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db
          .query("xAccounts")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .first(),
        ctx.db
          .query("linkedinAccounts")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .first(),
      ])
    );
    expect(xAcc?.status).toBe("connected");
    expect(liAcc?.status).toBe("connected");
  });
});
