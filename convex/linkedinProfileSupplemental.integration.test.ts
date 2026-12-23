/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { mergeLinkedInProfileSupplemental } from "../shared/lib/linkedin/profile";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import { resolveSocialContext } from "./agents/outreach/tools/socialContextShared";
import type { ToolContext } from "./agents/outreach/tools/helpers";

const modules = import.meta.glob("./**/*.ts");

const PHOTO =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displayphoto-shrink_800_800/0/1";
const BANNER =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displaybackgroundimage/0/1";
const USER_PROFILE_TOOLS = new Set([
  "treg.linkedin.user.profile",
  "fetchinio.linkedin.user.profile",
  "harvestapi.linkedin.user.profile",
]);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedProspect(
  t: ReturnType<typeof convexTest>,
  overrides: {
    email?: string;
    websiteUrl?: string;
  } = {}
) {
  return await t.run(async (ctx) => {
    const now = getCurrentUTCTimestamp();
    const userId = await ctx.db.insert("users", {
      workosUserId: "supplemental-user",
      email: "owner@example.test",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Test workspace",
      description: "Made up",
      isDefault: true,
      updatedAt: now,
    });
    return await ctx.db.insert("prospects", {
      workspaceId,
      userId,
      platform: "linkedin",
      origin: "workspace_discovery",
      discoverySource: "search_people",
      externalId: "test-person",
      email: overrides.email,
      websiteUrl: overrides.websiteUrl,
      socialProfiles: {
        linkedin: {
          username: "test-person",
          url: "https://www.linkedin.com/in/test-person",
        },
      },
      data: { username: "test-person" },
      status: "new",
      updatedAt: now,
    });
  });
}

function stubTregFetch(
  asked: string[],
  options: { providerEmail?: string } = {}
) {
  vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
  vi.stubEnv("TREG_API_KEY", "test");
  vi.stubGlobal("fetch", async (url: string) => {
    const toolId = url.split("/").pop()!.split("?")[0]!;
    asked.push(toolId);

    if (toolId === "treg.linkedin.user.profile") {
      return Response.json({
        element: {
          id: "ACoAATEST",
          publicIdentifier: "test-person",
          firstName: "Test",
          lastName: "Person",
          headline: "Building made-up things",
          photo: PHOTO,
          coverPicture: { url: BANNER },
          followerCount: 1200,
          connectionsCount: 450,
          ...(options.providerEmail ? { email: options.providerEmail } : {}),
          websites: [{ url: "https://profile.example.test", category: "WORK" }],
          experiences: [
            {
              title: "Founder",
              companyName: "Acme Corp",
              companyId: 42,
            },
          ],
        },
      });
    }

    if (toolId === "treg.linkedin.company.profile") {
      return Response.json({
        element: {
          id: "42",
          name: "Acme Corp",
          universalName: "acme-corp",
          website: "https://acme.example.test",
          description: "Test company",
        },
      });
    }

    return Response.json({ error: "unexpected tool" }, { status: 503 });
  });
}

describe("getLinkedInProfileSupplemental on Treg path", () => {
  test("does not re-fetch Treg user profile and preserves base overview fields when merged", async () => {
    const asked: string[] = [];
    stubTregFetch(asked);

    const t = convexTest(schema, modules);
    const prospectId = await seedProspect(t, {
      email: "cached@example.test",
      websiteUrl: "https://cached.example.test",
    });
    const authed = t.withIdentity({ subject: "supplemental-user" });

    const baseProfile = await authed.action(api.linkedin.getLinkedInProfile, {
      prospectId,
    });
    expect(baseProfile).not.toBeNull();
    expect(asked).toEqual(["treg.linkedin.user.profile"]);

    const supplemental = await authed.action(
      api.linkedin.getLinkedInProfileSupplemental,
      {
        prospectId,
        profileUrn: baseProfile!.urn,
        username: baseProfile!.username,
        providerId: baseProfile!.urn,
      }
    );

    expect(asked).toEqual(["treg.linkedin.user.profile"]);
    expect(supplemental).toEqual({
      relationshipStatusKnown: false,
      contactSource: "cached",
      contact: {
        emailAddress: "cached@example.test",
        websites: [{ url: "https://cached.example.test", category: "OTHER" }],
      },
    });
    expect("backgroundImageUrl" in supplemental!).toBe(false);
    expect("followerCount" in supplemental!).toBe(false);
    expect("connectionCount" in supplemental!).toBe(false);

    const merged = mergeLinkedInProfileSupplemental(baseProfile!, supplemental);
    expect(merged.backgroundImageUrl).toBe(BANNER);
    expect(merged.followerCount).toBe(1200);
    expect(merged.connectionCount).toBe(450);
    expect(merged.contact).toEqual({
      emailAddress: "cached@example.test",
      websites: [{ url: "https://profile.example.test", category: "WORK" }],
    });
  });

  test("keeps live Treg provider email and websites over cached prospect contact", async () => {
    const asked: string[] = [];
    stubTregFetch(asked, { providerEmail: "live@example.test" });

    const t = convexTest(schema, modules);
    const prospectId = await seedProspect(t, {
      email: "cached@example.test",
      websiteUrl: "https://cached.example.test",
    });
    const authed = t.withIdentity({ subject: "supplemental-user" });

    const baseProfile = await authed.action(api.linkedin.getLinkedInProfile, {
      prospectId,
    });
    const supplemental = await authed.action(
      api.linkedin.getLinkedInProfileSupplemental,
      {
        prospectId,
        profileUrn: baseProfile!.urn,
        username: baseProfile!.username,
        providerId: baseProfile!.urn,
      }
    );

    expect(asked).toEqual(["treg.linkedin.user.profile"]);
    const merged = mergeLinkedInProfileSupplemental(baseProfile!, supplemental);
    expect(merged.contact).toEqual({
      emailAddress: "live@example.test",
      websites: [{ url: "https://profile.example.test", category: "WORK" }],
    });
  });

  test("runs company lookup without re-fetching Treg user profile", async () => {
    const asked: string[] = [];
    stubTregFetch(asked);

    const t = convexTest(schema, modules);
    const prospectId = await seedProspect(t);
    const authed = t.withIdentity({ subject: "supplemental-user" });

    const supplemental = await authed.action(
      api.linkedin.getLinkedInProfileSupplemental,
      {
        prospectId,
        username: "test-person",
        profileUrn: "urn:li:fsd_profile:ACoAATEST",
        currentCompanyName: "acme-corp",
      }
    );

    expect(asked).toEqual(["treg.linkedin.company.profile"]);
    expect(
      asked.filter((toolId) => USER_PROFILE_TOOLS.has(toolId))
    ).toHaveLength(0);
    expect(supplemental?.currentCompany).toMatchObject({
      name: "Acme Corp",
      website: "https://acme.example.test",
    });
  });

  test("resolveSocialContext fetches Treg user profile once and preserves overview fields", async () => {
    const asked: string[] = [];
    stubTregFetch(asked);

    const t = convexTest(schema, modules);
    const prospectId = await seedProspect(t, {
      email: "cached@example.test",
    });
    const authed = t.withIdentity({ subject: "supplemental-user" });

    const toolCtx = {
      runQuery: (
        ref: typeof internal.prospects.getProspectInternal,
        args: { prospectId: typeof prospectId }
      ) => {
        if (
          getFunctionName(ref) ===
          getFunctionName(internal.prospects.getProspectInternal)
        ) {
          return authed.query(internal.prospects.getProspectInternal, args);
        }
        throw new Error(`Unexpected query: ${getFunctionName(ref)}`);
      },
      runAction: (
        ref:
          | typeof api.linkedin.getLinkedInProfile
          | typeof api.linkedin.getLinkedInProfileSupplemental,
        args: Record<string, unknown>
      ) => {
        const name = getFunctionName(ref);
        if (name === getFunctionName(api.linkedin.getLinkedInProfile)) {
          return authed.action(
            api.linkedin.getLinkedInProfile,
            args as { prospectId: typeof prospectId }
          );
        }
        if (
          name === getFunctionName(api.linkedin.getLinkedInProfileSupplemental)
        ) {
          return authed.action(
            api.linkedin.getLinkedInProfileSupplemental,
            args as Parameters<
              typeof authed.action<
                typeof api.linkedin.getLinkedInProfileSupplemental
              >
            >[1]
          );
        }
        throw new Error(`Unexpected action: ${name}`);
      },
    } as unknown as ToolContext;

    const context = await resolveSocialContext(toolCtx, {
      mode: "platform_profile",
      platform: "linkedin",
      trustedProspectId: prospectId,
    });

    expect(
      asked.filter((toolId) => USER_PROFILE_TOOLS.has(toolId))
    ).toHaveLength(1);
    expect(asked).toEqual([
      "treg.linkedin.user.profile",
      "treg.linkedin.company.profile",
    ]);
    expect(context.profile).toMatchObject({
      kind: "linkedin",
      bannerUrl: BANNER,
      backgroundImageUrl: BANNER,
      followerCount: 1200,
      connectionCount: 450,
      contact: {
        emailAddress: "cached@example.test",
        websites: [{ url: "https://profile.example.test", category: "WORK" }],
      },
      currentCompany: {
        name: "Acme Corp",
        website: "https://acme.example.test",
      },
    });
  });
});
