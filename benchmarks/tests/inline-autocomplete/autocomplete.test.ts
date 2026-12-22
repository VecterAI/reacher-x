import assert from "node:assert/strict";
import test from "node:test";
import { AUTOCOMPLETE_CANDIDATES } from "../../inline-autocomplete/candidates";
import { AUTOCOMPLETE_CASES } from "../../inline-autocomplete/cases";
import {
  evaluateDeterministicChecks,
  formatSummaryTable,
  percentile,
  runBlindJudge,
  summarizeCandidateResults,
} from "../../inline-autocomplete/evaluate";
import {
  buildContextAwarePrompt,
  buildLegacyPrompt,
  buildPromptForMode,
  extractCompletionText,
  finalizeCandidateSuggestion,
} from "../../inline-autocomplete/prompts";
import {
  runDryAutocompleteBenchmark,
  selectAutocompleteCandidates,
} from "../../inline-autocomplete/runner";
import { getXPostWeightedLength } from "../../inline-autocomplete/text";

test("context-aware prompt includes conversation history, LinkedIn post context, and stable prefix ordering", () => {
  const threadCase1 = AUTOCOMPLETE_CASES.find(
    (c) => c.id === "agent-thread-cache-1"
  )!;
  const threadCase2 = AUTOCOMPLETE_CASES.find(
    (c) => c.id === "agent-thread-cache-2"
  )!;
  const linkedInCommentCase = AUTOCOMPLETE_CASES.find(
    (c) => c.id === "linkedin-comment-post-1"
  )!;

  const legacyThread = buildLegacyPrompt(threadCase1);
  const improvedThread1 = buildContextAwarePrompt(threadCase1);
  const improvedThread2 = buildContextAwarePrompt(threadCase2);

  // Legacy omits thread history and leaks Twitter voice into agent chat.
  assert.ok(!legacyThread.prompt.includes("@maya_builds"));
  assert.ok(legacyThread.prompt.includes("User writing voice:"));

  // Improved includes thread history and omits social voice in agent chat.
  assert.ok(improvedThread1.prompt.includes("@maya_builds"));
  assert.ok(!improvedThread1.prompt.includes("User writing voice:"));

  // Cache-group sibling cases share an identical prompt prefix before the draft block.
  const prefix1 = improvedThread1.prompt.split("\n\nDraft:\n")[0];
  const prefix2 = improvedThread2.prompt.split("\n\nDraft:\n")[0];
  assert.equal(prefix1, prefix2);

  // Legacy omits LinkedIn parent post text; improved includes it.
  const legacyLinkedIn = buildLegacyPrompt(linkedInCommentCase);
  const improvedLinkedIn = buildContextAwarePrompt(linkedInCommentCase);
  assert.ok(!legacyLinkedIn.prompt.includes("Warm context beats volume"));
  assert.ok(improvedLinkedIn.prompt.includes("Warm context beats volume"));
});

test("matched gpt-oss-120b JSON/raw pair isolates output format only", () => {
  const jsonCandidate = AUTOCOMPLETE_CANDIDATES.find(
    (c) => c.id === "gpt-oss-120b-groq-low-json"
  );
  const rawCandidate = AUTOCOMPLETE_CANDIDATES.find(
    (c) => c.id === "gpt-oss-120b-groq-low"
  );
  assert.ok(jsonCandidate);
  assert.ok(rawCandidate);
  assert.equal(jsonCandidate.promptMode, "context_json");
  assert.equal(rawCandidate.promptMode, "context_raw");
  assert.equal(jsonCandidate.model, rawCandidate.model);
  assert.equal(jsonCandidate.maxOutputTokens, rawCandidate.maxOutputTokens);
  assert.deepEqual(jsonCandidate.provider, rawCandidate.provider);
  assert.deepEqual(jsonCandidate.reasoning, rawCandidate.reasoning);

  const testCase = AUTOCOMPLETE_CASES[0]!;
  const jsonPrompt = buildPromptForMode(testCase, jsonCandidate.promptMode);
  const rawPrompt = buildPromptForMode(testCase, rawCandidate.promptMode);
  assert.equal(
    jsonPrompt.prompt.split("\n\nDraft:\n")[0],
    rawPrompt.prompt.split("\n\nDraft:\n")[0]
  );
  assert.ok(jsonPrompt.system.includes('{"completion":"text to insert"}'));
  assert.ok(!rawPrompt.system.includes('{"completion":"text to insert"}'));
});

test("finalizeCandidateSuggestion honors legacy clamp rules, weighted CJK limits, and full URLs", () => {
  const cjkBudgetCase = {
    ...AUTOCOMPLETE_CASES.find((c) => c.id === "x-reply-tight-budget")!,
    beforeCursor: `${"a".repeat(276)} `,
    afterCursor: "",
    maxLength: 280,
    characterCountMode: "x_post" as const,
  };
  const cjkSuggestion = finalizeCandidateSuggestion({
    rawText: "你好",
    mode: "context_raw",
    testCase: cjkBudgetCase,
    maxSuggestionChars: 110,
    maxSuggestionWords: 16,
  });
  assert.equal(cjkSuggestion, "你");
  assert.ok(
    getXPostWeightedLength(`${cjkBudgetCase.beforeCursor}${cjkSuggestion}`) <=
      280
  );

  const urlBudgetCase = {
    ...cjkBudgetCase,
    beforeCursor: `${"a".repeat(256)} `,
  };
  const urlSuggestion = finalizeCandidateSuggestion({
    rawText: "https://verylongexampledomain.com",
    mode: "context_raw",
    testCase: urlBudgetCase,
    maxSuggestionChars: 110,
    maxSuggestionWords: 16,
  });
  assert.equal(urlSuggestion, "https://verylongexampledomain.com");
  assert.equal(
    getXPostWeightedLength(`${urlBudgetCase.beforeCursor}${urlSuggestion}`),
    280
  );

  const legacySuggestion = finalizeCandidateSuggestion({
    rawText: '{"completion":"a CSV and start"}',
    mode: "legacy_json_no_history",
    testCase: {
      ...AUTOCOMPLETE_CASES[0]!,
      beforeCursor: "Export the list as",
      afterCursor: "",
    },
    maxSuggestionChars: 24,
    maxSuggestionWords: 4,
  });
  assert.equal(legacySuggestion, "a CSV and start");

  const boundaryCase = {
    ...AUTOCOMPLETE_CASES[0]!,
    beforeCursor: "Draft this carefully",
    afterCursor: "",
  };
  // Legacy uses limit - 18 (6) so a space at index 4 is dropped (vs improved limit - 24 = 0).
  const legacyBoundary = finalizeCandidateSuggestion({
    rawText: '{"completion":"1234 678901234567890123456"}',
    mode: "legacy_json_no_history",
    testCase: boundaryCase,
    maxSuggestionChars: 24,
    maxSuggestionWords: 4,
  });
  assert.equal(legacyBoundary, "1234 678901234567890123");

  const xTightCase = AUTOCOMPLETE_CASES.find(
    (c) => c.id === "x-reply-tight-budget"
  )!;
  const xWordBoundary = finalizeCandidateSuggestion({
    rawText:
      "switching to a competitor that actually shows transparent pricing",
    mode: "context_raw",
    testCase: xTightCase,
    maxSuggestionChars: 110,
    maxSuggestionWords: 16,
  });
  assert.ok(xWordBoundary.length > 0);
  assert.ok(!xWordBoundary.endsWith(" p"));
  assert.ok(
    getXPostWeightedLength(
      `${xTightCase.beforeCursor}${xWordBoundary}${xTightCase.afterCursor ?? ""}`
    ) <= (xTightCase.maxLength ?? 280)
  );
});

test("prefix overlap removal requires a word boundary in beforeCursor", () => {
  const suggestion = finalizeCandidateSuggestion({
    rawText: "a quick follow-up",
    mode: "context_raw",
    testCase: {
      ...AUTOCOMPLETE_CASES[0]!,
      beforeCursor: "send via",
      afterCursor: "",
    },
  });
  assert.equal(suggestion, " a quick follow-up");

  const repeatedWord = finalizeCandidateSuggestion({
    rawText: "via email today",
    mode: "context_raw",
    testCase: {
      ...AUTOCOMPLETE_CASES[0]!,
      beforeCursor: "send via",
      afterCursor: "",
    },
  });
  assert.equal(repeatedWord, " email today");
});

test("evaluateDeterministicChecks enforces legacy JSON format, multi-word suffix overlap, meta commentary, and silence", () => {
  const emptyCase = AUTOCOMPLETE_CASES.find((c) => c.expectEmpty)!;
  const suffixCase = AUTOCOMPLETE_CASES.find(
    (c) => c.id === "edge-mid-sentence-suffix"
  )!;

  const emptyPass = evaluateDeterministicChecks({
    testCase: emptyCase,
    mode: "context_raw",
    rawText: "__NO_COMPLETION__",
    suggestion: "",
  });
  assert.equal(emptyPass.passedAll, true);

  const emptyFail = evaluateDeterministicChecks({
    testCase: emptyCase,
    mode: "context_raw",
    rawText: "Let me know if you need anything else.",
    suggestion: " Let me know if you need anything else.",
  });
  assert.equal(emptyFail.emptyBehaviorOk, false);
  assert.equal(emptyFail.passedAll, false);

  const legacyPlainText = evaluateDeterministicChecks({
    testCase: suffixCase,
    mode: "legacy_json_no_history",
    rawText: "a shorter follow-up",
    suggestion: "a shorter follow-up",
  });
  assert.equal(
    extractCompletionText("a shorter follow-up", "legacy_json_no_history"),
    "a shorter follow-up"
  );
  assert.equal(legacyPlainText.cleanFormat, false);

  const shortSuffixFail = evaluateDeterministicChecks({
    testCase: suffixCase,
    mode: "context_raw",
    rawText: "a CSV and start",
    suggestion: "a CSV",
  });
  assert.equal(shortSuffixFail.noSuffixOverlap, false);

  const longSuffixFail = evaluateDeterministicChecks({
    testCase: suffixCase,
    mode: "context_raw",
    rawText: "a CSV and start messaging right away.",
    suggestion: "a CSV",
  });
  assert.equal(longSuffixFail.noSuffixOverlap, false);

  const suffixPass = evaluateDeterministicChecks({
    testCase: suffixCase,
    mode: "context_raw",
    rawText: "a CSV",
    suggestion: "a CSV",
  });
  assert.equal(suffixPass.noSuffixOverlap, true);

  const metaFail = evaluateDeterministicChecks({
    testCase: suffixCase,
    mode: "context_raw",
    rawText: "Here is the continuation: a CSV",
    suggestion: "Here is the continuation: a CSV",
  });
  assert.equal(metaFail.cleanFormat, false);
});

test("runBlindJudge masks errors, rejects duplicate/missing slots, honors spend stop, and preserves partial spend", async () => {
  const testCases = AUTOCOMPLETE_CASES.slice(0, 3);
  const results = testCases.flatMap((testCase, idx) =>
    AUTOCOMPLETE_CANDIDATES.slice(0, 2).map((candidate, cIdx) => ({
      caseId: testCase.id,
      surface: testCase.surface,
      isCacheFollowup: false,
      candidateId: candidate.id,
      rawText: cIdx === 0 && idx === 0 ? "" : "sample",
      suggestion: cIdx === 0 && idx === 0 ? "" : "sample",
      ttftMs: 100,
      totalLatencyMs: 150,
      inputTokens: 100,
      outputTokens: 10,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0.001,
      modelObserved: candidate.model,
      providerObserved: "test",
      error: cIdx === 0 && idx === 0 ? "groq provider boom" : undefined,
      checks: evaluateDeterministicChecks({
        testCase,
        mode: candidate.promptMode,
        rawText: cIdx === 0 && idx === 0 ? "" : "sample",
        suggestion: cIdx === 0 && idx === 0 ? "" : "sample",
        error: cIdx === 0 && idx === 0 ? "groq provider boom" : undefined,
      }),
    }))
  );

  const seenPrompts: string[] = [];
  let calls = 0;
  const judged = await runBlindJudge({
    cases: testCases,
    results,
    judgeModel: "test-judge",
    canSpend: () => calls < 2,
    callJudge: async (_model, request) => {
      calls += 1;
      seenPrompts.push(request.prompt);
      if (calls === 1) {
        return {
          output: {
            ratings: [
              {
                slot: "C1",
                contextScore: 5,
                naturalnessScore: 5,
                wouldTabAccept: true,
                reason: "dup",
              },
              {
                slot: "C1",
                contextScore: 4,
                naturalnessScore: 4,
                wouldTabAccept: true,
                reason: "dup2",
              },
            ],
          },
          costUsd: 0.002,
          model: "test-judge",
          provider: "test",
        } as never;
      }
      throw new Error("judge timeout");
    },
  });

  assert.ok(seenPrompts[0]!.includes("<ERROR>"));
  assert.ok(!seenPrompts[0]!.includes("groq provider boom"));
  assert.equal(judged.verdicts.length, 0);
  assert.equal(judged.judgeCostUsd, 0.002);
  assert.equal(judged.incompleteCases.length, 3);
});

test("selectAutocompleteCandidates rejects unknown IDs before running", () => {
  const result = selectAutocompleteCandidates("gemma-4-26b-a4b,baseline-legay");
  assert.deepEqual(result.unknownIds, ["baseline-legay"]);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.id, "gemma-4-26b-a4b");
});

test("dry-run benchmark executes all cases at $0 and summary table distinguishes unmeasured from 0ms", () => {
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 50);

  const subset = AUTOCOMPLETE_CANDIDATES.slice(0, 3);
  const { results, summaries } = runDryAutocompleteBenchmark({
    candidates: subset,
  });

  assert.equal(results.length, subset.length * AUTOCOMPLETE_CASES.length);
  assert.equal(summaries.length, subset.length);
  for (const summary of summaries) {
    assert.equal(summary.errorCount, 0);
    assert.equal(summary.totalSpendUsd, 0);
    assert.equal(summary.plannedCases, AUTOCOMPLETE_CASES.length);
    assert.ok(summary.cacheHitRate > 0);
  }

  const casesById = new Map(AUTOCOMPLETE_CASES.map((c) => [c.id, c]));
  const unmeasured = summarizeCandidateResults({
    candidate: subset[0]!,
    results: [],
    casesById,
  });
  const zeroLatency = summarizeCandidateResults({
    candidate: subset[1]!,
    results: results
      .filter((r) => r.candidateId === subset[1]!.id)
      .slice(0, 1)
      .map((r) => ({ ...r, ttftMs: 0, totalLatencyMs: 0 })),
    casesById,
  });

  const table = formatSummaryTable([unmeasured, zeroLatency]);
  assert.ok(table.includes("0/20"));
  assert.ok(table.includes("1/20"));
  assert.ok(table.includes("0ms"));
  assert.ok(table.includes(" - "));
});
