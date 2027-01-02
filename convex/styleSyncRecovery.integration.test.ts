/// <reference types="vite/client" />
// @vitest-environment node

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import {
  STYLE_SYNC_ANALYZING_STALE_MS,
  STYLE_SYNC_COLLECTING_STALE_MS,
  STYLE_SYNC_TIMEOUT_ERROR,
} from "./lib/workspaceStyleProfileCore";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

async function seedWorkspaceAndProfile(args: {
  platform: "twitter" | "linkedin";
  status: "collecting" | "analyzing" | "ready" | "failed" | "none";
  version: number;
  statusUpdatedAt?: number;
  lastError?: string;
  lastErrorAt?: number;
  sourceVersion?: number;
  sourceExternalUserId?: string;
}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: `style-recovery-${args.platform}-${args.status}`,
      email: "owner@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Style recovery test",
      description: "Style recovery test",
      isDefault: true,
      updatedAt: NOW,
    });
    const profileId = await ctx.db.insert("workspaceStyleProfiles", {
      workspaceId,
      userId,
      platform: args.platform,
      status: args.status,
      version: args.version,
      sourceVersion: args.sourceVersion ?? 100,
      sourceExternalUserId: args.sourceExternalUserId ?? "ext-1",
      sampleCount: args.version > 0 ? 10 : 0,
      editDiffCount: 0,
      lastError: args.lastError,
      lastErrorAt: args.lastErrorAt,
      statusUpdatedAt: args.statusUpdatedAt,
    });
    return { userId, workspaceId, profileId };
  });
  return { t, ...ids };
}

describe("style sync recovery and issue reporting", () => {
  test("recovers stale collecting row with no prior style to failed (including legacy missing statusUpdatedAt)", async () => {
    const { t, profileId } = await seedWorkspaceAndProfile({
      platform: "twitter",
      status: "collecting",
      version: 0,
      statusUpdatedAt: undefined,
    });

    vi.setSystemTime(NOW + STYLE_SYNC_COLLECTING_STALE_MS + 1_000);

    const result = await t.mutation(
      internal.workspaceStyleProfiles.recoverStaleStyleSyncsInternal,
      {}
    );

    expect(result).toEqual({
      checked: 1,
      recoveredToReady: 0,
      markedFailed: 1,
    });

    const updated = await t.run((ctx) => ctx.db.get(profileId));
    expect(updated?.status).toBe("failed");
    expect(updated?.lastError).toBe(STYLE_SYNC_TIMEOUT_ERROR);
    expect(updated?.lastErrorAt).toBe(
      NOW + STYLE_SYNC_COLLECTING_STALE_MS + 1_000
    );
    expect(updated?.statusUpdatedAt).toBe(
      NOW + STYLE_SYNC_COLLECTING_STALE_MS + 1_000
    );
  });

  test("recovers stale analyzing row with an existing version back to ready", async () => {
    const { t, profileId } = await seedWorkspaceAndProfile({
      platform: "linkedin",
      status: "analyzing",
      version: 2,
      statusUpdatedAt: NOW - STYLE_SYNC_ANALYZING_STALE_MS - 5_000,
    });

    const result = await t.mutation(
      internal.workspaceStyleProfiles.recoverStaleStyleSyncsInternal,
      {}
    );

    expect(result).toEqual({
      checked: 1,
      recoveredToReady: 1,
      markedFailed: 0,
    });

    const updated = await t.run((ctx) => ctx.db.get(profileId));
    expect(updated?.status).toBe("ready");
    expect(updated?.version).toBe(2);
    expect(updated?.lastError).toBe(STYLE_SYNC_TIMEOUT_ERROR);
    expect(updated?.lastErrorAt).toBe(NOW);
    expect(updated?.statusUpdatedAt).toBe(NOW);
  });

  test("leaves fresh collecting and analyzing rows untouched", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        workosUserId: "fresh-style-user",
        email: "fresh@example.com",
      });
      const workspaceId = await ctx.db.insert("workspaces", {
        userId,
        name: "Fresh workspace",
        description: "Fresh workspace",
        isDefault: true,
        updatedAt: NOW,
      });
      await ctx.db.insert("workspaceStyleProfiles", {
        workspaceId,
        userId,
        platform: "twitter",
        status: "collecting",
        version: 0,
        sampleCount: 0,
        editDiffCount: 0,
        statusUpdatedAt: NOW - 60_000,
      });
      await ctx.db.insert("workspaceStyleProfiles", {
        workspaceId,
        userId,
        platform: "linkedin",
        status: "analyzing",
        version: 1,
        sampleCount: 10,
        editDiffCount: 0,
        statusUpdatedAt: NOW - 60_000,
      });
    });

    const result = await t.mutation(
      internal.workspaceStyleProfiles.recoverStaleStyleSyncsInternal,
      {}
    );

    expect(result).toEqual({
      checked: 0,
      recoveredToReady: 0,
      markedFailed: 0,
    });
  });

  test("getLatestUserStyleSyncIssue reports hasExistingStyle accurately", async () => {
    const noStyle = await seedWorkspaceAndProfile({
      platform: "twitter",
      status: "failed",
      version: 0,
      lastError: "Failed to fetch profile",
      lastErrorAt: NOW,
      sourceVersion: 100,
      sourceExternalUserId: "ext-1",
    });
    const noStyleIssue = await noStyle.t.query(
      internal.workspaceStyleProfiles.getLatestUserStyleSyncIssue,
      {
        userId: noStyle.userId,
        platform: "twitter",
        sourceVersion: 100,
        sourceExternalUserId: "ext-1",
      }
    );
    expect(noStyleIssue?.hasExistingStyle).toBe(false);

    const hasStyle = await seedWorkspaceAndProfile({
      platform: "linkedin",
      status: "ready",
      version: 3,
      lastError: "Temporary failure",
      lastErrorAt: NOW,
      sourceVersion: 200,
      sourceExternalUserId: "ext-2",
    });
    const hasStyleIssue = await hasStyle.t.query(
      internal.workspaceStyleProfiles.getLatestUserStyleSyncIssue,
      {
        userId: hasStyle.userId,
        platform: "linkedin",
        sourceVersion: 200,
        sourceExternalUserId: "ext-2",
      }
    );
    expect(hasStyleIssue?.hasExistingStyle).toBe(true);
  });

  test("retry via updateUserWorkspaceStyleStatus clears lastError and refreshes statusUpdatedAt", async () => {
    const failedCase = await seedWorkspaceAndProfile({
      platform: "twitter",
      status: "failed",
      version: 0,
      lastError: "Failed to fetch profile",
      lastErrorAt: NOW - 60_000,
      statusUpdatedAt: NOW - 60_000,
      sourceVersion: 100,
      sourceExternalUserId: "ext-1",
    });

    await failedCase.t.mutation(
      internal.styleAnalysis.updateUserWorkspaceStyleStatus,
      {
        userId: failedCase.userId,
        platform: "twitter",
        status: "collecting",
        sourceVersion: 100,
        sourceExternalUserId: "ext-1",
        lastError: undefined,
      }
    );

    const updatedFailed = await failedCase.t.run((ctx) =>
      ctx.db.get(failedCase.profileId)
    );
    expect(updatedFailed?.status).toBe("collecting");
    expect(updatedFailed?.lastError).toBeUndefined();
    expect(updatedFailed?.statusUpdatedAt).toBe(NOW);

    const readyCase = await seedWorkspaceAndProfile({
      platform: "linkedin",
      status: "ready",
      version: 2,
      lastError: "Temporary failure",
      lastErrorAt: NOW - 60_000,
      statusUpdatedAt: NOW - 60_000,
      sourceVersion: 200,
      sourceExternalUserId: "ext-2",
    });

    await readyCase.t.mutation(
      internal.styleAnalysis.updateUserWorkspaceStyleStatus,
      {
        userId: readyCase.userId,
        platform: "linkedin",
        status: "collecting",
        sourceVersion: 200,
        sourceExternalUserId: "ext-2",
        lastError: undefined,
      }
    );

    const updatedReady = await readyCase.t.run((ctx) =>
      ctx.db.get(readyCase.profileId)
    );
    expect(updatedReady?.status).toBe("ready");
    expect(updatedReady?.lastError).toBeUndefined();
  });

  test("skips profiles passively waiting for more samples while recovering active stale rows", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        workosUserId: "waiting-style-user",
        email: "waiting@example.com",
      });
      const waitingWorkspaceId = await ctx.db.insert("workspaces", {
        userId,
        name: "Waiting workspace",
        description: "Waiting workspace",
        isDefault: true,
        updatedAt: NOW,
      });
      const activeWorkspaceId = await ctx.db.insert("workspaces", {
        userId,
        name: "Active stale workspace",
        description: "Active stale workspace",
        isDefault: false,
        updatedAt: NOW,
      });
      const waitingProfileId = await ctx.db.insert("workspaceStyleProfiles", {
        workspaceId: waitingWorkspaceId,
        userId,
        platform: "twitter",
        status: "collecting",
        version: 0,
        sampleCount: 2,
        editDiffCount: 0,
        waitingForSamples: true,
        statusUpdatedAt: NOW - STYLE_SYNC_COLLECTING_STALE_MS - 60_000,
      });
      const activeStaleProfileId = await ctx.db.insert(
        "workspaceStyleProfiles",
        {
          workspaceId: activeWorkspaceId,
          userId,
          platform: "twitter",
          status: "collecting",
          version: 0,
          sampleCount: 0,
          editDiffCount: 0,
          statusUpdatedAt: NOW - STYLE_SYNC_COLLECTING_STALE_MS - 60_000,
        }
      );
      return { waitingProfileId, activeStaleProfileId };
    });

    const result = await t.mutation(
      internal.workspaceStyleProfiles.recoverStaleStyleSyncsInternal,
      {}
    );

    expect(result).toEqual({
      checked: 1,
      recoveredToReady: 0,
      markedFailed: 1,
    });

    const waiting = await t.run((ctx) => ctx.db.get(ids.waitingProfileId));
    expect(waiting?.status).toBe("collecting");
    expect(waiting?.waitingForSamples).toBe(true);
    expect(waiting?.lastError).toBeUndefined();

    const activeStale = await t.run((ctx) =>
      ctx.db.get(ids.activeStaleProfileId)
    );
    expect(activeStale?.status).toBe("failed");
    expect(activeStale?.lastError).toBe(STYLE_SYNC_TIMEOUT_ERROR);
  });

  test("resetStatusUpdatedAt restarts the timeout window and clears waitingForSamples on same-status collecting write", async () => {
    const t = convexTest(schema, modules);
    const { userId, profileId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        workosUserId: "reset-window-user",
        email: "reset@example.com",
      });
      const workspaceId = await ctx.db.insert("workspaces", {
        userId,
        name: "Reset window workspace",
        description: "Reset window workspace",
        isDefault: true,
        updatedAt: NOW,
      });
      const profileId = await ctx.db.insert("workspaceStyleProfiles", {
        workspaceId,
        userId,
        platform: "twitter",
        status: "collecting",
        version: 0,
        sampleCount: 2,
        editDiffCount: 0,
        sourceVersion: 100,
        sourceExternalUserId: "ext-1",
        waitingForSamples: true,
        statusUpdatedAt: NOW - STYLE_SYNC_COLLECTING_STALE_MS - 60_000,
      });
      return { userId, profileId };
    });

    await t.mutation(internal.styleAnalysis.updateUserWorkspaceStyleStatus, {
      userId,
      platform: "twitter",
      status: "collecting",
      sourceVersion: 100,
      sourceExternalUserId: "ext-1",
      waitingForSamples: false,
      resetStatusUpdatedAt: true,
    });

    const refreshed = await t.run((ctx) => ctx.db.get(profileId));
    expect(refreshed?.status).toBe("collecting");
    expect(refreshed?.waitingForSamples).toBeUndefined();
    expect(refreshed?.statusUpdatedAt).toBe(NOW);

    const recovery = await t.mutation(
      internal.workspaceStyleProfiles.recoverStaleStyleSyncsInternal,
      {}
    );
    expect(recovery).toEqual({
      checked: 0,
      recoveredToReady: 0,
      markedFailed: 0,
    });
  });

  test("ensureStyleMonitor forceRetry emits an analysis event even for a ready profile", async () => {
    const t = convexTest(schema, modules);
    const { userId, workspaceId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        workosUserId: "force-retry-user",
        email: "retry@example.com",
      });
      const workspaceId = await ctx.db.insert("workspaces", {
        userId,
        name: "Force retry workspace",
        description: "Force retry workspace",
        isDefault: true,
        updatedAt: NOW,
      });
      const xAccountId = await ctx.db.insert("xAccounts", {
        userId,
        xUserId: "12345",
        username: "builder",
        accessToken: "fixture",
        tokenType: "bearer",
        expiresAt: NOW + 60 * 60 * 1000,
        grantedScopes: ["tweet.read", "users.read"],
        status: "connected",
        styleSourceKey: "twitter:12345",
        styleSourceVersion: 100,
        updatedAt: NOW,
      });
      await ctx.db.insert("styleMonitors", {
        userId,
        platform: "twitter",
        sourceVersion: 100,
        xAccountId,
        monitorId: "mon-1",
        monitoredExternalUserId: "12345",
        monitoredUsername: "builder",
        status: "active",
        backfillStatus: "completed",
        backfillSampleCount: 5,
      });
      for (let index = 0; index < 5; index += 1) {
        await ctx.db.insert("styleContentSamples", {
          userId,
          platform: "twitter",
          sourceVersion: 100,
          sourceExternalUserId: "12345",
          externalContentId: `post-${index}`,
          fullText: `Sample post number ${index} with enough characters`,
          contentType: "original_post",
          postedAt: NOW - index * 1_000,
          source: "backfill",
          processedForStyle: true,
        });
      }
      await ctx.db.insert("workspaceStyleProfiles", {
        workspaceId,
        userId,
        platform: "twitter",
        status: "ready",
        version: 2,
        sourceKey: "twitter:12345",
        sourceVersion: 100,
        sourceExternalUserId: "12345",
        sampleCount: 5,
        editDiffCount: 0,
        lastError: "Temporary failure",
        lastErrorAt: NOW - 60_000,
        statusUpdatedAt: NOW - 60_000,
      });
      return { userId, workspaceId };
    });

    await t.action(internal.styleMonitorActions.ensureStyleMonitor, {
      userId,
    });
    const eventsWithoutForce = await t.run((ctx) =>
      ctx.db
        .query("memoryWorkflowEvents")
        .withIndex("by_workspace_event_type_occurred_at", (q) =>
          q
            .eq("workspaceId", workspaceId)
            .eq("eventType", "style_content_backfill_completed")
        )
        .collect()
    );
    expect(eventsWithoutForce).toHaveLength(0);

    await t.action(internal.styleMonitorActions.ensureStyleMonitor, {
      userId,
      forceRetry: true,
    });
    const eventsWithForce = await t.run((ctx) =>
      ctx.db
        .query("memoryWorkflowEvents")
        .withIndex("by_workspace_event_type_occurred_at", (q) =>
          q
            .eq("workspaceId", workspaceId)
            .eq("eventType", "style_content_backfill_completed")
        )
        .collect()
    );
    expect(eventsWithForce).toHaveLength(1);
  });
});
