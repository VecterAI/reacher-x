/// <reference types="vite/client" />
// @vitest-environment node

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import {
  getXConnectionStatusForUser,
  getXProviderContextForUser,
} from "./lib/xdkAuth";
import { encryptXSecret } from "./lib/xdkCrypto";
import { X_CORE_SCOPES } from "./lib/xScopes";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2027, 0, 2);
const ORIGINAL_ENV = {
  X_TOKEN_ENCRYPTION_KEY: process.env.X_TOKEN_ENCRYPTION_KEY,
  X_API_CLIENT_ID: process.env.X_API_CLIENT_ID,
  X_API_CLIENT_SECRET: process.env.X_API_CLIENT_SECRET,
};

const SCOPES_WITH_MEDIA_ALIAS = X_CORE_SCOPES.map((scope) =>
  scope === "media.write" ? "media" : scope
);

function getStoreRefs() {
  return internal.xStore;
}

async function seedAccount(args: {
  grantedScopes: string[];
  status: "connected" | "reconnect_required";
  lastRefreshError?: string;
  expiresAt?: number;
}) {
  const t = convexTest(schema, modules);
  const { userId } = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "x-scope-user",
      email: "owner@example.com",
    });
    await ctx.db.insert("xAccounts", {
      userId,
      xUserId: "12345",
      username: "builder",
      accessToken: encryptXSecret("test-access-token"),
      refreshToken: encryptXSecret("test-refresh-token"),
      tokenType: "bearer",
      expiresAt: args.expiresAt ?? NOW + 60 * 60 * 1000,
      grantedScopes: args.grantedScopes,
      status: args.status,
      lastRefreshError: args.lastRefreshError,
      xSubscriptionType: "None",
      xSubscriptionUpdatedAt: NOW,
      updatedAt: NOW,
    });
    return { userId };
  });
  return { t, userId };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  process.env.X_TOKEN_ENCRYPTION_KEY = "unit-test-encryption-key";
  process.env.X_API_CLIENT_ID = "test-client-id";
  process.env.X_API_CLIENT_SECRET = "test-client-secret";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("X connection reconnect self-healing", () => {
  test("getXConnectionStatusForUser atomically repairs stale media.write rows and schedules setup", async () => {
    const { t, userId } = await seedAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS,
      status: "reconnect_required",
      lastRefreshError: "Missing required scopes: media.write",
    });
    const runAfter = vi.fn().mockResolvedValue("scheduled");

    const status = await getXConnectionStatusForUser(
      { runQuery: t.query, runMutation: t.mutation, scheduler: { runAfter } },
      getStoreRefs(),
      userId
    );

    expect(status.status).toBe("connected");
    expect(status.isConnected).toBe(true);
    expect(status.missingScopes).toEqual([]);
    expect(status.grantedScopes).toContain("media.write");

    const stored = await t.run((ctx) => ctx.db.query("xAccounts").unique());
    expect(stored?.status).toBe("connected");
    expect(stored?.lastRefreshError).toBeUndefined();
    expect(stored?.grantedScopes).toContain("media.write");
    expect(stored?.grantedScopes).not.toContain("media");

    expect(runAfter).toHaveBeenCalledTimes(2);
    expect(runAfter).toHaveBeenCalledWith(
      0,
      internal.styleMonitorActions.ensureStyleMonitor,
      { userId }
    );
    expect(runAfter).toHaveBeenCalledWith(
      0,
      internal.xActivity.ensureDmActivitySubscriptionsForUserInternal,
      { userId }
    );
  });

  test("repairStaleMissingScopeXAccountInternal does not overwrite a newer grant missing required scopes", async () => {
    const { t, userId } = await seedAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS,
      status: "reconnect_required",
      lastRefreshError: "Missing required scopes: media.write",
    });

    const newerScopes = X_CORE_SCOPES.filter((scope) => scope !== "dm.write");
    await t.run(async (ctx) => {
      const existing = await ctx.db
        .query("xAccounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .first();
      if (!existing) {
        throw new Error("Expected seeded xAccount");
      }
      await ctx.db.patch(existing._id, {
        grantedScopes: newerScopes,
        status: "reconnect_required",
        lastRefreshError: "Missing required scopes: dm.write",
        updatedAt: NOW + 1,
      });
    });

    const result = await t.mutation(
      internal.xStore.repairStaleMissingScopeXAccountInternal,
      { userId, now: NOW + 2 }
    );

    expect(result.repaired).toBe(false);
    const stored = await t.run((ctx) => ctx.db.query("xAccounts").unique());
    expect(stored?.status).toBe("reconnect_required");
    expect(stored?.grantedScopes).toEqual(newerScopes);
    expect(stored?.lastRefreshError).toBe("Missing required scopes: dm.write");
  });

  test("expired stale media.write row repairs as expired, refreshes to connected, and schedules setup", async () => {
    const { t, userId } = await seedAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS,
      status: "reconnect_required",
      lastRefreshError: "Missing required scopes: media.write",
      expiresAt: NOW - 10_000,
    });
    const runAfter = vi.fn().mockResolvedValue("scheduled");

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/2/oauth2/token")) {
        return new Response(
          JSON.stringify({
            access_token: "refreshed-access-token",
            refresh_token: "refreshed-refresh-token",
            token_type: "bearer",
            expires_in: 7200,
            scope: SCOPES_WITH_MEDIA_ALIAS.join(" "),
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/2/users/me")) {
        return new Response(
          JSON.stringify({
            data: {
              id: "12345",
              name: "Builder",
              username: "builder",
              verified: false,
              subscription_type: "None",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const status = await getXConnectionStatusForUser(
      { runQuery: t.query, runMutation: t.mutation, scheduler: { runAfter } },
      getStoreRefs(),
      userId
    );

    expect(status.status).toBe("connected");
    expect(status.isConnected).toBe(true);
    expect(status.grantedScopes).toContain("media.write");

    const stored = await t.run((ctx) => ctx.db.query("xAccounts").unique());
    expect(stored?.status).toBe("connected");
    expect(stored?.lastRefreshError).toBeUndefined();
    expect(stored?.grantedScopes).not.toContain("media");

    expect(runAfter).toHaveBeenCalledTimes(2);
    expect(runAfter).toHaveBeenCalledWith(
      0,
      internal.styleMonitorActions.ensureStyleMonitor,
      { userId }
    );
    expect(runAfter).toHaveBeenCalledWith(
      0,
      internal.xActivity.ensureDmActivitySubscriptionsForUserInternal,
      { userId }
    );
  });

  test("getXProviderContextForUser accepts media alias for media.write", async () => {
    const { t, userId } = await seedAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS,
      status: "reconnect_required",
      lastRefreshError: "Missing required scopes: media.write",
    });

    const provider = await getXProviderContextForUser(
      { runQuery: t.query, runMutation: t.mutation },
      getStoreRefs(),
      {
        userId,
        requiredScopes: ["tweet.write", "media.write"],
      }
    );

    expect(provider.xUserId).toBe("12345");
    expect(provider.username).toBe("builder");

    const stored = await t.run((ctx) => ctx.db.query("xAccounts").unique());
    expect(stored?.status).toBe("connected");
    expect(stored?.lastRefreshError).toBeUndefined();
  });

  test("getXProviderContextForUser rejects when neither media nor media.write is granted", async () => {
    const missingMedia = X_CORE_SCOPES.filter(
      (scope) => scope !== "media.write"
    );
    const { t, userId } = await seedAccount({
      grantedScopes: missingMedia,
      status: "connected",
    });

    await expect(
      getXProviderContextForUser(
        { runQuery: t.query, runMutation: t.mutation },
        getStoreRefs(),
        {
          userId,
          requiredScopes: ["tweet.write", "media.write"],
        }
      )
    ).rejects.toThrow("missing scopes media.write");

    const stored = await t.run((ctx) => ctx.db.query("xAccounts").unique());
    expect(stored?.status).toBe("reconnect_required");
    expect(stored?.lastRefreshError).toBe(
      "Missing required scopes: media.write"
    );
  });
});
