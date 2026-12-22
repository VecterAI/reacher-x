/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkflowCtx } from "@convex-dev/workflow";
import { getFunctionName } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { enrichLinkedInProspect } from "./workflows/enrichment";
import { fetchLinkedInPosts } from "./agents/outreach/tools/socialContextShared";
import type { ToolContext } from "./agents/outreach/tools/helpers";
import {
  convertToEvidencePosts,
  type EnrichmentResult,
} from "./lib/enrichmentCore";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function seedLinkedInProspect(
  t: ReturnType<typeof convexTest>,
  overrides: {
    workspaceDescription?: string;
    qualificationProfileData?: Record<string, unknown>;
    qualificationEvidenceFetchedAt?: number;
    enrichmentEvidenceFetchedAt?: number;
    evidencePosts?: Array<Record<string, unknown>>;
    email?: string;
    phone?: string;
    contactInfoFetchedAt?: number;
    linkedinUserUrn?: string;
    username?: string;
  } = {}
) {
  const now = getCurrentUTCTimestamp();
  const username = overrides.username ?? "ada-lovelace";
  const linkedinUserUrn = overrides.linkedinUserUrn ?? "ACoAABYrFkMBC7rsx_TEST";

  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "linkedin-credit-opt-user",
      email: "owner@example.test",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Creator Outreach",
      description:
        overrides.workspaceDescription ??
        "Product educators recording tutorials",
      isDefault: true,
      updatedAt: now,
    });
    const prospectId = await ctx.db.insert("prospects", {
      workspaceId,
      userId,
      platform: "linkedin",
      origin: "workspace_discovery",
      discoverySource: "search_people",
      externalId: linkedinUserUrn,
      linkedinUserUrn,
      socialProfiles: {
        linkedin: {
          username,
          url: `https://www.linkedin.com/in/${username}`,
          urn: linkedinUserUrn,
        },
      },
      data: {
        username,
        urn: linkedinUserUrn,
        firstName: "Ada",
        lastName: "Lovelace",
        headline: "Founder & Educator",
      },
      status: "new",
      qualificationStatus: "qualified",
      qualificationScore: 88,
      qualificationProfileData: overrides.qualificationProfileData,
      qualificationEvidenceFetchedAt: overrides.qualificationEvidenceFetchedAt,
      enrichmentEvidenceFetchedAt: overrides.enrichmentEvidenceFetchedAt,
      evidencePosts: overrides.evidencePosts,
      email: overrides.email,
      phone: overrides.phone,
      contactInfoFetchedAt: overrides.contactInfoFetchedAt,
      updatedAt: now,
    });
    return { userId, workspaceId, prospectId, username, linkedinUserUrn };
  });
}

function makeMockEnrichmentResult(enrichedAt: number): EnrichmentResult {
  return {
    prospectType: "individual",
    displayName: "Ada Lovelace",
    title: "Founder & Educator",
    briefIntro: "Building analytical engines and tutorials.",
    company: "Analytical Engines",
    painPoints: [],
    pipelineStage: "new",
    enrichedAt,
    enrichmentStatus: "enriched",
  };
}

describe("LinkedIn enrichment qualification evidence reuse", () => {
  test("skips live LinkedIn profile, recent-posts, and contact-info calls when qualification evidence is fresh", async () => {
    const t = convexTest(schema, modules);
    const now = getCurrentUTCTimestamp();
    const { workspaceId, prospectId } = await seedLinkedInProspect(t, {
      qualificationProfileData: {
        urn: "ACoAABYrFkMBC7rsx_TEST",
        username: "ada-lovelace",
        firstName: "Ada",
        lastName: "Lovelace",
        headline: "Founder & Educator",
        summary: "Building developer tutorials.",
        url: "https://www.linkedin.com/in/ada-lovelace",
      },
      qualificationEvidenceFetchedAt: now - 60 * 60 * 1000, // 1 hour ago
      evidencePosts: [
        {
          id: "urn:li:activity:7500000000000000001",
          text: "Recorded a new onboarding walkthrough today.",
          url: "https://www.linkedin.com/feed/update/urn:li:activity:7500000000000000001",
          platform: "linkedin",
        },
      ],
    });

    const workflowProspect = await t.query(
      internal.prospects.getProspectWorkflowDataInternal,
      { prospectId }
    );
    expect(workflowProspect?.isQualificationEvidenceFresh).toBe(true);

    const calledActions: Array<{
      name: string;
      args: Record<string, unknown>;
    }> = [];
    const calledMutations: Array<{
      name: string;
      args: Record<string, unknown>;
    }> = [];
    const mockStep = {
      runAction: vi.fn(async (ref: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(ref as never);
        calledActions.push({ name, args });
        if (name === "workflows/enrichment:runLinkedInEnrichmentCore") {
          return makeMockEnrichmentResult(now);
        }
        throw new Error(`Unexpected provider action call: ${name}`);
      }),
      runMutation: vi.fn(
        async (ref: unknown, args: Record<string, unknown>) => {
          const name = getFunctionName(ref as never);
          calledMutations.push({ name, args });
          throw new Error(`Unexpected mutation call: ${name}`);
        }
      ),
    } as unknown as WorkflowCtx;

    const qualificationEvidence = convertToEvidencePosts(
      (workflowProspect?.evidencePosts ?? []) as Array<Record<string, unknown>>,
      "linkedin"
    );

    const prepared = await enrichLinkedInProspect(mockStep, {
      prospect: workflowProspect as unknown as Record<string, unknown>,
      prospectData: workflowProspect?.data as Record<string, unknown>,
      qualificationEvidence,
      icps: [],
      workspace: { description: "Product educators recording tutorials" },
      workspaceId,
      workspaceName: "Creator Outreach",
      useCaseKey: "creator_outreach",
      workspaceDescription: "Product educators recording tutorials",
    });

    expect(calledActions.map((call) => call.name)).toEqual([
      "workflows/enrichment:runLinkedInEnrichmentCore",
    ]);
    expect(calledMutations).toEqual([]);
    expect(calledActions[0].args.contactInfo).toBeUndefined();
    expect(calledActions[0].args.useCaseKey).toBe("creator_outreach");
    expect(calledActions[0].args.workspaceDescription).toBe(
      "Product educators recording tutorials"
    );
    expect(calledActions[0].args.profile).toMatchObject({
      firstName: "Ada",
      headline: "Founder & Educator",
    });
    expect(prepared.evidencePosts).toHaveLength(1);
    expect(prepared.enrichmentEvidenceFetchedAt).toBeUndefined();
  });

  test("falls back to live profile and recent-posts reads (without includeContactInfo) when qualification evidence is stale or missing", async () => {
    const t = convexTest(schema, modules);
    const now = getCurrentUTCTimestamp();
    const { workspaceId, prospectId } = await seedLinkedInProspect(t, {
      qualificationProfileData: {
        urn: "ACoAABYrFkMBC7rsx_TEST",
        username: "ada-lovelace",
        firstName: "Ada",
      },
      qualificationEvidenceFetchedAt: now - 26 * 60 * 60 * 1000, // 26h old (stale)
      evidencePosts: [],
    });

    const workflowProspect = await t.query(
      internal.prospects.getProspectWorkflowDataInternal,
      { prospectId }
    );
    expect(workflowProspect?.isQualificationEvidenceFresh).toBe(false);

    const calledActions: Array<{
      name: string;
      args: Record<string, unknown>;
    }> = [];
    const mockStep = {
      runAction: vi.fn(async (ref: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(ref as never);
        calledActions.push({ name, args });
        if (name === "integrations/linkedin/getProfile:getProfile") {
          return {
            success: true,
            profile: {
              urn: "ACoAABYrFkMBC7rsx_TEST",
              username: "ada-lovelace",
              firstName: "Ada",
              lastName: "Lovelace",
              headline: "Updated Headline",
              summary: "Fresh summary",
              position: [],
            },
            contactInfo: undefined,
          };
        }
        if (
          name ===
          "integrations/linkedin/getProfilePosts:getProfilePostsInternal"
        ) {
          return {
            posts: [
              {
                urn: "urn:li:activity:7500000000000000002",
                text: "Live recent post",
                url: "https://www.linkedin.com/feed/update/urn:li:activity:7500000000000000002",
                postedAt: now - 1000,
              },
            ],
            nextCursor: null,
          };
        }
        if (name === "workflows/enrichment:runLinkedInEnrichmentCore") {
          return makeMockEnrichmentResult(now);
        }
        throw new Error(`Unexpected action call: ${name}`);
      }),
    } as unknown as WorkflowCtx;

    const prepared = await enrichLinkedInProspect(mockStep, {
      prospect: workflowProspect as unknown as Record<string, unknown>,
      prospectData: workflowProspect?.data as Record<string, unknown>,
      qualificationEvidence: [],
      icps: [],
      workspace: { description: "Product educators recording tutorials" },
      workspaceId,
      workspaceName: "Creator Outreach",
    });

    expect(calledActions.map((call) => call.name)).toEqual([
      "integrations/linkedin/getProfile:getProfile",
      "integrations/linkedin/getProfilePosts:getProfilePostsInternal",
      "workflows/enrichment:runLinkedInEnrichmentCore",
    ]);
    // Enrichment must NEVER pass includeContactInfo: true
    expect(calledActions[0].args.includeContactInfo).toBe(false);
    expect(prepared.evidencePosts).toHaveLength(1);
    expect(prepared.enrichmentEvidenceFetchedAt).toBe(now);
  });

  test("honors configurable LINKEDIN_EVIDENCE_FRESHNESS_HOURS window", async () => {
    vi.stubEnv("LINKEDIN_EVIDENCE_FRESHNESS_HOURS", "1");
    const t = convexTest(schema, modules);
    const now = getCurrentUTCTimestamp();
    const { prospectId } = await seedLinkedInProspect(t, {
      qualificationProfileData: {
        urn: "ACoAABYrFkMBC7rsx_TEST",
        username: "ada-lovelace",
      },
      qualificationEvidenceFetchedAt: now - 2 * 60 * 60 * 1000, // 2h ago > 1h window
      evidencePosts: [],
    });

    const workflowProspect = await t.query(
      internal.prospects.getProspectWorkflowDataInternal,
      { prospectId }
    );
    expect(workflowProspect?.isQualificationEvidenceFresh).toBe(false);
  });

  test("enrichment finance keyword search passes configured maxCalls for finance-targeting workspaces and skips when already satisfied", async () => {
    vi.stubEnv("LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS", "2");
    const t = convexTest(schema, modules);
    const now = getCurrentUTCTimestamp();
    const { workspaceId, prospectId } = await seedLinkedInProspect(t, {
      workspaceDescription: "Founders who raised Series A or crossed $1M ARR",
      qualificationProfileData: {
        urn: "ACoAABYrFkMBC7rsx_TEST",
        username: "ada-lovelace",
        firstName: "Ada",
      },
      qualificationEvidenceFetchedAt: now - 30 * 60 * 1000,
      evidencePosts: [
        {
          id: "urn:li:activity:7500000000000000003",
          text: "Hiring a founding engineer.",
          platform: "linkedin",
        },
      ],
    });

    const workflowProspect = await t.query(
      internal.prospects.getProspectWorkflowDataInternal,
      { prospectId }
    );
    expect(workflowProspect?.financeKeywordSearchMaxCalls).toBe(2);

    const startArgsCaptured: Array<Record<string, unknown>> = [];
    const mockStep = {
      sleep: vi.fn(async () => null),
      runMutation: vi.fn(
        async (_ref: unknown, args: Record<string, unknown>) => {
          startArgsCaptured.push(args);
          return { runId: "run-1" };
        }
      ),
      runQuery: vi.fn(async () => ({
        status: "succeeded",
        returnValue: {
          success: true,
          outcome: "found",
          posts: [
            {
              urn: "urn:li:activity:7500000000000000009",
              postID: "7500000000000000009",
              text: "We hit $1.5M ARR this month!",
            },
          ],
          matchedKeywords: ["ARR"],
        },
      })),
      runAction: vi.fn(async (ref: unknown) => {
        const name = getFunctionName(ref as never);
        if (name === "workflows/enrichment:runLinkedInEnrichmentCore") {
          return makeMockEnrichmentResult(now);
        }
        throw new Error(`Unexpected action call: ${name}`);
      }),
    } as unknown as WorkflowCtx;

    const firstPrepared = await enrichLinkedInProspect(mockStep, {
      prospect: workflowProspect as unknown as Record<string, unknown>,
      prospectData: workflowProspect?.data as Record<string, unknown>,
      qualificationEvidence: convertToEvidencePosts(
        (workflowProspect?.evidencePosts ?? []) as Array<
          Record<string, unknown>
        >,
        "linkedin"
      ),
      icps: [],
      workspace: {
        description: "Founders who raised Series A or crossed $1M ARR",
      },
      workspaceId,
      workspaceName: "VC Outreach",
    });

    expect(startArgsCaptured).toHaveLength(1);
    expect(startArgsCaptured[0].maxCalls).toBe(2);
    expect(
      firstPrepared.evidencePosts.some((p) => p.text.includes("$1.5M ARR"))
    ).toBe(true);

    // If qualification posts already contain a finance keyword, skip extra search
    startArgsCaptured.length = 0;
    await enrichLinkedInProspect(mockStep, {
      prospect: workflowProspect as unknown as Record<string, unknown>,
      prospectData: workflowProspect?.data as Record<string, unknown>,
      qualificationEvidence: [
        {
          id: "urn:li:activity:7500000000000000010",
          text: "Just hit $80k MRR!",
          platform: "linkedin",
        },
      ],
      icps: [],
      workspace: {
        description: "Founders who raised Series A or crossed $1M ARR",
      },
      workspaceId,
      workspaceName: "VC Outreach",
    });

    expect(startArgsCaptured).toHaveLength(0);
  });
});

describe("lazy LinkedIn contact info fetch and caching", () => {
  test("LinkdAPI fetches ONLY /api/v1/profile/contact-info (never /profile/full) and caches result on the prospect", async () => {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "linkdapi");
    vi.stubEnv("LINKDAPI_API_KEY", "test-linkdapi-key");
    vi.stubEnv("LINKDAPI_REQUESTS_PER_MINUTE", "10000");
    vi.stubEnv("LINKDAPI_TARGET_REQUESTS_PER_MINUTE", "10000");

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            emailAddress: "Ada@Example.com",
            phoneNumber: "+1 415-555-0199",
            websites: [{ url: "https://ada.dev", category: "PERSONAL" }],
          },
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);
    const { prospectId } = await seedLinkedInProspect(t);

    // First on-demand lookup hits ONLY /api/v1/profile/contact-info
    const first = await t.action(
      internal.linkedin.fetchLinkedInProspectContactInfoInternal,
      { prospectId }
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestedUrls[0]).toContain("/api/v1/profile/contact-info");
    expect(requestedUrls[0]).not.toContain("/api/v1/profile/full");
    expect(first).toMatchObject({
      cached: false,
      found: true,
      email: "ada@example.com",
      phone: "+1 415-555-0199",
      websiteUrl: "https://ada.dev",
    });

    // Cached on the prospect document
    const stored = await t.run((ctx) => ctx.db.get(prospectId));
    expect(stored?.email).toBe("ada@example.com");
    expect(stored?.emailSource?.sourceType).toBe("linkedin_contact_info");
    expect(stored?.phone).toBe("+1 415-555-0199");
    expect(stored?.contactInfoFetchedAt).toBeTypeOf("number");

    // Second lookup serves cached data with 0 provider calls
    const second = await t.action(
      internal.linkedin.fetchLinkedInProspectContactInfoInternal,
      { prospectId }
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({
      cached: true,
      found: true,
      email: "ada@example.com",
      phone: "+1 415-555-0199",
    });
  });

  function stubTreg(answer: (toolId: string) => Response) {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
    vi.stubEnv("TREG_API_KEY", "test-treg-key");
    const calls: { toolId: string; maxCost: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const toolId = url.split("/").pop()!;
      const maxCost = new Headers(init?.headers).get("X-Treg-Route-Max-Cost");
      calls.push({ toolId, maxCost });
      return answer(toolId);
    });
    return calls;
  }
  const nothingFound = () =>
    Response.json({ output: { email: null, phone: null } });

  test("treg.to looks up email and phone for at most $0.01 each and says where they come from", async () => {
    const calls = stubTreg((toolId) =>
      Response.json({
        output: toolId.includes("email")
          ? { email: "Ada@Example.com" }
          : { phone: "+1 415-555-0199" },
      })
    );
    const t = convexTest(schema, modules);
    const { prospectId } = await seedLinkedInProspect(t);

    const result = await t.action(
      internal.linkedin.fetchLinkedInProspectContactInfoInternal,
      { prospectId }
    );
    expect(calls).toEqual([
      { toolId: "treg.people.email.find:flash", maxCost: "0.01" },
      { toolId: "treg.people.phone.find:flash", maxCost: "0.01" },
    ]);
    expect(result).toMatchObject({
      found: true,
      email: "ada@example.com",
      phone: "+1 415-555-0199",
    });
    const stored = await t.run((ctx) => ctx.db.get(prospectId));
    expect(stored?.emailSource).toEqual({
      sourceType: "contact_lookup",
      sourceLabel: "Contact database",
      confidence: 0.5,
    });
    expect(stored?.phoneSource).toEqual(stored?.emailSource);
  });

  test("treg.to caches an empty result until someone asks to check again", async () => {
    let answer = nothingFound;
    const calls = stubTreg(() => answer());
    const t = convexTest(schema, modules);
    const { prospectId } = await seedLinkedInProspect(t);
    const lookUp = (force?: boolean) =>
      t.action(internal.linkedin.fetchLinkedInProspectContactInfoInternal, {
        prospectId,
        force,
      });

    const first = await lookUp();
    expect(first).toMatchObject({ cached: false, found: false });
    expect(first?.contactInfoFetchedAt).toBeTypeOf("number");
    expect(await lookUp()).toMatchObject({ cached: true, found: false });
    expect(calls).toHaveLength(2);

    answer = () => Response.json({ output: { email: "ada@example.com" } });
    expect(await lookUp(true)).toMatchObject({
      found: true,
      email: "ada@example.com",
    });
    expect(calls).toHaveLength(4);
  });

  test("keeps what 1 lookup found when the other fails, and can look up the rest later", async () => {
    let emailLookup = () => Response.json({ error: "down" }, { status: 503 });
    stubTreg((toolId) =>
      toolId.includes("email")
        ? emailLookup()
        : Response.json({ output: { phone: "+1 415-555-0199" } })
    );
    const t = convexTest(schema, modules);
    const { prospectId } = await seedLinkedInProspect(t);
    const lookUp = () =>
      t.action(internal.linkedin.fetchLinkedInProspectContactInfoInternal, {
        prospectId,
      });

    const first = await lookUp();
    expect(first).toMatchObject({ found: true, phone: "+1 415-555-0199" });
    expect(first?.error).toBeUndefined();
    const stored = await t.run((ctx) => ctx.db.get(prospectId));
    expect(stored?.contactInfoFetchedAt).toBeUndefined();

    emailLookup = () => Response.json({ output: { email: "ada@example.com" } });
    const second = await lookUp();
    expect(second).toMatchObject({
      cached: false,
      email: "ada@example.com",
      phone: "+1 415-555-0199",
    });
    expect(second?.contactInfoFetchedAt).toBeTypeOf("number");
  });

  test.each([
    [402, "Contact lookup is paused on our side. Please contact support."],
    [429, "Contact lookup is busy right now. Try again in a few minutes."],
    [
      503,
      "Contact lookup isn't responding right now. Try again in a few minutes.",
    ],
  ])(
    "explains a failed lookup (HTTP %i) and doesn't save it as checked",
    async (status, message) => {
      stubTreg((toolId) =>
        toolId.includes("email")
          ? nothingFound()
          : Response.json({ error: "vendor detail" }, { status })
      );
      const t = convexTest(schema, modules);
      const { prospectId } = await seedLinkedInProspect(t);
      const result = await t.action(
        internal.linkedin.fetchLinkedInProspectContactInfoInternal,
        { prospectId }
      );
      expect(result).toMatchObject({ found: false, error: message });
      const stored = await t.run((ctx) => ctx.db.get(prospectId));
      expect(stored?.contactInfoFetchedAt).toBeUndefined();
    }
  );
});

describe("finance keyword post search per-prospect cap", () => {
  test("LinkdAPI searchUserPostsCore stops at maxCalls across keywords and pagination", async () => {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "linkdapi");
    vi.stubEnv("LINKDAPI_API_KEY", "test-linkdapi-key");
    vi.stubEnv("LINKDAPI_REQUESTS_PER_MINUTE", "10000");
    vi.stubEnv("LINKDAPI_TARGET_REQUESTS_PER_MINUTE", "10000");

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { posts: [], hasMore: false },
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);
    const result = await t.action(
      internal.integrations.linkedin.searchUserPosts.searchUserPostsCore,
      {
        urn: "ACoAABYrFkMBC7rsx_EOLFLBZrG7-N-IDnL2aCQ",
        keywords: [
          "MRR",
          "ARR",
          "revenue",
          "raised",
          "funding",
          "Series A",
          "Series B",
          "profit",
          "valuation",
        ],
        maxPosts: 10,
        maxCalls: 3,
      }
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.posts).toEqual([]);
  }, 20_000);

  test("LinkdAPI searchUserPostsCore preserves call count when pagination fails mid-way", async () => {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "linkdapi");
    vi.stubEnv("LINKDAPI_API_KEY", "test-linkdapi-key");
    vi.stubEnv("LINKDAPI_REQUESTS_PER_MINUTE", "10000");
    vi.stubEnv("LINKDAPI_TARGET_REQUESTS_PER_MINUTE", "10000");

    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call < 3) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              posts: [{ postID: `p${call}`, text: `MRR update ${call}` }],
              hasMore: true,
            },
          }),
          { status: 200 }
        );
      }
      return new Response("upstream failure", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);
    const result = await t.action(
      internal.integrations.linkedin.searchUserPosts.searchUserPostsCore,
      {
        urn: "ACoAABYrFkMBC7rsx_EOLFLBZrG7-N-IDnL2aCQ",
        keywords: ["MRR", "ARR", "revenue"],
        maxPosts: 10,
        maxCalls: 3,
      }
    );

    // 3 attempted calls on keyword 1 (2 succeeded + 1 failed) exhausts maxCalls=3
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.posts).toHaveLength(2);
  }, 20_000);

  test("treg.to searchUserPostsCore respects maxCalls=0 and runs 1 call when allowed", async () => {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
    vi.stubEnv("TREG_API_KEY", "test-treg-key");

    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            posts: [
              {
                id: "urn:li:activity:7530839822152708096",
                content: "We just crossed $2M ARR!",
                date: new Date().toISOString(),
              },
            ],
          }),
          { status: 200, headers: { "x-treg-cost-micro": "1500" } }
        )
    );
    vi.stubGlobal("fetch", fetchMock);

    const t = convexTest(schema, modules);

    const disabled = await t.action(
      internal.integrations.linkedin.searchUserPosts.searchUserPostsCore,
      {
        urn: "ACoAABYrFkMBC7rsx_EOLFLBZrG7-N-IDnL2aCQ",
        keywords: ["MRR", "ARR"],
        maxPosts: 10,
        maxCalls: 0,
      }
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(disabled.posts).toEqual([]);

    const enabled = await t.action(
      internal.integrations.linkedin.searchUserPosts.searchUserPostsCore,
      {
        urn: "ACoAABYrFkMBC7rsx_EOLFLBZrG7-N-IDnL2aCQ",
        keywords: ["MRR", "ARR"],
        maxPosts: 10,
        maxCalls: 3,
      }
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(enabled.posts).toHaveLength(1);
    expect(enabled.matchedKeywords).toEqual(["ARR"]);
  });
});

describe("outreach fetchLinkedInPosts evidence reuse", () => {
  test("reuses fresh stored qualification/enrichment evidence with zero provider calls", async () => {
    const now = getCurrentUTCTimestamp();
    const runAction = vi.fn();
    const ctx = { runAction } as unknown as ToolContext;

    const posts = await fetchLinkedInPosts(ctx, {
      _id: "prospect-1" as Id<"prospects">,
      workspaceId: "workspace-1" as Id<"workspaces">,
      platform: "linkedin",
      linkedinUserUrn: "ACoAABYrFkMBC7rsx_TEST",
      qualificationEvidenceFetchedAt: now - 30 * 60 * 1000,
      evidencePosts: [
        {
          id: "urn:li:activity:7500000000000000011",
          text: "Shipped our new workflow engine today.",
          url: "https://www.linkedin.com/feed/update/urn:li:activity:7500000000000000011",
          createdAt: now - 2 * 60 * 60 * 1000,
        },
      ],
    });

    expect(runAction).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    expect(posts[0].id).toBe("urn:li:activity:7500000000000000011");
    expect(posts[0].textPreview).toContain("Shipped our new workflow engine");
  });

  test("falls back to live LinkedIn reads when stored evidence is stale", async () => {
    const now = getCurrentUTCTimestamp();
    const calledActions: string[] = [];
    const runAction = vi.fn(async (ref: unknown) => {
      const name = getFunctionName(ref as never);
      calledActions.push(name);
      if (
        name === "integrations/linkedin/getProfilePosts:getProfilePostsInternal"
      ) {
        return {
          posts: [
            {
              urn: "urn:li:activity:7500000000000000022",
              text: "Fresh live post from LinkedIn.",
              url: "https://www.linkedin.com/feed/update/urn:li:activity:7500000000000000022",
              postedAt: now - 1000,
            },
          ],
          nextCursor: null,
        };
      }
      throw new Error(`Unexpected action call: ${name}`);
    });
    const ctx = { runAction } as unknown as ToolContext;

    const posts = await fetchLinkedInPosts(ctx, {
      _id: "prospect-2" as Id<"prospects">,
      workspaceId: "workspace-1" as Id<"workspaces">,
      platform: "linkedin",
      linkedinUserUrn: "ACoAABYrFkMBC7rsx_TEST",
      socialProfiles: {
        linkedin: { username: "ada-lovelace", urn: "ACoAABYrFkMBC7rsx_TEST" },
      },
      qualificationEvidenceFetchedAt: now - 30 * 60 * 60 * 1000, // 30h old (stale)
      evidencePosts: [
        {
          id: "urn:li:activity:7500000000000000011",
          text: "Stale cached post.",
          createdAt: now - 40 * 60 * 60 * 1000,
        },
      ],
    });

    expect(calledActions).toEqual([
      "integrations/linkedin/getProfilePosts:getProfilePostsInternal",
    ]);
    expect(posts).toHaveLength(1);
    expect(posts[0].id).toBe("urn:li:activity:7500000000000000022");
  });
});
