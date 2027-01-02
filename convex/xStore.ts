import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internalMutation, internalQuery } from "./lib/functionBuilders";
import { buildChangedPatchWithUpdatedAt } from "./lib/patchHelpers";
import { isStaleMissingScopeReconnectAccount } from "./lib/xConnectionStateCore";
import { normalizeXScopes } from "./lib/xScopes";
import {
  xAccountStatusValidator,
  xActivityAuthModeValidator,
  xActivitySubscriptionStatusValidator,
  xSubscriptionTypeValidator,
} from "./validators";

export const getXAccountForUserInternal = internalQuery({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, { userId }) => {
    return await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
  },
});

export const getXAccountByXUserIdInternal = internalQuery({
  args: {
    xUserId: v.string(),
  },
  handler: async (ctx, { xUserId }) => {
    return await ctx.db
      .query("xAccounts")
      .withIndex("by_x_user_id", (q) => q.eq("xUserId", xUserId))
      .first();
  },
});

/** Bounded account pages for scheduled subscription reconciliation. */
export const listConnectedXAccountUserIdsInternal = internalQuery({
  args: {
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("xAccounts")
      .withIndex("by_status", (q) => q.eq("status", "connected"))
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page.map((account) => account.userId),
    };
  },
});

export const upsertXAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
    xUserId: v.string(),
    styleSourceKey: v.optional(v.string()),
    styleSourceVersion: v.optional(v.number()),
    styleSourceSwitchedAt: v.optional(v.number()),
    username: v.string(),
    displayName: v.optional(v.string()),
    profileImageUrl: v.optional(v.string()),
    accessToken: v.string(),
    refreshToken: v.optional(v.string()),
    expiresAt: v.number(),
    grantedScopes: v.array(v.string()),
    tokenType: v.string(),
    status: xAccountStatusValidator,
    lastVerifiedAt: v.optional(v.number()),
    lastRefreshAttemptAt: v.optional(v.number()),
    lastRefreshError: v.optional(v.string()),
    xSubscriptionType: v.optional(xSubscriptionTypeValidator),
    xSubscriptionUpdatedAt: v.optional(v.number()),
    xVerified: v.optional(v.boolean()),
    activitySubscriptionStatus: v.optional(
      xActivitySubscriptionStatusValidator
    ),
    activitySubscriptionsEnsuredAt: v.optional(v.number()),
    activitySubscriptionsLastAttemptAt: v.optional(v.number()),
    activitySubscriptionsNextRetryAt: v.optional(v.number()),
    activitySubscriptionsLastError: v.optional(v.string()),
    activitySubscriptionsLastAuthMode: v.optional(xActivityAuthModeValidator),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();

    const payload = {
      userId: args.userId,
      xUserId: args.xUserId,
      styleSourceKey: args.styleSourceKey,
      styleSourceVersion: args.styleSourceVersion,
      styleSourceSwitchedAt: args.styleSourceSwitchedAt,
      username: args.username,
      displayName: args.displayName,
      profileImageUrl: args.profileImageUrl,
      accessToken: args.accessToken,
      refreshToken: args.refreshToken,
      expiresAt: args.expiresAt,
      grantedScopes: args.grantedScopes,
      tokenType: args.tokenType,
      status: args.status,
      lastVerifiedAt: args.lastVerifiedAt,
      lastRefreshAttemptAt: args.lastRefreshAttemptAt,
      lastRefreshError: args.lastRefreshError,
      xSubscriptionType: args.xSubscriptionType,
      xSubscriptionUpdatedAt: args.xSubscriptionUpdatedAt,
      xVerified: args.xVerified,
      activitySubscriptionStatus:
        args.activitySubscriptionStatus ?? existing?.activitySubscriptionStatus,
      activitySubscriptionsEnsuredAt:
        args.activitySubscriptionsEnsuredAt ??
        existing?.activitySubscriptionsEnsuredAt,
      activitySubscriptionsLastAttemptAt:
        args.activitySubscriptionsLastAttemptAt ??
        existing?.activitySubscriptionsLastAttemptAt,
      activitySubscriptionsNextRetryAt:
        args.activitySubscriptionsNextRetryAt ??
        existing?.activitySubscriptionsNextRetryAt,
      activitySubscriptionsLastError:
        args.activitySubscriptionsLastError ??
        existing?.activitySubscriptionsLastError,
      activitySubscriptionsLastAuthMode:
        args.activitySubscriptionsLastAuthMode ??
        existing?.activitySubscriptionsLastAuthMode,
      updatedAt: args.now,
    };

    if (existing) {
      const patch = buildChangedPatchWithUpdatedAt(
        existing as unknown as Record<string, unknown>,
        payload,
        args.now
      );
      if (patch) {
        await ctx.db.patch(existing._id, patch);
      }
      return existing._id;
    }

    return await ctx.db.insert("xAccounts", payload);
  },
});

export const patchXAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
    patch: v.any(),
  },
  handler: async (ctx, { userId, patch }) => {
    const existing = await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();

    if (!existing) {
      return null;
    }

    const normalizedPatch = {
      ...(patch as Record<string, unknown>),
    };
    // `undefined` does not survive Convex function argument serialization.
    // Clear capability-specific errors inside the mutation that owns the DB
    // write whenever that capability has just been verified healthy.
    if (
      normalizedPatch.status === "connected" &&
      normalizedPatch.lastRefreshError === undefined
    ) {
      normalizedPatch.lastRefreshError = undefined;
    }
    if (normalizedPatch.dmActivitySubscriptionStatus === "healthy") {
      normalizedPatch.dmActivitySubscriptionsLastError = undefined;
    }
    if (normalizedPatch.postActivitySubscriptionStatus === "healthy") {
      normalizedPatch.postActivitySubscriptionsLastError = undefined;
    }

    await ctx.db.patch(existing._id, normalizedPatch);
    return existing._id;
  },
});

/** Atomically repairs an xAccounts row stuck in reconnect_required solely due to a scope alias. */
export const repairStaleMissingScopeXAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
    now: v.number(),
  },
  handler: async (ctx, { userId, now }) => {
    const existing = await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();

    if (!existing || !isStaleMissingScopeReconnectAccount(existing)) {
      return { repaired: false as const, account: existing };
    }

    const nextStatus =
      existing.expiresAt > now ? ("connected" as const) : ("expired" as const);
    const grantedScopes = normalizeXScopes(existing.grantedScopes ?? []);

    await ctx.db.patch(existing._id, {
      status: nextStatus,
      grantedScopes,
      lastRefreshError: undefined,
      updatedAt: now,
    });

    return {
      repaired: true as const,
      account: {
        ...existing,
        status: nextStatus,
        grantedScopes,
        lastRefreshError: undefined,
        updatedAt: now,
      },
    };
  },
});

export const deleteXAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, { userId }) => {
    const existing = await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();

    if (!existing) {
      return { deleted: false as const };
    }

    await ctx.db.delete(existing._id);
    return { deleted: true as const };
  },
});

export const disconnectXAccountInternal = internalMutation({
  args: {
    userId: v.id("users"),
    now: v.number(),
  },
  handler: async (ctx, { userId, now }) => {
    const existing = await ctx.db
      .query("xAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();

    if (!existing) {
      return { disconnected: false as const };
    }

    const patch = buildChangedPatchWithUpdatedAt(
      existing as unknown as Record<string, unknown>,
      {
        accessToken: "",
        refreshToken: undefined,
        expiresAt: 0,
        grantedScopes: [],
        status: "disconnected" as const,
        lastVerifiedAt: undefined,
        lastRefreshAttemptAt: undefined,
        lastRefreshError: undefined,
        activitySubscriptionStatus: undefined,
        activitySubscriptionsEnsuredAt: undefined,
        activitySubscriptionsLastAttemptAt: undefined,
        activitySubscriptionsNextRetryAt: undefined,
        activitySubscriptionsLastError: undefined,
        activitySubscriptionsLastAuthMode: undefined,
        dmActivitySubscriptionStatus: undefined,
        dmActivitySubscriptionsEnsuredAt: undefined,
        dmActivitySubscriptionsLastAttemptAt: undefined,
        dmActivitySubscriptionsNextRetryAt: undefined,
        dmActivitySubscriptionsLastError: undefined,
        dmActivitySubscriptionsLastAuthMode: undefined,
        postActivitySubscriptionStatus: undefined,
        postActivitySubscriptionsEnsuredAt: undefined,
        postActivitySubscriptionsLastAttemptAt: undefined,
        postActivitySubscriptionsNextRetryAt: undefined,
        postActivitySubscriptionsLastError: undefined,
        postActivitySubscriptionsLastAuthMode: undefined,
        updatedAt: now,
      },
      now
    );

    if (patch) {
      await ctx.db.patch(existing._id, patch);
    }

    return { disconnected: true as const };
  },
});

export const createXAuthSessionInternal = internalMutation({
  args: {
    userId: v.id("users"),
    state: v.string(),
    redirectUri: v.string(),
    codeVerifier: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("xAuthSessions", args);
  },
});

export const getXAuthSessionByStateInternal = internalQuery({
  args: {
    state: v.string(),
  },
  handler: async (ctx, { state }) => {
    return await ctx.db
      .query("xAuthSessions")
      .withIndex("by_state", (q) => q.eq("state", state))
      .first();
  },
});

export const completeXAuthSessionInternal = internalMutation({
  args: {
    sessionId: v.id("xAuthSessions"),
    completedAt: v.number(),
  },
  handler: async (ctx, { sessionId, completedAt }) => {
    await ctx.db.patch(sessionId, {
      completedAt,
    });
  },
});
