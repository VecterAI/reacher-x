export const X_DM_ELIGIBILITY_FRESH_MS = 60_000;

export type CachedDmEligibilityEvidence = {
  eligibilityEnabled?: boolean;
  eligibilityReasonCode?: string;
  eligibilityCheckedAt?: number;
  lastSyncSuccessAt?: number;
};

export type CachedDmRestriction = "subscription_required";

/**
 * Eligibility is persisted from a live provider profile read. Older snapshots
 * only carry `lastSyncSuccessAt`; treat that as the evidence timestamp so
 * existing records do not become permanently unusable after deploy.
 */
export function getDmEligibilityEvidenceTimestamp(
  conversation: CachedDmEligibilityEvidence | null | undefined
): number | undefined {
  if (typeof conversation?.eligibilityCheckedAt === "number") {
    return conversation.eligibilityCheckedAt;
  }
  if (typeof conversation?.lastSyncSuccessAt === "number") {
    return conversation.lastSyncSuccessAt;
  }
  return undefined;
}

export function isFreshCachedDmEligibility(args: {
  conversation?: CachedDmEligibilityEvidence | null;
  now: number;
  maxAgeMs?: number;
}): boolean {
  const timestamp = getDmEligibilityEvidenceTimestamp(args.conversation);
  if (
    typeof timestamp !== "number" ||
    !Number.isFinite(timestamp) ||
    timestamp > args.now
  ) {
    return false;
  }
  return args.now - timestamp <= (args.maxAgeMs ?? X_DM_ELIGIBILITY_FRESH_MS);
}

/**
 * Resolve a safe fallback DM eligibility value when a live X/Twitter profile
 * lookup cannot run or fails.
 *
 * Explicit stored negatives remain blocking (failing closed is safe), but a
 * stored positive is never trusted indefinitely: it requires recent cached
 * provider evidence. Otherwise the caller gets `undefined`, which renders as
 * "unknown" and keeps sending disabled until eligibility is rechecked.
 */
export function resolveFallbackDmReceivesYourDm(args: {
  storedCanDm?: boolean;
  conversation?: CachedDmEligibilityEvidence | null;
  now: number;
  maxAgeMs?: number;
}): boolean | undefined {
  if (args.storedCanDm === false) {
    return false;
  }
  const conversation = args.conversation;
  if (!isFreshCachedDmEligibility({ ...args, conversation })) {
    return undefined;
  }
  if (
    conversation?.eligibilityReasonCode === "eligible" &&
    conversation?.eligibilityEnabled === true
  ) {
    return true;
  }
  if (
    conversation?.eligibilityReasonCode === "not_allowed" &&
    conversation?.eligibilityEnabled === false
  ) {
    return false;
  }
  return undefined;
}

export function resolveFreshCachedDmRestriction(args: {
  conversation?: CachedDmEligibilityEvidence | null;
  now: number;
  maxAgeMs?: number;
}): CachedDmRestriction | undefined {
  const conversation = args.conversation;
  if (
    conversation?.eligibilityReasonCode === "subscription_required" &&
    conversation?.eligibilityEnabled === false &&
    isFreshCachedDmEligibility({ ...args, conversation })
  ) {
    return "subscription_required";
  }
  return undefined;
}
