/**
 * Helpers for finding the oldest open pull request currently blocked by
 * CodeRabbit's rate limit and deciding when it is safe to post one retry
 * trigger comment.
 */

export const CODERABBIT_LOGINS = new Set(["coderabbitai[bot]", "coderabbitai"]);

export const RATE_LIMIT_MARKER =
  "<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->";

export const RATE_LIMIT_END_MARKER =
  "<!-- end of auto-generated comment: rate limited by coderabbit.ai -->";

export const SUMMARY_MARKER =
  "<!-- This is an auto-generated comment: summarize by coderabbit.ai -->";

export const AUTO_RETRY_MARKER = "<!-- coderabbit-auto-retry -->";

export const RETRY_COMMENT_BODY = `@coderabbitai review\n${AUTO_RETRY_MARKER}`;

export const DEFAULT_GLOBAL_IN_FLIGHT_COOLDOWN_MS = 15 * 60 * 1000;
export const DEFAULT_PER_PR_RETRY_COOLDOWN_MS = 45 * 60 * 1000;
export const DEFAULT_RATE_LIMIT_BUFFER_MS = 60 * 1000;
export const DEFAULT_MAX_UNANSWERED_AUTO_RETRIES = 2;
export const MAX_PARSED_WAIT_MS = 24 * 60 * 60 * 1000;

const REVIEW_TRIGGER_PATTERN =
  /^\s*@coderabbit(?:ai)?\s+(?:full\s+)?review\b/im;
const NEXT_AVAILABLE_PATTERN =
  /next\s+(?:included\s+)?review\s+available\s+in\s+([^.\n<]+)/i;
const PLEASE_WAIT_PATTERN =
  /please\s+wait\s+\*{0,2}([^.\n<*]+?)\*{0,2}\s+before\s+requesting/i;
const DURATION_PART_PATTERN =
  /(\d+)\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)/gi;

/**
 * @typedef {{
 *   id?: number | string;
 *   user?: { login?: string | null } | null;
 *   body?: string | null;
 *   created_at?: string | null;
 *   updated_at?: string | null;
 * }} PullRequestComment
 */

/**
 * @typedef {{
 *   number: number;
 *   draft?: boolean;
 *   created_at?: string | null;
 *   comments: PullRequestComment[];
 * }} PullRequestSnapshot
 */

/**
 * @typedef {{
 *   isRateLimited: boolean;
 *   rateLimitedAtMs: number | null;
 *   nextAvailableAtMs: number | null;
 *   lastTriggerAtMs: number | null;
 *   unansweredAutoRetries: number;
 * }} PullRequestRateLimitState
 */

/**
 * @typedef {{
 *   action: "trigger";
 *   prNumber: number;
 *   rateLimitedAt: string;
 *   rateLimitedCount: number;
 *   eligibleCount: number;
 *   skippedUnansweredPrs: number[];
 * } | {
 *   action: "skip";
 *   reason:
 *     | "no_rate_limited_prs"
 *     | "rate_limit_active"
 *     | "trigger_in_flight"
 *     | "all_candidates_on_cooldown";
 *   nextAvailableAt?: string;
 *   lastTriggerAt?: string;
 *   rateLimitedCount: number;
 *   eligibleCount: number;
 *   skippedUnansweredPrs: number[];
 * }} RetryDecision
 */

/**
 * Parses an ISO timestamp string into epoch milliseconds, returning null when
 * missing or invalid.
 *
 * @param {string | null | undefined} value
 * @returns {number | null}
 */
function parseTimestampMs(value) {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns true if the given GitHub login belongs to CodeRabbit.
 *
 * @param {string | null | undefined} login
 * @returns {boolean}
 */
export function isCodeRabbitAuthor(login) {
  if (typeof login !== "string") {
    return false;
  }
  return CODERABBIT_LOGINS.has(login.trim().toLowerCase());
}

/**
 * Returns true if a non-CodeRabbit comment explicitly requests a review.
 *
 * @param {PullRequestComment | null | undefined} comment
 * @returns {boolean}
 */
export function isReviewTriggerComment(comment) {
  if (!comment || isCodeRabbitAuthor(comment.user?.login)) {
    return false;
  }
  if (typeof comment.body !== "string" || comment.body.length === 0) {
    return false;
  }
  return REVIEW_TRIGGER_PATTERN.test(comment.body);
}

/**
 * Returns true if a comment was posted by this automated retry workflow.
 *
 * @param {PullRequestComment | null | undefined} comment
 * @returns {boolean}
 */
export function isAutoRetryComment(comment) {
  if (!isReviewTriggerComment(comment)) {
    return false;
  }
  return (
    typeof comment?.body === "string" &&
    comment.body.includes(AUTO_RETRY_MARKER)
  );
}

/**
 * Converts a duration unit label into milliseconds.
 *
 * @param {string} unit
 * @returns {number}
 */
function getUnitMs(unit) {
  const normalized = unit.toLowerCase();
  if (normalized.startsWith("h")) {
    return 60 * 60 * 1000;
  }
  if (normalized.startsWith("m")) {
    return 60 * 1000;
  }
  return 1000;
}

/**
 * Extracts the wait duration in milliseconds from a CodeRabbit rate-limit
 * comment body, returning null if no valid wait time is found or it exceeds
 * MAX_PARSED_WAIT_MS.
 *
 * @param {string | null | undefined} body
 * @returns {number | null}
 */
export function parseRateLimitWaitMs(body) {
  if (typeof body !== "string" || body.length === 0) {
    return null;
  }

  let section = body;
  const startIndex = body.indexOf(RATE_LIMIT_MARKER);
  const endIndex = body.indexOf(RATE_LIMIT_END_MARKER);
  if (startIndex !== -1 && endIndex !== -1 && endIndex > startIndex) {
    section = body.slice(startIndex + RATE_LIMIT_MARKER.length, endIndex);
  }

  const durationMatch =
    NEXT_AVAILABLE_PATTERN.exec(section) ?? PLEASE_WAIT_PATTERN.exec(section);
  if (!durationMatch?.[1]) {
    return null;
  }

  let totalMs = 0;
  let matchedAny = false;
  for (const part of durationMatch[1].matchAll(DURATION_PART_PATTERN)) {
    const amount = Number.parseInt(part[1], 10);
    if (!Number.isFinite(amount) || amount < 0) {
      continue;
    }
    matchedAny = true;
    totalMs += amount * getUnitMs(part[2]);
  }

  if (!matchedAny || totalMs <= 0 || totalMs > MAX_PARSED_WAIT_MS) {
    return null;
  }
  return totalMs;
}

/**
 * Summarizes the CodeRabbit rate-limit and retry trigger state for a single
 * pull request from its issue comments.
 *
 * @param {PullRequestComment[]} comments
 * @param {number} [rateLimitBufferMs]
 * @returns {PullRequestRateLimitState}
 */
export function getPullRequestRateLimitState(
  comments,
  rateLimitBufferMs = DEFAULT_RATE_LIMIT_BUFFER_MS
) {
  /** @type {PullRequestComment | null} */
  let latestRateLimitComment = null;
  /** @type {number | null} */
  let rateLimitedAtMs = null;
  /** @type {number | null} */
  let lastTriggerAtMs = null;

  for (const comment of comments) {
    const body = typeof comment.body === "string" ? comment.body : "";
    const createdAtMs = parseTimestampMs(comment.created_at);
    const updatedAtMs = parseTimestampMs(comment.updated_at);
    const effectiveAtMs = updatedAtMs ?? createdAtMs;

    if (isReviewTriggerComment(comment) && createdAtMs !== null) {
      if (lastTriggerAtMs === null || createdAtMs > lastTriggerAtMs) {
        lastTriggerAtMs = createdAtMs;
      }
    }

    if (
      isCodeRabbitAuthor(comment.user?.login) &&
      body.includes(RATE_LIMIT_MARKER) &&
      effectiveAtMs !== null
    ) {
      if (rateLimitedAtMs === null || effectiveAtMs >= rateLimitedAtMs) {
        latestRateLimitComment = comment;
        rateLimitedAtMs = effectiveAtMs;
      }
    }
  }

  if (!latestRateLimitComment || rateLimitedAtMs === null) {
    return {
      isRateLimited: false,
      rateLimitedAtMs: null,
      nextAvailableAtMs: null,
      lastTriggerAtMs,
      unansweredAutoRetries: 0,
    };
  }

  // Only a separate newer CodeRabbit summary comment clears the rate-limit
  // marker. On incremental pushes, CodeRabbit keeps both SUMMARY_MARKER and
  // RATE_LIMIT_MARKER in the same comment, which is still rate-limited.
  const hasNewerSummaryComment = comments.some((comment) => {
    if (!isCodeRabbitAuthor(comment.user?.login)) {
      return false;
    }
    const isSameComment =
      comment === latestRateLimitComment ||
      (comment.id !== undefined &&
        latestRateLimitComment.id !== undefined &&
        comment.id === latestRateLimitComment.id);
    if (isSameComment) {
      return false;
    }
    const body = typeof comment.body === "string" ? comment.body : "";
    if (!body.includes(SUMMARY_MARKER) || body.includes(RATE_LIMIT_MARKER)) {
      return false;
    }
    const createdAtMs =
      parseTimestampMs(comment.created_at) ??
      parseTimestampMs(comment.updated_at);
    return createdAtMs !== null && createdAtMs > rateLimitedAtMs;
  });

  if (hasNewerSummaryComment) {
    return {
      isRateLimited: false,
      rateLimitedAtMs: null,
      nextAvailableAtMs: null,
      lastTriggerAtMs,
      unansweredAutoRetries: 0,
    };
  }

  const parsedWaitMs = parseRateLimitWaitMs(latestRateLimitComment.body);
  const nextAvailableAtMs =
    parsedWaitMs !== null
      ? rateLimitedAtMs + parsedWaitMs + rateLimitBufferMs
      : null;

  let unansweredAutoRetries = 0;
  for (const comment of comments) {
    if (!isAutoRetryComment(comment)) {
      continue;
    }
    const createdAtMs = parseTimestampMs(comment.created_at);
    if (createdAtMs !== null && createdAtMs > rateLimitedAtMs) {
      unansweredAutoRetries += 1;
    }
  }

  return {
    isRateLimited: true,
    rateLimitedAtMs,
    nextAvailableAtMs,
    lastTriggerAtMs,
    unansweredAutoRetries,
  };
}

/**
 * Selects the oldest eligible rate-limited non-draft PR to retry, or explains
 * why this run should skip commenting.
 *
 * @param {{
 *   pullRequests: PullRequestSnapshot[];
 *   nowMs: number;
 *   globalInFlightCooldownMs?: number;
 *   perPrRetryCooldownMs?: number;
 *   rateLimitBufferMs?: number;
 *   maxUnansweredAutoRetries?: number;
 * }} input
 * @returns {RetryDecision}
 */
export function selectPrForCodeRabbitRetry({
  pullRequests,
  nowMs,
  globalInFlightCooldownMs = DEFAULT_GLOBAL_IN_FLIGHT_COOLDOWN_MS,
  perPrRetryCooldownMs = DEFAULT_PER_PR_RETRY_COOLDOWN_MS,
  rateLimitBufferMs = DEFAULT_RATE_LIMIT_BUFFER_MS,
  maxUnansweredAutoRetries = DEFAULT_MAX_UNANSWERED_AUTO_RETRIES,
}) {
  /** @type {Array<{ number: number; createdAtMs: number; rateLimitedAtMs: number; lastTriggerAtMs: number | null; unansweredAutoRetries: number }>} */
  const rateLimitedPrs = [];
  /** @type {number | null} */
  let maxNextAvailableAtMs = null;
  /** @type {number | null} */
  let latestGlobalTriggerAtMs = null;
  /** @type {number[]} */
  const skippedUnansweredPrs = [];

  for (const pr of pullRequests) {
    const state = getPullRequestRateLimitState(
      pr.comments ?? [],
      rateLimitBufferMs
    );

    if (
      state.lastTriggerAtMs !== null &&
      (latestGlobalTriggerAtMs === null ||
        state.lastTriggerAtMs > latestGlobalTriggerAtMs)
    ) {
      latestGlobalTriggerAtMs = state.lastTriggerAtMs;
    }

    if (pr.draft === true) {
      continue;
    }

    if (!state.isRateLimited || state.rateLimitedAtMs === null) {
      continue;
    }

    if (
      state.nextAvailableAtMs !== null &&
      (maxNextAvailableAtMs === null ||
        state.nextAvailableAtMs > maxNextAvailableAtMs)
    ) {
      maxNextAvailableAtMs = state.nextAvailableAtMs;
    }

    if (state.unansweredAutoRetries >= maxUnansweredAutoRetries) {
      skippedUnansweredPrs.push(pr.number);
    }

    rateLimitedPrs.push({
      number: pr.number,
      createdAtMs: parseTimestampMs(pr.created_at) ?? Number.POSITIVE_INFINITY,
      rateLimitedAtMs: state.rateLimitedAtMs,
      lastTriggerAtMs: state.lastTriggerAtMs,
      unansweredAutoRetries: state.unansweredAutoRetries,
    });
  }

  const rateLimitedCount = rateLimitedPrs.length;
  if (rateLimitedCount === 0) {
    return {
      action: "skip",
      reason: "no_rate_limited_prs",
      rateLimitedCount: 0,
      eligibleCount: 0,
      skippedUnansweredPrs: [],
    };
  }

  if (maxNextAvailableAtMs !== null && nowMs < maxNextAvailableAtMs) {
    return {
      action: "skip",
      reason: "rate_limit_active",
      nextAvailableAt: new Date(maxNextAvailableAtMs).toISOString(),
      rateLimitedCount,
      eligibleCount: 0,
      skippedUnansweredPrs,
    };
  }

  if (
    latestGlobalTriggerAtMs !== null &&
    nowMs - latestGlobalTriggerAtMs < globalInFlightCooldownMs
  ) {
    return {
      action: "skip",
      reason: "trigger_in_flight",
      lastTriggerAt: new Date(latestGlobalTriggerAtMs).toISOString(),
      rateLimitedCount,
      eligibleCount: 0,
      skippedUnansweredPrs,
    };
  }

  const eligible = rateLimitedPrs.filter((pr) => {
    if (pr.unansweredAutoRetries >= maxUnansweredAutoRetries) {
      return false;
    }
    if (
      pr.lastTriggerAtMs !== null &&
      nowMs - pr.lastTriggerAtMs < perPrRetryCooldownMs
    ) {
      return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    return {
      action: "skip",
      reason: "all_candidates_on_cooldown",
      rateLimitedCount,
      eligibleCount: 0,
      skippedUnansweredPrs,
    };
  }

  eligible.sort((a, b) => {
    if (a.rateLimitedAtMs !== b.rateLimitedAtMs) {
      return a.rateLimitedAtMs - b.rateLimitedAtMs;
    }
    if (a.createdAtMs !== b.createdAtMs) {
      return a.createdAtMs - b.createdAtMs;
    }
    return a.number - b.number;
  });

  const selected = eligible[0];
  return {
    action: "trigger",
    prNumber: selected.number,
    rateLimitedAt: new Date(selected.rateLimitedAtMs).toISOString(),
    rateLimitedCount,
    eligibleCount: eligible.length,
    skippedUnansweredPrs,
  };
}
