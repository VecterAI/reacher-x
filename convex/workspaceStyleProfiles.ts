import { v } from "convex/values";
import { areAutonomousJobsPaused } from "./lib/autonomousJobHelpers";
import { internalMutation, internalQuery } from "./lib/functionBuilders";
import { buildChangedPatch } from "./lib/patchHelpers";
import {
  STYLE_SYNC_ANALYZING_STALE_MS,
  STYLE_SYNC_COLLECTING_STALE_MS,
  STYLE_SYNC_TIMEOUT_ERROR,
  getWorkspaceWritingStyleContext,
  getWorkspaceStyleProfileRow,
  resolveStaleStyleSyncRecovery,
  upsertWorkspaceStyleProfileOnDb,
} from "./lib/workspaceStyleProfileCore";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import {
  prospectPlatformValidator,
  styleProfileStatusValidator,
  workspaceWritingStyleContextValidator,
} from "./validators";

export const getWorkspaceWritingStyleContextInternal = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
    platform: prospectPlatformValidator,
  },
  returns: workspaceWritingStyleContextValidator,
  handler: async (ctx, args) => {
    return await getWorkspaceWritingStyleContext(ctx.db, args);
  },
});

export const getWorkspaceStyleProfile = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
    platform: prospectPlatformValidator,
  },
  handler: async (ctx, args) => {
    return await getWorkspaceStyleProfileRow(ctx.db, args);
  },
});

export const listWorkspaceStyleProfiles = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("workspaceStyleProfiles")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", args.workspaceId))
      .collect();
  },
});

export const getLatestUserStyleSyncIssue = internalQuery({
  args: {
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    sourceVersion: v.optional(v.number()),
    sourceExternalUserId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const profiles = await ctx.db
      .query("workspaceStyleProfiles")
      .withIndex("by_user_platform_status", (q) =>
        q.eq("userId", args.userId).eq("platform", args.platform)
      )
      .collect();

    const latest = profiles
      .filter(
        (profile) =>
          typeof profile.lastError === "string" &&
          profile.lastError.trim().length > 0 &&
          (args.sourceVersion === undefined ||
            profile.sourceVersion === args.sourceVersion) &&
          (args.sourceExternalUserId === undefined ||
            profile.sourceExternalUserId === args.sourceExternalUserId)
      )
      .sort((left, right) => {
        const errorAtDelta = (right.lastErrorAt ?? 0) - (left.lastErrorAt ?? 0);
        if (errorAtDelta !== 0) {
          return errorAtDelta;
        }
        const sourceDelta =
          (right.sourceVersion ?? 0) - (left.sourceVersion ?? 0);
        if (sourceDelta !== 0) {
          return sourceDelta;
        }
        const versionDelta = right.version - left.version;
        if (versionDelta !== 0) {
          return versionDelta;
        }
        return right._creationTime - left._creationTime;
      })[0];

    if (!latest || !latest.lastError) {
      return null;
    }

    return {
      key: [
        args.platform,
        latest.sourceVersion ?? "none",
        latest.workspaceId,
        latest.lastErrorAt ?? "none",
        latest.lastError,
      ].join(":"),
      lastError: latest.lastError,
      lastErrorAt: latest.lastErrorAt,
      sourceExternalUserId: latest.sourceExternalUserId,
      sourceVersion: latest.sourceVersion,
      workspaceId: latest.workspaceId,
      hasExistingStyle: latest.status === "ready" || latest.version > 0,
    };
  },
});

export const upsertWorkspaceStyleProfile = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    status: styleProfileStatusValidator,
    version: v.number(),
    sourceKey: v.optional(v.string()),
    sourceVersion: v.optional(v.number()),
    sourceExternalUserId: v.optional(v.string()),
    lastAnalyzedAt: v.optional(v.number()),
    sampleCount: v.number(),
    editDiffCount: v.number(),
    promotedMemoryId: v.optional(v.string()),
    lastError: v.optional(v.string()),
    lastErrorAt: v.optional(v.number()),
    waitingForSamples: v.optional(v.boolean()),
    resetStatusUpdatedAt: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    return await upsertWorkspaceStyleProfileOnDb(ctx.db, args);
  },
});

export const patchWorkspaceStyleProfile = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    platform: prospectPlatformValidator,
    patch: v.object({
      status: v.optional(styleProfileStatusValidator),
      version: v.optional(v.number()),
      sourceKey: v.optional(v.string()),
      sourceVersion: v.optional(v.number()),
      sourceExternalUserId: v.optional(v.string()),
      lastAnalyzedAt: v.optional(v.number()),
      sampleCount: v.optional(v.number()),
      editDiffCount: v.optional(v.number()),
      promotedMemoryId: v.optional(v.string()),
      lastError: v.optional(v.string()),
      lastErrorAt: v.optional(v.number()),
      waitingForSamples: v.optional(v.boolean()),
    }),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("workspaceStyleProfiles")
      .withIndex("by_workspace_platform", (q) =>
        q.eq("workspaceId", args.workspaceId).eq("platform", args.platform)
      )
      .first();

    if (!existing) {
      return null;
    }

    const patch = buildChangedPatch(
      existing as unknown as Record<string, unknown>,
      args.patch
    );
    if (!patch) {
      return existing._id;
    }

    const nextPatch: Record<string, unknown> =
      (args.patch.status !== undefined &&
        args.patch.status !== existing.status) ||
      existing.statusUpdatedAt === undefined
        ? { ...patch, statusUpdatedAt: getCurrentUTCTimestamp() }
        : { ...patch };

    if (args.patch.status !== undefined && args.patch.status !== "collecting") {
      nextPatch.waitingForSamples = undefined;
    }

    await ctx.db.patch(existing._id, nextPatch);
    return existing._id;
  },
});

const STALE_STYLE_SYNC_RECOVERY_BATCH_SIZE = 25;

/** Recovers workspace style profiles stuck in collecting or analyzing past the stale timeout. */
export const recoverStaleStyleSyncsInternal = internalMutation({
  args: {},
  returns: v.object({
    checked: v.number(),
    recoveredToReady: v.number(),
    markedFailed: v.number(),
  }),
  handler: async (ctx) => {
    if (areAutonomousJobsPaused()) {
      console.warn(
        "[WorkspaceStyleProfile] Autonomous jobs paused, skipping stale style sync recovery"
      );
      return { checked: 0, recoveredToReady: 0, markedFailed: 0 };
    }

    const now = getCurrentUTCTimestamp();
    const collectingCutoff = now - STYLE_SYNC_COLLECTING_STALE_MS;
    const analyzingCutoff = now - STYLE_SYNC_ANALYZING_STALE_MS;

    const [collectingCandidates, analyzingCandidates] = await Promise.all([
      ctx.db
        .query("workspaceStyleProfiles")
        .withIndex("by_status_waiting_updated_at", (q) =>
          q
            .eq("status", "collecting")
            .eq("waitingForSamples", undefined)
            .lt("statusUpdatedAt", collectingCutoff)
        )
        .take(STALE_STYLE_SYNC_RECOVERY_BATCH_SIZE),
      ctx.db
        .query("workspaceStyleProfiles")
        .withIndex("by_status_waiting_updated_at", (q) =>
          q
            .eq("status", "analyzing")
            .eq("waitingForSamples", undefined)
            .lt("statusUpdatedAt", analyzingCutoff)
        )
        .take(STALE_STYLE_SYNC_RECOVERY_BATCH_SIZE),
    ]);

    let checked = 0;
    let recoveredToReady = 0;
    let markedFailed = 0;

    for (const profile of [...collectingCandidates, ...analyzingCandidates]) {
      checked += 1;
      const recovery = resolveStaleStyleSyncRecovery(profile, now);
      if (!recovery) {
        continue;
      }

      await ctx.db.patch(profile._id, {
        status: recovery.nextStatus,
        statusUpdatedAt: now,
        waitingForSamples: undefined,
        lastError: STYLE_SYNC_TIMEOUT_ERROR,
        lastErrorAt: now,
      });

      if (recovery.nextStatus === "ready") {
        recoveredToReady += 1;
      } else {
        markedFailed += 1;
      }
    }

    return { checked, recoveredToReady, markedFailed };
  },
});
