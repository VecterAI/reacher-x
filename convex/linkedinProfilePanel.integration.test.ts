/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const modules = import.meta.glob("./**/*.ts");

const PHOTO =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displayphoto-shrink_800_800/0/1";
const BANNER =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displaybackgroundimage/0/1";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("LinkedIn profile panel", () => {
  test("shows photo, banner and followers without a connected LinkedIn account", async () => {
    vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
    vi.stubEnv("TREG_API_KEY", "test");
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const toolId = url.split("/").pop()!.split("?")[0]!;
      asked.push(toolId);
      return toolId === "harvestapi.linkedin.user.profile"
        ? Response.json({
            element: {
              id: "ACoAATEST",
              publicIdentifier: "test-person",
              firstName: "Test",
              lastName: "Person",
              headline: "Building made-up things",
              photo: PHOTO,
              coverPicture: { url: BANNER },
              followerCount: 120,
              connectionsCount: 80,
            },
          })
        : Response.json({ error: "paused" }, { status: 503 });
    });

    const t = convexTest(schema, modules);
    const prospectId = await t.run(async (ctx) => {
      const now = getCurrentUTCTimestamp();
      const userId = await ctx.db.insert("users", {
        workosUserId: "panel-user",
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

    const profile = await t
      .withIdentity({ subject: "panel-user" })
      .action(api.linkedin.getLinkedInProfile, { prospectId });

    expect(profile).toMatchObject({
      displayName: "Test Person",
      headline: "Building made-up things",
      profilePictureUrl: PHOTO,
      backgroundImageUrl: BANNER,
      followerCount: 120,
      connectionCount: 80,
    });
    expect(asked).toEqual([
      "treg.linkedin.user.profile",
      "fetchinio.linkedin.user.profile",
      "harvestapi.linkedin.user.profile",
    ]);
  });
});
