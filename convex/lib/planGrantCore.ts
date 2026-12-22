import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import { normalizeEmailAddress } from "../../shared/lib/utils/contact/contactUtils";
import {
  PAID_PLAN_TIERS,
  type PlanTier,
  type PaidPlanTier,
} from "./planConstants";

export function resolveGrantExpiry(
  now: number,
  args: { durationDays?: number; expiresAt?: number }
): number {
  if ((args.durationDays === undefined) === (args.expiresAt === undefined)) {
    throw new Error("Provide exactly one of durationDays or expiresAt.");
  }
  if (
    args.durationDays !== undefined &&
    (!Number.isFinite(args.durationDays) || args.durationDays <= 0)
  ) {
    throw new Error("durationDays must be a finite number greater than 0.");
  }
  const expiresAt =
    args.expiresAt ?? now + args.durationDays! * 24 * 60 * 60 * 1000;
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > 8.64e15
  ) {
    throw new Error("Expiry must be a valid future timestamp in milliseconds.");
  }
  return expiresAt;
}

export function getHigherPlanTier(
  paidTier: PlanTier,
  grantTier: PlanTier
): PlanTier {
  const tiers: readonly PlanTier[] = ["free", ...PAID_PLAN_TIERS];
  return tiers.indexOf(grantTier) > tiers.indexOf(paidTier)
    ? grantTier
    : paidTier;
}

export async function getComplimentaryGrant(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">
) {
  return ctx.db
    .query("complimentaryPlanGrants")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export function validateGrantProspectsLimit(
  prospectsLimit: number | undefined
): number | undefined {
  if (prospectsLimit === undefined) return undefined;
  if (!Number.isSafeInteger(prospectsLimit) || prospectsLimit < 1) {
    throw new Error("prospectsLimit must be a positive whole number.");
  }
  return prospectsLimit;
}

export function normalizeGrantEmail(email: string): string {
  const normalized = normalizeEmailAddress(email);
  if (!normalized || !normalized.includes("@")) {
    throw new Error("Email is required.");
  }
  return normalized;
}

export async function getPendingComplimentaryGrant(
  ctx: QueryCtx | MutationCtx,
  email: string
) {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) return null;
  return ctx.db
    .query("pendingComplimentaryPlanGrants")
    .withIndex("by_email", (q) => q.eq("email", normalized))
    .unique();
}

export async function deletePendingComplimentaryGrant(
  ctx: MutationCtx,
  email: string
): Promise<boolean> {
  const existing = await getPendingComplimentaryGrant(ctx, email);
  if (!existing) return false;
  await ctx.db.delete(existing._id);
  return true;
}

export async function replacePendingComplimentaryGrant(
  ctx: MutationCtx,
  grant: {
    email: string;
    tier: PaidPlanTier;
    prospectsLimit?: number;
    durationDays?: number;
    expiresAt?: number;
  }
) {
  const normalizedEmail = normalizeGrantEmail(grant.email);
  const validatedProspectsLimit = validateGrantProspectsLimit(
    grant.prospectsLimit
  );
  const now = getCurrentUTCTimestamp();
  resolveGrantExpiry(now, {
    durationDays: grant.durationDays,
    expiresAt: grant.expiresAt,
  });
  const existing = await getPendingComplimentaryGrant(ctx, normalizedEmail);
  if (existing) await ctx.db.delete(existing._id);
  const record = {
    email: normalizedEmail,
    tier: grant.tier,
    ...(validatedProspectsLimit !== undefined
      ? { prospectsLimit: validatedProspectsLimit }
      : {}),
    ...(grant.durationDays !== undefined
      ? { durationDays: grant.durationDays }
      : {}),
    ...(grant.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
    createdAt: now,
  };
  const grantId = await ctx.db.insert("pendingComplimentaryPlanGrants", record);
  return { _id: grantId, ...record };
}

/** Replacing the document gives every grant a distinct expiration-job identity. */
export async function replaceComplimentaryGrant(
  ctx: MutationCtx,
  grant: {
    userId: Id<"users">;
    tier: PaidPlanTier;
    prospectsLimit?: number;
    expiresAt?: number;
  }
) {
  const validatedProspectsLimit = validateGrantProspectsLimit(
    grant.prospectsLimit
  );
  const existing = await getComplimentaryGrant(ctx, grant.userId);
  if (existing) await ctx.db.delete(existing._id);
  const grantId = await ctx.db.insert("complimentaryPlanGrants", {
    ...grant,
    ...(validatedProspectsLimit !== undefined
      ? { prospectsLimit: validatedProspectsLimit }
      : {}),
    createdAt: getCurrentUTCTimestamp(),
  });
  if (grant.expiresAt !== undefined) {
    await ctx.scheduler.runAt(
      grant.expiresAt,
      internal.testerPlans.expireGrantInternal,
      { grantId }
    );
  }
  return grantId;
}
