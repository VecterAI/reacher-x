import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./lib/functionBuilders";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import { normalizeEmailAddress } from "../shared/lib/utils/contact/contactUtils";
import { PLAN_LIMITS } from "./lib/planConstants";
import {
  claimPendingComplimentaryGrantForUser,
  refreshUserPlanFromBilling,
} from "./lib/planTransitionCore";
import { areAutonomousJobsPaused } from "./lib/autonomousJobHelpers";
import {
  deletePendingComplimentaryGrant,
  getComplimentaryGrant,
  getPendingComplimentaryGrant,
  normalizeGrantEmail,
  replaceComplimentaryGrant,
  replacePendingComplimentaryGrant,
  resolveGrantExpiry,
  validateGrantProspectsLimit,
} from "./lib/planGrantCore";
import {
  paidPlanTierValidator,
  testerPlanSummaryValidator,
} from "./validators";

async function getUserByEmail(ctx: QueryCtx | MutationCtx, email: string) {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) throw new Error("Email is required.");
  const exact = email.trim();
  const user = await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", exact))
    .unique();
  if (user || exact === normalized) return user;
  return ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", normalized))
    .unique();
}

async function getTesterPlanSummary(
  ctx: QueryCtx | MutationCtx,
  user: Doc<"users">
) {
  const [plan, grant] = await Promise.all([
    ctx.db
      .query("userPlans")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first(),
    getComplimentaryGrant(ctx, user._id),
  ]);
  return {
    userId: user._id,
    pending: false as const,
    email: user.email,
    tier: plan?.tier ?? "free",
    prospectsLimit: plan?.prospectsLimit ?? PLAN_LIMITS.free.prospectsLimit,
    workspacesLimit: plan?.workspacesLimit ?? PLAN_LIMITS.free.workspacesLimit,
    externalSubscriptionId: plan?.externalSubscriptionId,
    expiresAt: plan?.expiresAt,
    updatedAt: plan?.updatedAt,
    complimentaryGrant: grant
      ? {
          tier: grant.tier,
          prospectsLimit: grant.prospectsLimit,
          expiresAt: grant.expiresAt,
        }
      : null,
  };
}

function buildPendingTesterPlanSummary(
  pending: Omit<Doc<"pendingComplimentaryPlanGrants">, "_id" | "_creationTime">
) {
  return {
    pending: true as const,
    email: pending.email,
    tier: pending.tier,
    prospectsLimit:
      pending.prospectsLimit ?? PLAN_LIMITS[pending.tier].prospectsLimit,
    workspacesLimit: PLAN_LIMITS[pending.tier].workspacesLimit,
    expiresAt: pending.expiresAt,
    updatedAt: pending.createdAt,
    complimentaryGrant: {
      tier: pending.tier,
      ...(pending.prospectsLimit !== undefined
        ? { prospectsLimit: pending.prospectsLimit }
        : {}),
      ...(pending.durationDays !== undefined
        ? { durationDays: pending.durationDays }
        : {}),
      ...(pending.expiresAt !== undefined
        ? { expiresAt: pending.expiresAt }
        : {}),
    },
  };
}

export const getTesterPlanByEmail = internalQuery({
  args: { email: v.string() },
  returns: v.union(testerPlanSummaryValidator, v.null()),
  handler: async (ctx, args) => {
    const user = await getUserByEmail(ctx, args.email);
    if (user) return getTesterPlanSummary(ctx, user);
    const pending = await getPendingComplimentaryGrant(ctx, args.email);
    if (
      !pending ||
      (pending.expiresAt !== undefined &&
        pending.expiresAt <= getCurrentUTCTimestamp())
    ) {
      return null;
    }
    return buildPendingTesterPlanSummary(pending);
  },
});

/**
 * Grants complimentary access immediately for existing users, or stores a
 * pending grant by normalized email for users who have not signed up yet.
 * Relative durationDays start at claim time for pending grants.
 */
export const grantTesterPlanByEmail = internalMutation({
  args: {
    email: v.string(),
    tier: paidPlanTierValidator,
    prospectsLimit: v.optional(v.number()),
    durationDays: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  },
  returns: v.object({
    success: v.literal(true),
    ...testerPlanSummaryValidator.fields,
  }),
  handler: async (ctx, args) => {
    const normalizedEmail = normalizeGrantEmail(args.email);
    validateGrantProspectsLimit(args.prospectsLimit);
    const expiresAt = resolveGrantExpiry(getCurrentUTCTimestamp(), args);
    const user = await getUserByEmail(ctx, args.email);
    if (user) {
      await replaceComplimentaryGrant(ctx, {
        userId: user._id,
        tier: args.tier,
        prospectsLimit: args.prospectsLimit,
        expiresAt,
      });
      await deletePendingComplimentaryGrant(ctx, normalizedEmail);
      await refreshUserPlanFromBilling(ctx, user._id);
      return {
        success: true as const,
        ...(await getTesterPlanSummary(ctx, user)),
      };
    }
    const pending = await replacePendingComplimentaryGrant(ctx, {
      email: normalizedEmail,
      tier: args.tier,
      prospectsLimit: args.prospectsLimit,
      durationDays: args.durationDays,
      expiresAt: args.expiresAt,
    });
    return {
      success: true as const,
      ...buildPendingTesterPlanSummary(pending),
    };
  },
});

export const revokeTesterPlanByEmail = internalMutation({
  args: { email: v.string() },
  returns: v.object({
    success: v.literal(true),
    ...testerPlanSummaryValidator.fields,
  }),
  handler: async (ctx, args) => {
    const normalizedEmail = normalizeGrantEmail(args.email);
    const user = await getUserByEmail(ctx, args.email);
    if (user) {
      const grant = await getComplimentaryGrant(ctx, user._id);
      if (grant) await ctx.db.delete(grant._id);
      await deletePendingComplimentaryGrant(ctx, normalizedEmail);
      await refreshUserPlanFromBilling(ctx, user._id);
      return {
        success: true as const,
        ...(await getTesterPlanSummary(ctx, user)),
      };
    }
    const deleted = await deletePendingComplimentaryGrant(ctx, normalizedEmail);
    if (!deleted) {
      throw new Error(
        `User or pending grant not found for email: ${args.email}`
      );
    }
    return {
      success: true as const,
      pending: false as const,
      email: normalizedEmail,
      tier: "free" as const,
      prospectsLimit: PLAN_LIMITS.free.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.free.workspacesLimit,
      complimentaryGrant: null,
    };
  },
});

export const claimPendingGrantForVerifiedEmailInternal = internalMutation({
  args: {
    userId: v.id("users"),
    workosUserId: v.string(),
    verifiedEmail: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    const normalizedVerified = normalizeEmailAddress(args.verifiedEmail);
    if (
      !user ||
      user.workosUserId !== args.workosUserId ||
      !normalizedVerified ||
      normalizeEmailAddress(user.email) !== normalizedVerified
    ) {
      return false;
    }
    return await claimPendingComplimentaryGrantForUser(ctx, {
      userId: user._id,
      email: normalizedVerified,
    });
  },
});

/** Verifies email ownership with WorkOS when AuthKit JWTs omit email claims. */
export const verifyAndClaimPendingGrantInternal = internalAction({
  args: {
    userId: v.id("users"),
    workosUserId: v.string(),
  },
  returns: v.object({
    claimed: v.boolean(),
    reason: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{ claimed: boolean; reason?: string }> => {
    const apiKey = process.env.WORKOS_API_KEY?.trim();
    if (!apiKey) {
      console.warn(
        "[TesterPlans] WORKOS_API_KEY is not configured in Convex; cannot verify pending grant email for WorkOS user."
      );
      return { claimed: false, reason: "missing_workos_api_key" };
    }
    let response: Response;
    try {
      response = await fetch(
        `https://api.workos.com/user_management/users/${encodeURIComponent(args.workosUserId)}`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
        }
      );
    } catch {
      console.warn(
        "[TesterPlans] Failed to contact WorkOS to verify pending grant email."
      );
      return { claimed: false, reason: "workos_lookup_failed" };
    }
    if (!response.ok) {
      console.warn(
        `[TesterPlans] WorkOS user lookup failed with status ${response.status} while verifying pending grant email.`
      );
      return { claimed: false, reason: "workos_lookup_failed" };
    }
    const payload = (await response.json()) as {
      email?: unknown;
      email_verified?: unknown;
    };
    const verifiedEmail =
      payload.email_verified === true && typeof payload.email === "string"
        ? normalizeEmailAddress(payload.email)
        : undefined;
    if (!verifiedEmail) {
      return { claimed: false, reason: "email_unverified" };
    }
    const claimed: boolean = await ctx.runMutation(
      internal.testerPlans.claimPendingGrantForVerifiedEmailInternal,
      {
        userId: args.userId,
        workosUserId: args.workosUserId,
        verifiedEmail,
      }
    );
    return { claimed };
  },
});

export const expireGrantInternal = internalMutation({
  args: { grantId: v.id("complimentaryPlanGrants") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const grant = await ctx.db.get(args.grantId);
    if (!grant || grant.expiresAt === undefined) return null;
    if (grant.expiresAt > getCurrentUTCTimestamp()) {
      await ctx.scheduler.runAt(
        grant.expiresAt,
        internal.testerPlans.expireGrantInternal,
        args
      );
      return null;
    }
    await ctx.db.delete(grant._id);
    if (await ctx.db.get(grant.userId)) {
      await refreshUserPlanFromBilling(ctx, grant.userId);
    }
    return null;
  },
});

/** Bounded repair if a scheduled mutation failed because of a deployment bug. */
export const recoverExpiredGrantsInternal = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (areAutonomousJobsPaused()) {
      console.warn(
        "[TesterPlans] Autonomous jobs paused, skipping expired grant recovery"
      );
      return null;
    }
    const now = getCurrentUTCTimestamp();
    const grants = await ctx.db
      .query("complimentaryPlanGrants")
      .withIndex("by_expiresAt", (q) =>
        q.gt("expiresAt", undefined).lte("expiresAt", now)
      )
      .take(100);
    for (const grant of grants) {
      await ctx.scheduler.runAfter(
        0,
        internal.testerPlans.expireGrantInternal,
        { grantId: grant._id }
      );
    }
    const expiredPendingGrants = await ctx.db
      .query("pendingComplimentaryPlanGrants")
      .withIndex("by_expiresAt", (q) =>
        q.gt("expiresAt", undefined).lte("expiresAt", now)
      )
      .take(100);
    for (const pending of expiredPendingGrants) {
      await ctx.db.delete(pending._id);
    }
    return null;
  },
});
