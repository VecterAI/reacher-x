export type OutreachWriteTaskType = "comment" | "react" | "dm";

/**
 * External outreach writes are not covered by a durable provider idempotency
 * key. Workflow runAction retries re-invoke the action after it may already
 * have written externally (for example after an action timeout), so every
 * outreach write step opts out of automatic step retries and pauses the plan
 * for explicit review instead. Failures are returned, never thrown, so the
 * plan pauses with the recorded task error.
 */
export const OUTREACH_WRITE_STEP_RETRY_OPTIONS = { retry: false } as const;

/**
 * Failure classes whose provider outcome is unknown: the request may have
 * reached the provider and succeeded. Confirmed rejections (auth, rate limit,
 * validation, policy) are not listed because the provider refused the write.
 */
const UNCERTAIN_OUTCOME_CLASSES: ReadonlySet<string> = new Set([
  "transient_network",
  "service_unavailable",
  "unknown_error",
]);

export const UNCERTAIN_OUTREACH_WRITE_MESSAGE =
  "We could not confirm whether this was sent. Check the conversation before trying again.";

/**
 * Once a provider write has been dispatched, an uncertain failure (timeout,
 * provider 5xx, or a local error while saving the result) is not safe to
 * auto-retry or to present as "not sent". Report it as unconfirmed and keep
 * the original message in `details` for debugging.
 */
export function resolveOutreachWriteFailure<
  T extends {
    classification: string;
    message: string;
    retryable: boolean;
    details?: unknown;
  },
>(failure: T, providerCallStarted: boolean): T {
  if (
    !providerCallStarted ||
    !UNCERTAIN_OUTCOME_CLASSES.has(failure.classification)
  ) {
    return failure;
  }
  return {
    ...failure,
    message: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
    retryable: false,
    details: { uncertainOutcome: true, original: failure.message },
  };
}
