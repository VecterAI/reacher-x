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
const ORIGINAL_ENCRYPTION_KEY = process.env.X_TOKEN_ENCRYPTION_KEY;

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
});

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_ENCRYPTION_KEY === undefined) {
    delete process.env.X_TOKEN_ENCRYPTION_KEY;
  } else {
    process.env.X_TOKEN_ENCRYPTION_KEY = ORIGINAL_ENCRYPTION_KEY;
  }
});

describe("X connection reconnect self-healing", () => {
  test("getXConnectionStatusForUser self-heals stale media.write reconnect_required rows", async () => {
    const { t, userId } = await seedAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS,
      status: "reconnect_required",
      lastRefreshError: "Missing required scopes: media.write",
    });

    const status = await getXConnectionStatusForUser(
      { runQuery: t.query, runMutation: t.mutation },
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
