import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { PLAN_LIMITS, type PlanTier } from "./planConstants";
import type { PolarSubscriptionLike } from "./planCycleUtils";
import { upgradePlan } from "./planCore";
import { reconcilePlanUsageForUser } from "./planUsageCore";
import { scheduleWorkspaceCapacityReconciliationForUser } from "./workspaceCapacityCore";
import {
  getComplimentaryGrant,
  getHigherPlanTier,
  getPendingComplimentaryGrant,
  replaceComplimentaryGrant,
  resolveGrantExpiry,
} from "./planGrantCore";
import { normalizeEmailAddress } from "../../shared/lib/utils/contact/contactUtils";
import {
  getCurrentUTCTimestamp,
  parseIsoToTimestamp,
} from "../../shared/lib/utils/time/timeUtils";
import { getPolarPlanTier, hasPolarPlanAccess } from "./polarPlanHelpers";

/** Resolve billing from Polar's persisted subscription, never a saved old tier. */
export async function refreshUserPlanFromBilling(
  ctx: MutationCtx,
  userId: Id<"users">
) {
  const subscription = await ctx.runQuery(
    components.polar.lib.getCurrentSubscription,
    { userId }
  );
  const hasAccess = hasPolarPlanAccess(subscription?.status);
  await applyPlanTransition(ctx, {
    userId,
    tier: hasAccess ? getPolarPlanTier(subscription?.productId) : "free",
    subscription: hasAccess ? subscription : null,
    externalSubscriptionId: hasAccess ? subscription?.id : undefined,
    expiresAt:
      hasAccess && subscription?.currentPeriodEnd
        ? parseIsoToTimestamp(subscription.currentPeriodEnd)
        : undefined,
    polarCustomerId: hasAccess ? subscription?.customerId : undefined,
  });
}

/**
 * Canonical trusted plan transition. Callers must establish billing or admin
 * authorization before invoking this helper.
 */
export async function applyPlanTransition(
  ctx: MutationCtx,
  args: {
    userId: Id<"users">;
    tier: PlanTier;
    subscription: PolarSubscriptionLike;
    externalSubscriptionId?: string;
    expiresAt?: number;
    polarCustomerId?: string;
  }
) {
  const grant = await getComplimentaryGrant(ctx, args.userId);
  const grantActive =
    grant &&
    (grant.expiresAt === undefined ||
      grant.expiresAt > getCurrentUTCTimestamp());
  // A billing callback can arrive before a delayed expiration job. Keep the
  // displayed grant and effective access consistent within this transaction.
  if (grant && !grantActive) await ctx.db.delete(grant._id);
  const tier = grantActive
    ? getHigherPlanTier(args.tier, grant.tier)
    : args.tier;
  const grantRaisesTier = Boolean(grantActive && tier !== args.tier);
  const paidProspectsLimit = PLAN_LIMITS[args.tier].prospectsLimit;
  const grantProspectsLimit = grant?.prospectsLimit;
  // Never let a capped complimentary grant reduce a user's paid match allowance.
  const customProspectsLimit =
    grantRaisesTier && grantProspectsLimit !== undefined
      ? paidProspectsLimit === -1
        ? undefined
        : Math.max(paidProspectsLimit, grantProspectsLimit)
      : undefined;
  await upgradePlan(
    ctx,
    args.userId,
    tier,
    args.externalSubscriptionId,
    args.expiresAt,
    args.polarCustomerId,
    args.tier,
    customProspectsLimit
  );

  await reconcilePlanUsageForUser(ctx, {
    userId: args.userId,
    subscription: args.subscription,
  });

  await ctx.runMutation(
    internal.workspaces.reconcileWorkspaceEntitlementsForUserInternal,
    { userId: args.userId }
  );

  await scheduleWorkspaceCapacityReconciliationForUser(ctx, args.userId);
}

/**
 * Atomically claims a pending pre-signup grant for a verified email address.
 * Relative durationDays start counting from claim time, not pre-grant time.
 */
export async function claimPendingComplimentaryGrantForUser(
  ctx: MutationCtx,
  args: { userId: Id<"users">; email: string }
): Promise<boolean> {
  const normalized = normalizeEmailAddress(args.email);
  if (!normalized) return false;
  const pending = await getPendingComplimentaryGrant(ctx, normalized);
  if (!pending) return false;
  await ctx.db.delete(pending._id);

  const now = getCurrentUTCTimestamp();
  if (pending.expiresAt !== undefined && pending.expiresAt <= now) {
    return false;
  }
  const expiresAt =
    pending.expiresAt !== undefined
      ? pending.expiresAt
      : pending.durationDays !== undefined
        ? resolveGrantExpiry(now, { durationDays: pending.durationDays })
        : undefined;
  if (expiresAt === undefined) {
    return false;
  }

  await replaceComplimentaryGrant(ctx, {
    userId: args.userId,
    tier: pending.tier,
    prospectsLimit: pending.prospectsLimit,
    expiresAt,
  });
  await refreshUserPlanFromBilling(ctx, args.userId);
  return true;
}
