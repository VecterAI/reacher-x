import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { internalQuery, mutation, query } from "./lib/functionBuilders";
import type { ViewerIdentity } from "./lib/accessHelpers";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import { normalizeEmailAddress } from "../shared/lib/utils/contact/contactUtils";
import { getPendingComplimentaryGrant } from "./lib/planGrantCore";
import { claimPendingComplimentaryGrantForUser } from "./lib/planTransitionCore";
import {
  createOrUpdateUserArgsValidator,
  getUserByWorkosIdArgsValidator,
  getUserByIdArgsValidator,
} from "./validators";
import { v, type Infer } from "convex/values";

export type UpsertViewerUserArgs = Infer<
  typeof createOrUpdateUserArgsValidator
>;

/**
 * Create or update the viewer's mirrored user record and claim any matching
 * complimentary plan grant. Shared by `createOrUpdateUser` and post-auth
 * bootstrap so both stay consistent.
 */
export async function upsertViewerUser(
  ctx: MutationCtx,
  identity: ViewerIdentity,
  args: UpsertViewerUserArgs
) {
  if (identity.subject !== args.workosUserId) {
    throw new Error("Authenticated user does not match the requested user");
  }

  // Check if user already exists
  const existingUser = await ctx.db
    .query("users")
    .withIndex("by_workos_user_id", (q) =>
      q.eq("workosUserId", args.workosUserId)
    )
    .first();

  const normalizedArgsEmail = normalizeEmailAddress(args.email);
  let userId;
  if (existingUser) {
    // Update existing user without altering existing email casing.
    await ctx.db.patch(existingUser._id, {
      email: args.email,
      firstName: args.firstName,
      lastName: args.lastName,
      profileImageUrl: args.profileImageUrl,
    });
    userId = existingUser._id;
  } else {
    // Create new user with normalized email so email-based lookups match reliably.
    userId = await ctx.db.insert("users", {
      workosUserId: args.workosUserId,
      email: normalizedArgsEmail ?? args.email,
      firstName: args.firstName,
      lastName: args.lastName,
      profileImageUrl: args.profileImageUrl,
    });
  }

  const pendingGrant = normalizedArgsEmail
    ? await getPendingComplimentaryGrant(ctx, normalizedArgsEmail)
    : null;
  if (pendingGrant) {
    const identityEmail =
      typeof identity.email === "string"
        ? normalizeEmailAddress(identity.email)
        : undefined;
    if (identityEmail !== undefined) {
      if (
        identity.emailVerified === true &&
        identityEmail === pendingGrant.email
      ) {
        await claimPendingComplimentaryGrantForUser(ctx, {
          userId,
          email: identityEmail,
        });
      } else if (
        identityEmail === pendingGrant.email &&
        identity.emailVerified === undefined
      ) {
        await ctx.scheduler.runAfter(
          0,
          internal.testerPlans.verifyAndClaimPendingGrantInternal,
          { userId, workosUserId: args.workosUserId }
        );
      }
    } else {
      await ctx.scheduler.runAfter(
        0,
        internal.testerPlans.verifyAndClaimPendingGrantInternal,
        { userId, workosUserId: args.workosUserId }
      );
    }
  }

  return userId;
}

// ============================================================================
// Internal Queries (for use by actions)
// ============================================================================

/**
 * Internal query to get user by WorkOS ID.
 * Used by actions that need to look up users.
 */
export const getUserByWorkosIdInternal = internalQuery({
  args: getUserByWorkosIdArgsValidator,
  handler: async (ctx, args) => {
    return await ctx.db
      .query("users")
      .withIndex("by_workos_user_id", (q) =>
        q.eq("workosUserId", args.workosUserId)
      )
      .first();
  },
});

// ============================================================================
// Public Mutations & Queries
// ============================================================================

export const createOrUpdateUser = mutation({
  args: createOrUpdateUserArgsValidator,
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Not authenticated");
    }
    return await upsertViewerUser(ctx, identity, args);
  },
});

export const getUserByWorkosId = query({
  args: getUserByWorkosIdArgsValidator,
  handler: async (ctx, args) => {
    return await ctx.db
      .query("users")
      .withIndex("by_workos_user_id", (q) =>
        q.eq("workosUserId", args.workosUserId)
      )
      .first();
  },
});

/**
 * Get user by email address.
 * Used by Polar webhook handlers to find users from subscription events.
 */
export const getUserByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .first();
  },
});

export const getUserById = query({
  args: getUserByIdArgsValidator,
  handler: async (ctx, args) => {
    return await ctx.db.get(args.userId);
  },
});

export const getUserByIdInternal = internalQuery({
  args: getUserByIdArgsValidator,
  handler: async (ctx, args) => {
    return await ctx.db.get(args.userId);
  },
});

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return null;
    }

    // Try to find user by WorkOS user ID
    return await ctx.db
      .query("users")
      .withIndex("by_workos_user_id", (q) =>
        q.eq("workosUserId", identity.subject)
      )
      .first();
  },
});

// Marks onboarding as completed for the current user
export const setOnboardingCompleted = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Not authenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_workos_user_id", (q) =>
        q.eq("workosUserId", identity.subject)
      )
      .first();

    if (!user) {
      throw new Error("User not found");
    }

    await ctx.db.patch(user._id, {
      onboardingCompletedAt: getCurrentUTCTimestamp(),
    });
    return user._id;
  },
});

// Persist cross-device tour state
export const setTourState = mutation({
  args: {
    tour: v.string(),
    state: v.any(),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("by_workos_user_id", (q) =>
        q.eq("workosUserId", identity.subject)
      )
      .first();
    if (!user) throw new Error("User not found");

    const nextState = {
      ...user.tourState,
      [args.tour]: args.state,
    } as Record<string, unknown>;
    await ctx.db.patch(user._id, { tourState: nextState });
    return true;
  },
});
