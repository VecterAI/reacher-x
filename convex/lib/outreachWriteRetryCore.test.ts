import { describe, expect, test } from "vitest";
import {
  OUTREACH_WRITE_STEP_RETRY_OPTIONS,
  UNCERTAIN_OUTREACH_WRITE_MESSAGE,
  clearUncertainOutreachWriteOutcome,
  hasUncertainOutreachWriteOutcome,
  resolveOutreachWriteFailure,
} from "./outreachWriteRetryCore";

const failure = (
  classification: string,
  retryable: boolean
): {
  classification: string;
  message: string;
  retryable: boolean;
  details?: unknown;
} => ({
  classification,
  message: "boom",
  retryable,
});

describe("outreach write retry safety", () => {
  test("workflow write steps never auto-retry", () => {
    expect(OUTREACH_WRITE_STEP_RETRY_OPTIONS).toEqual({ retry: false });
  });

  test.each(["transient_network", "service_unavailable", "unknown_error"])(
    "reports %s after dispatch as unconfirmed and not retryable",
    (classification) => {
      const resolved = resolveOutreachWriteFailure(
        failure(classification, true),
        true
      );
      expect(resolved.retryable).toBe(false);
      expect(resolved.message).toBe(UNCERTAIN_OUTREACH_WRITE_MESSAGE);
      expect(resolved.details).toEqual({
        uncertainOutcome: true,
        original: "boom",
      });
    }
  );

  test.each(["rate_limited", "reauth_required", "forbidden", "unprocessable"])(
    "keeps confirmed rejection %s unchanged after dispatch",
    (classification) => {
      const input = failure(classification, true);
      expect(resolveOutreachWriteFailure(input, true)).toBe(input);
    }
  );

  test("keeps failures that happened before dispatch unchanged", () => {
    const input = failure("transient_network", true);
    expect(resolveOutreachWriteFailure(input, false)).toBe(input);
  });

  test("detects unconfirmed write outcomes from stored task results", () => {
    expect(
      hasUncertainOutreachWriteOutcome({
        error: {
          classification: "transient_network",
          details: { uncertainOutcome: true, original: "timeout" },
        },
        platform: "twitter",
      })
    ).toBe(true);

    expect(
      hasUncertainOutreachWriteOutcome({
        error: {
          classification: "rate_limited",
          details: { uncertainOutcome: false, original: "429" },
        },
      })
    ).toBe(false);
    expect(hasUncertainOutreachWriteOutcome({ error: {} })).toBe(false);
    expect(hasUncertainOutreachWriteOutcome(undefined)).toBe(false);
    expect(hasUncertainOutreachWriteOutcome("not-an-object")).toBe(false);
  });

  test("clears uncertainOutcome while preserving original details", () => {
    const original = {
      error: {
        classification: "transient_network",
        message: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
        retryable: false,
        details: { uncertainOutcome: true, original: "timeout" },
      },
      platform: "linkedin",
    };

    expect(clearUncertainOutreachWriteOutcome(original)).toEqual({
      error: {
        classification: "transient_network",
        message: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
        retryable: false,
        details: { uncertainOutcome: false, original: "timeout" },
      },
      platform: "linkedin",
    });

    const unchanged = { error: { classification: "rate_limited" } };
    expect(clearUncertainOutreachWriteOutcome(unchanged)).toBe(unchanged);
  });
});
