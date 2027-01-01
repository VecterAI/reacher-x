import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_RETRY_MARKER,
  RATE_LIMIT_END_MARKER,
  RATE_LIMIT_MARKER,
  SUMMARY_MARKER,
  getPullRequestRateLimitState,
  parseRateLimitWaitMs,
  selectPrForCodeRabbitRetry,
} from "../.github/scripts/retry-coderabbit.mjs";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function makeRateLimitComment({
  id = 1,
  createdAt,
  updatedAt,
  waitLine = "**Next included review available in 14 minutes.**",
  includeSummary = false,
}: {
  id?: number;
  createdAt: string;
  updatedAt?: string;
  waitLine?: string;
  includeSummary?: boolean;
}) {
  const summary = includeSummary ? `${SUMMARY_MARKER}\n` : "";
  return {
    id,
    user: { login: "coderabbitai[bot]" },
    created_at: createdAt,
    updated_at: updatedAt ?? createdAt,
    body: `<!-- coderabbit-ai-generated:v1 -->
${summary}${RATE_LIMIT_MARKER}

### Review limit reached

${waitLine}

${RATE_LIMIT_END_MARKER}`,
  };
}

function makeRetryComment({
  id,
  createdAt,
  login = "github-actions[bot]",
  auto = true,
  body,
}: {
  id: number;
  createdAt: string;
  login?: string;
  auto?: boolean;
  body?: string;
}) {
  return {
    id,
    user: { login },
    created_at: createdAt,
    updated_at: createdAt,
    body:
      body ??
      (auto
        ? `@coderabbitai review\n${AUTO_RETRY_MARKER}`
        : "@coderabbitai review"),
  };
}

test("parseRateLimitWaitMs parses current and legacy wait notices", () => {
  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\n**Next included review available in 14 minutes.**\n${RATE_LIMIT_END_MARKER}`
    ),
    14 * MINUTE
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\n**Next included review available in 1 hour and 12 minutes.**\n${RATE_LIMIT_END_MARKER}`
    ),
    HOUR + 12 * MINUTE
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\n**Next review available in 2 minutes and 30 seconds.**\n${RATE_LIMIT_END_MARKER}`
    ),
    2 * MINUTE + 30 * 1000
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\nPlease wait **12 minutes** before requesting another review.\n${RATE_LIMIT_END_MARKER}`
    ),
    12 * MINUTE
  );
});

test("parseRateLimitWaitMs ignores non-matching text and values over 24h", () => {
  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\nReview limit reached.\n${RATE_LIMIT_END_MARKER}\nNext included review available in 10 minutes.`
    ),
    null
  );

  assert.equal(
    parseRateLimitWaitMs("Normal comment without a retry notice."),
    null
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\nNext included review available in 10 minutes.\n${RATE_LIMIT_END_MARKER}
extra text`
    ),
    10 * MINUTE
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\n**Next included review available in 25 hours.**\n${RATE_LIMIT_END_MARKER}`
    ),
    null
  );

  assert.equal(
    parseRateLimitWaitMs(
      `${RATE_LIMIT_MARKER}\nReview limit reached.\n${RATE_LIMIT_END_MARKER}`
    ),
    null
  );
});

test("getPullRequestRateLimitState detects fresh and incremental rate limits", () => {
  const freshState = getPullRequestRateLimitState([
    makeRateLimitComment({
      id: 10,
      createdAt: "2027-01-01T17:35:00Z",
    }),
  ]);
  assert.equal(freshState.isRateLimited, true);
  assert.equal(freshState.rateLimitedAtMs, Date.parse("2027-01-01T17:35:00Z"));
  assert.equal(
    freshState.nextAvailableAtMs,
    Date.parse("2027-01-01T17:35:00Z") + 15 * MINUTE
  );

  // Incremental-push comments carry both SUMMARY_MARKER and RATE_LIMIT_MARKER
  // in the same comment body (like PR #309) and must stay rate-limited.
  const incrementalState = getPullRequestRateLimitState([
    makeRateLimitComment({
      id: 11,
      createdAt: "2026-12-31T10:26:41Z",
      updatedAt: "2026-12-31T10:55:44Z",
      waitLine: "**Next included review available in 44 minutes.**",
      includeSummary: true,
    }),
  ]);
  assert.equal(incrementalState.isRateLimited, true);
  assert.equal(
    incrementalState.rateLimitedAtMs,
    Date.parse("2026-12-31T10:55:44Z")
  );
  assert.equal(
    incrementalState.nextAvailableAtMs,
    Date.parse("2026-12-31T10:55:44Z") + 45 * MINUTE
  );
});

test("getPullRequestRateLimitState clears rate limit when a newer summary comment exists", () => {
  const state = getPullRequestRateLimitState([
    makeRateLimitComment({
      id: 1,
      createdAt: "2027-01-01T17:35:00Z",
    }),
    {
      id: 2,
      user: { login: "coderabbitai[bot]" },
      created_at: "2027-01-01T18:10:00Z",
      updated_at: "2027-01-01T18:10:00Z",
      body: `<!-- coderabbit-ai-generated:v1 -->\n${SUMMARY_MARKER}\nWalkthrough ready.`,
    },
  ]);

  assert.equal(state.isRateLimited, false);
  assert.equal(state.rateLimitedAtMs, null);
  assert.equal(state.nextAvailableAtMs, null);
  assert.equal(state.unansweredAutoRetries, 0);
});

test("getPullRequestRateLimitState tracks unanswered auto-retries and ignores CodeRabbit quotes", () => {
  const state = getPullRequestRateLimitState([
    makeRetryComment({
      id: 1,
      createdAt: "2027-01-01T17:00:00Z",
      auto: true,
    }),
    makeRateLimitComment({
      id: 2,
      createdAt: "2027-01-01T17:10:00Z",
      updatedAt: "2027-01-01T17:30:00Z",
    }),
    {
      id: 3,
      user: { login: "coderabbitai[bot]" },
      created_at: "2027-01-01T17:45:00Z",
      updated_at: "2027-01-01T17:45:00Z",
      body: "@coderabbitai review\n<!-- coderabbit-auto-retry -->",
    },
    makeRetryComment({
      id: 4,
      createdAt: "2027-01-01T18:00:00Z",
      auto: true,
    }),
  ]);

  assert.equal(state.isRateLimited, true);
  assert.equal(state.unansweredAutoRetries, 1);
  assert.equal(state.lastTriggerAtMs, Date.parse("2027-01-01T18:00:00Z"));
});

test("selectPrForCodeRabbitRetry picks oldest non-draft rate-limited PR", () => {
  const decision = selectPrForCodeRabbitRetry({
    nowMs: Date.parse("2027-01-01T19:00:00Z"),
    pullRequests: [
      {
        number: 320,
        draft: true,
        created_at: "2027-01-01T15:00:00Z",
        comments: [makeRateLimitComment({ createdAt: "2027-01-01T16:00:00Z" })],
      },
      {
        number: 319,
        draft: false,
        created_at: "2027-01-01T17:35:25Z",
        comments: [makeRateLimitComment({ createdAt: "2027-01-01T17:35:31Z" })],
      },
      {
        number: 318,
        draft: false,
        created_at: "2027-01-01T17:34:53Z",
        comments: [makeRateLimitComment({ createdAt: "2027-01-01T17:35:00Z" })],
      },
    ],
  });

  assert.deepEqual(decision, {
    action: "trigger",
    prNumber: 318,
    rateLimitedAt: "2027-01-01T17:35:00.000Z",
    rateLimitedCount: 2,
    eligibleCount: 2,
    skippedUnansweredPrs: [],
  });
});

test("selectPrForCodeRabbitRetry enforces rate-limit wait buffer and global in-flight cooldown", () => {
  const basePr = {
    number: 318,
    draft: false,
    created_at: "2027-01-01T17:34:53Z",
    comments: [
      makeRateLimitComment({
        createdAt: "2027-01-01T17:35:00Z",
        waitLine: "**Next included review available in 14 minutes.**",
      }),
    ],
  };

  // At +14m30s, the 1-minute safety buffer is still active (ready at 17:50:00Z).
  const activeLimit = selectPrForCodeRabbitRetry({
    nowMs: Date.parse("2027-01-01T17:49:30Z"),
    pullRequests: [basePr],
  });
  assert.equal(activeLimit.action, "skip");
  if (activeLimit.action === "skip") {
    assert.equal(activeLimit.reason, "rate_limit_active");
    assert.equal(activeLimit.nextAvailableAt, "2027-01-01T17:50:00.000Z");
  }

  // Manual trigger on another open PR within 15 minutes pauses retries globally.
  const inFlight = selectPrForCodeRabbitRetry({
    nowMs: Date.parse("2027-01-01T18:10:00Z"),
    pullRequests: [
      basePr,
      {
        number: 317,
        draft: false,
        created_at: "2027-01-01T17:33:44Z",
        comments: [
          makeRetryComment({
            id: 20,
            login: "DevSrivastava14",
            createdAt: "2027-01-01T18:00:00Z",
            auto: false,
          }),
        ],
      },
    ],
  });
  assert.equal(inFlight.action, "skip");
  if (inFlight.action === "skip") {
    assert.equal(inFlight.reason, "trigger_in_flight");
    assert.equal(inFlight.lastTriggerAt, "2027-01-01T18:00:00.000Z");
  }

  // Manual trigger on a draft PR also pauses retries globally within 15 minutes.
  const draftInFlight = selectPrForCodeRabbitRetry({
    nowMs: Date.parse("2027-01-01T18:10:00Z"),
    pullRequests: [
      basePr,
      {
        number: 320,
        draft: true,
        created_at: "2027-01-01T17:00:00Z",
        comments: [
          makeRetryComment({
            id: 21,
            login: "DevSrivastava14",
            createdAt: "2027-01-01T18:02:00Z",
            auto: false,
            body: "@coderabbitai full review",
          }),
        ],
      },
    ],
  });
  assert.equal(draftInFlight.action, "skip");
  if (draftInFlight.action === "skip") {
    assert.equal(draftInFlight.reason, "trigger_in_flight");
    assert.equal(draftInFlight.lastTriggerAt, "2027-01-01T18:02:00.000Z");
  }
});

test("selectPrForCodeRabbitRetry skips PRs on per-PR cooldown or unanswered auto-retry cap", () => {
  const decision = selectPrForCodeRabbitRetry({
    nowMs: Date.parse("2027-01-01T20:00:00Z"),
    pullRequests: [
      {
        number: 316,
        draft: false,
        created_at: "2027-01-01T16:00:00Z",
        comments: [
          makeRateLimitComment({
            id: 1,
            createdAt: "2027-01-01T16:10:00Z",
          }),
          makeRetryComment({
            id: 2,
            createdAt: "2027-01-01T17:00:00Z",
            auto: true,
          }),
          makeRetryComment({
            id: 3,
            createdAt: "2027-01-01T18:00:00Z",
            auto: true,
          }),
        ],
      },
      {
        number: 318,
        draft: false,
        created_at: "2027-01-01T17:34:53Z",
        comments: [
          makeRateLimitComment({
            id: 4,
            createdAt: "2027-01-01T17:35:00Z",
          }),
          makeRetryComment({
            id: 5,
            login: "DevSrivastava14",
            createdAt: "2027-01-01T19:30:00Z",
            auto: false,
          }),
        ],
      },
      {
        number: 319,
        draft: false,
        created_at: "2027-01-01T17:35:25Z",
        comments: [
          makeRateLimitComment({
            id: 6,
            createdAt: "2027-01-01T17:35:31Z",
          }),
        ],
      },
    ],
  });

  assert.deepEqual(decision, {
    action: "trigger",
    prNumber: 319,
    rateLimitedAt: "2027-01-01T17:35:31.000Z",
    rateLimitedCount: 3,
    eligibleCount: 1,
    skippedUnansweredPrs: [316],
  });
});
