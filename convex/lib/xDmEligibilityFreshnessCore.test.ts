import { describe, expect, test } from "vitest";
import {
  getDmEligibilityEvidenceTimestamp,
  isFreshCachedDmEligibility,
  resolveFallbackDmReceivesYourDm,
  resolveFreshCachedDmRestriction,
  X_DM_ELIGIBILITY_FRESH_MS,
} from "./xDmEligibilityFreshnessCore";

const NOW = 1_000_000;

describe("X DM eligibility freshness fallback", () => {
  test("never trusts a stored positive when live provider evidence is stale or absent", () => {
    expect(
      resolveFallbackDmReceivesYourDm({
        storedCanDm: true,
        conversation: undefined,
        now: NOW,
      })
    ).toBeUndefined();

    expect(
      resolveFallbackDmReceivesYourDm({
        storedCanDm: true,
        conversation: {
          eligibilityEnabled: true,
          eligibilityReasonCode: "eligible",
          eligibilityCheckedAt: NOW - X_DM_ELIGIBILITY_FRESH_MS - 1,
        },
        now: NOW,
      })
    ).toBeUndefined();
  });

  test("keeps explicit stored negatives blocking", () => {
    expect(
      resolveFallbackDmReceivesYourDm({
        storedCanDm: false,
        conversation: {
          eligibilityEnabled: true,
          eligibilityReasonCode: "eligible",
          eligibilityCheckedAt: NOW,
        },
        now: NOW,
      })
    ).toBe(false);
  });

  test("trusts recent cached live evidence", () => {
    expect(
      resolveFallbackDmReceivesYourDm({
        storedCanDm: true,
        conversation: {
          eligibilityEnabled: true,
          eligibilityReasonCode: "eligible",
          eligibilityCheckedAt: NOW - 10_000,
        },
        now: NOW,
      })
    ).toBe(true);

    expect(
      resolveFallbackDmReceivesYourDm({
        conversation: {
          eligibilityEnabled: false,
          eligibilityReasonCode: "not_allowed",
          lastSyncSuccessAt: NOW - 10_000,
        },
        now: NOW,
      })
    ).toBe(false);
  });

  test("does not let a future timestamp extend evidence freshness", () => {
    expect(
      isFreshCachedDmEligibility({
        conversation: {
          eligibilityCheckedAt: NOW + 1_000,
        },
        now: NOW,
      })
    ).toBe(false);
  });

  test("uses eligibilityCheckedAt before legacy lastSyncSuccessAt", () => {
    const conversation = {
      eligibilityCheckedAt: NOW - 5_000,
      lastSyncSuccessAt: NOW - 500_000,
    };
    expect(getDmEligibilityEvidenceTimestamp(conversation)).toBe(NOW - 5_000);
    expect(isFreshCachedDmEligibility({ conversation, now: NOW })).toBe(true);
  });

  test("only carries subscription restriction while cached evidence is fresh", () => {
    expect(
      resolveFreshCachedDmRestriction({
        conversation: {
          eligibilityEnabled: false,
          eligibilityReasonCode: "subscription_required",
          eligibilityCheckedAt: NOW - 1_000,
        },
        now: NOW,
      })
    ).toBe("subscription_required");

    expect(
      resolveFreshCachedDmRestriction({
        conversation: {
          eligibilityEnabled: false,
          eligibilityReasonCode: "subscription_required",
          eligibilityCheckedAt: NOW - X_DM_ELIGIBILITY_FRESH_MS - 1,
        },
        now: NOW,
      })
    ).toBeUndefined();
  });
});
