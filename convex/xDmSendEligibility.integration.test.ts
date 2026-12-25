/// <reference types="vite/client" />
// @vitest-environment node

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { X_CORE_SCOPES } from "./lib/xScopes";
import schema from "./schema";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const x = vi.hoisted(() => ({
  hydrateProfile: vi.fn(),
  getProvider: vi.fn(),
  loadDmEvents: vi.fn(),
  write: vi.fn(),
}));

vi.mock("./lib/xdkTwitterProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/xdkTwitterProvider")>()),
  getHydratedProfileByUsername: x.hydrateProfile,
  getDmEventsByConversationId: x.loadDmEvents,
  executeCuratedTwitterAction: x.write,
}));

vi.mock("./lib/xdkAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/xdkAuth")>()),
  getXProviderContextForUser: x.getProvider,
}));

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2026, 11, 1);

function liveProfile(canDm: { can_dm?: boolean; can_dm_known?: boolean }) {
  return {
    profileUserId: "200",
    profile: { name: "Prospect", screen_name: "prospect", ...canDm },
  };
}

async function seed(cachedEligibilityAgeMs?: number) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "x-dm-owner",
      email: "owner@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "X DM eligibility",
      description: "X DM eligibility test",
      isDefault: true,
      updatedAt: 1,
    });
    await ctx.db.insert("xAccounts", {
      userId,
      xUserId: "100",
      username: "sender",
      accessToken: "fixture-only",
      tokenType: "bearer",
      expiresAt: Number.MAX_SAFE_INTEGER,
      grantedScopes: [...X_CORE_SCOPES],
      status: "connected",
      // Keep the realtime subscription check local.
      dmActivitySubscriptionStatus: "pending_retry",
      dmActivitySubscriptionsNextRetryAt: Number.MAX_SAFE_INTEGER,
      updatedAt: 1,
    });
    const prospectId = await ctx.db.insert("prospects", {
      workspaceId,
      userId,
      platform: "twitter",
      origin: "workspace_discovery",
      externalId: "200",
      // Discovery-time evidence says the prospect accepts DMs.
      data: {
        user: { screen_name: "prospect", can_dm: true, can_dm_known: true },
      },
      status: "contacted",
      updatedAt: 1,
    });
    if (cachedEligibilityAgeMs !== undefined) {
      await ctx.db.insert("platformConversations", {
        userId,
        workspaceId,
        prospectId,
        platform: "twitter",
        conversationId: "100-200",
        participantUserId: "200",
        eligibilityEnabled: true,
        eligibilityReasonCode: "eligible",
        lastSyncSuccessAt: NOW - cachedEligibilityAgeMs,
        updatedAt: 1,
      });
    }
    return { userId, prospectId };
  });
  return {
    t,
    ids,
    send: () =>
      t.action(internal.x.sendDmMessageInternal, { ...ids, text: "Hello" }),
    sendForOutreach: () =>
      t.action(internal.x.sendDmMessageForOutreachInternal, {
        ...ids,
        text: "Hello",
      }),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  for (const mock of Object.values(x)) mock.mockReset();
  x.getProvider.mockResolvedValue({ xUserId: "100" });
  x.loadDmEvents.mockResolvedValue({ data: [] });
  x.write.mockResolvedValue({ result: { data: { dm_event_id: "dm-1" } } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("X DM send eligibility", () => {
  test("hydrates the live profile once per send and keeps its read time", async () => {
    const { t, send } = await seed();
    x.hydrateProfile.mockResolvedValue(
      liveProfile({ can_dm: true, can_dm_known: true })
    );
    let checkedAt: number | undefined;
    x.getProvider.mockImplementation(async () => {
      // Time passes between the eligibility read and the history sync.
      if (x.hydrateProfile.mock.calls.length > 0) {
        checkedAt ??= getCurrentUTCTimestamp();
        vi.setSystemTime(getCurrentUTCTimestamp() + 5_000);
      }
      return { xUserId: "100" };
    });

    await send();

    expect(x.hydrateProfile).toHaveBeenCalledTimes(1);
    expect(x.loadDmEvents).toHaveBeenCalledTimes(1);
    expect(x.write).toHaveBeenCalledTimes(1);
    const conversation = await t.run((ctx) =>
      ctx.db.query("platformConversations").unique()
    );
    expect(conversation?.eligibilityReasonCode).toBe("eligible");
    expect(conversation?.eligibilityCheckedAt).toBe(checkedAt);
  });

  test("does not send on stale positive evidence when the live check fails", async () => {
    const { send } = await seed(61_000);
    x.hydrateProfile.mockRejectedValue(new Error("provider unavailable"));

    await expect(send()).rejects.toThrow();
    expect(x.write).not.toHaveBeenCalled();
  });

  test("does not send when evidence expires during the failed live check", async () => {
    const { send } = await seed(59_000);
    x.hydrateProfile.mockImplementation(async () => {
      vi.setSystemTime(NOW + 2_000);
      throw new Error("provider unavailable");
    });

    await expect(send()).rejects.toThrow();
    expect(x.write).not.toHaveBeenCalled();
  });

  test("does not send when the provider omits DM eligibility", async () => {
    const { send } = await seed(0);
    x.hydrateProfile.mockResolvedValue(
      liveProfile({ can_dm: false, can_dm_known: false })
    );

    await expect(send()).rejects.toThrow();
    expect(x.write).not.toHaveBeenCalled();
  });

  test("outreach send reports dispatched=false when blocked before writing and dispatched=true after write starts", async () => {
    const blockedCase = await seed(61_000);
    x.hydrateProfile.mockRejectedValue(new Error("provider unavailable"));

    const blockedResult = await blockedCase.sendForOutreach();
    expect(blockedResult).toMatchObject({
      success: false,
      dispatched: false,
    });
    expect(x.write).not.toHaveBeenCalled();

    const dispatchedCase = await seed();
    x.hydrateProfile.mockResolvedValue(
      liveProfile({ can_dm: true, can_dm_known: true })
    );
    x.write.mockImplementation(async (_provider, input) => {
      input.onDispatch?.();
      throw new Error("network timeout");
    });

    const dispatchedResult = await dispatchedCase.sendForOutreach();
    expect(dispatchedResult).toMatchObject({
      success: false,
      dispatched: true,
    });
  });
});
