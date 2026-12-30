import { describe, expect, test } from "vitest";
import type { JevAnswer } from "./jevClient";
import type { QualificationCandidate } from "./qualificationEvidenceCore";
import type { QualificationCriterionResult } from "./qualificationScoringCore";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";
import {
  aggregateJevComparisons,
  appendJevProfileCandidate,
  buildJevProfileText,
  buildJevQualificationQuestions,
  buildJevQualificationState,
  compareJevReplayWithStored,
  formatJevEvalReport,
  hasCompleteJevReplayAnswers,
  hasSubstantiveProfileData,
  JEV_DEFAULT_TEXT_CAP_CHARS,
  JEV_MAX_STATE_CHARS,
  mapJevAnswersToQualification,
  replayJevQualification,
  summarizeJevStability,
  type JevReplayComparison,
  type StoredQualificationSnapshot,
} from "./jevEvalCore";

const NOW = Date.parse("2026-09-26T00:00:00.000Z");
const CURRENT_DATE = "2026-09-26";

const spec: WorkspaceTargetingSpec = {
  version: 1,
  summary: "Find competitor users and prefer frustrated users.",
  criteria: [
    {
      id: "current_user",
      label: "Current user",
      description: "Direct first-person current usage evidence.",
      kind: "required",
      category: "intent",
      evidence: "activity",
      weight: 5,
      terms: ["I use"],
    },
    {
      id: "frustrated",
      label: "Frustrated user",
      description: "Dissatisfaction is helpful but not mandatory.",
      kind: "preferred",
      category: "intent",
      evidence: "activity",
      weight: 4,
      terms: ["frustrated"],
    },
    {
      id: "decision_maker",
      label: "Decision maker",
      description: "Can influence a purchasing decision.",
      kind: "preferred",
      category: "profile_fit",
      evidence: "profile",
      weight: 2,
      terms: ["founder"],
    },
    {
      id: "competitor_employee",
      label: "Competitor employee",
      description: "Exclude employees and official promotional accounts.",
      kind: "exclusion",
      category: "profile_fit",
      evidence: "either",
      weight: 5,
      terms: ["employee"],
    },
  ],
  searchHints: {
    entities: ["Origami.chat"],
    activityPhrases: ["I use", "frustrated"],
    roleTitles: [],
    locations: [],
    industries: [],
    companyNames: [],
    languageCodes: [],
    exclusionTerms: ["employee"],
  },
  searchFilters: {
    twitter: {},
    linkedinPeople: {},
    linkedinPosts: {},
  },
};

function candidate(
  index: number,
  overrides: Partial<QualificationCandidate> = {}
): QualificationCandidate {
  return {
    candidateId: `social:twitter:${100 + index}`,
    evidenceKind: "social_content",
    platform: "twitter",
    contentType: "post",
    sourceId: String(100 + index),
    sourceUrl: `https://x.com/example/status/${100 + index}`,
    authorId: "author-1",
    text: `I use Origami.chat daily and I am frustrated with exports. Post ${index}.`,
    publishedAt: new Date(NOW - 3 * 24 * 60 * 60 * 1000).toISOString(),
    discoveryQueries: ["I use"],
    sourcePost: {
      id_str: String(100 + index),
      full_text: "I use Origami.chat daily.",
      favorite_count: 5,
      retweet_count: 1,
    },
    ...overrides,
  };
}

const twoCandidates = [candidate(0), candidate(1)];

function choiceAnswer(
  choice: string,
  options: { confidence?: number; probabilities?: Record<string, number> } = {}
): JevAnswer {
  return {
    type: "choice",
    choice,
    confidence: options.confidence,
    probabilities: options.probabilities,
  };
}

function noulAnswer(noul: number): JevAnswer {
  return { type: "noul", noul };
}

function supportAnswers(
  probabilities: number[],
  overrides: Record<string, JevAnswer> = {}
): Record<string, JevAnswer> {
  const answers: Record<string, JevAnswer> = {};
  probabilities.forEach((probability, index) => {
    answers[`support_${index}`] = noulAnswer(probability);
  });
  return { ...answers, ...overrides };
}

function rawFor(
  answers: Record<string, JevAnswer>,
  candidates: QualificationCandidate[] = twoCandidates
) {
  return mapJevAnswersToQualification({
    targetingSpec: spec,
    candidates,
    answers,
  });
}

describe("buildJevQualificationState", () => {
  test("projects profile keys and truncates candidate text to the cap", () => {
    const longText = "x".repeat(5000);
    const bundle = buildJevQualificationState({
      icpDescription: "Find people who already use our product.",
      targetingSpec: spec,
      profileData: {
        name: "Example User",
        screen_name: "example",
        description: "Indie founder",
        secretInternalField: "should-not-leak",
        nested: { deep: true },
      },
      candidates: [candidate(0, { text: longText })],
      currentUtcDate: CURRENT_DATE,
    });

    const profile = bundle.state.prospect_profile as Record<string, unknown>;
    expect(profile.name).toBe("Example User");
    expect(profile.screen_name).toBe("example");
    expect(profile.secretInternalField).toBeUndefined();
    expect(profile.nested).toBeUndefined();

    const sources = bundle.state.candidate_sources as Array<{
      candidate_id: string;
      text: string;
    }>;
    expect(sources).toHaveLength(1);
    expect(sources[0].candidate_id).toBe("social:twitter:100");
    expect(sources[0].text.length).toBeLessThanOrEqual(
      JEV_DEFAULT_TEXT_CAP_CHARS + 1
    );
    expect(sources[0].text.endsWith("…")).toBe(true);
    expect(bundle.state.current_date_utc).toBe(CURRENT_DATE);
    expect(bundle.state.workspace_objective).toBe(
      "Find people who already use our product."
    );
  });

  test("carries the shared verdict rubric, icp context, and contrastive criteria", () => {
    const bundle = buildJevQualificationState({
      icpDescription: "Find people who already use our product.",
      targetingSpec: spec,
      profileData: { name: "Example User" },
      candidates: twoCandidates,
      currentUtcDate: CURRENT_DATE,
      painPoints: ["switching from competitor"],
      syntheticExamplesText: "Fictional targeting illustrations...",
      discoveryQueries: ["I use"],
    });
    expect(bundle.state.verdict_rules).toContain(
      "Missing fields, absent data, or inconclusive signals are NEVER not_matched"
    );
    expect(bundle.state.verdict_rules).toContain(
      "profile or either language criterion (never an activity-only criterion)"
    );
    expect(bundle.state.verdict_rules).toContain(
      "matching profileLanguage, or prospect-authored profile text, posts, or localized field labels"
    );
    expect(bundle.state.verdict_rules).toContain("Английский");
    expect(bundle.state.verdict_rules).toContain(
      "omitting that language from a languages list is not counterevidence"
    );
    const icpContext = bundle.state.icp_context as Record<string, unknown>;
    expect(icpContext.pain_points).toEqual(["switching from competitor"]);
    expect(icpContext.discovery_queries).toEqual(["I use"]);

    const questions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: twoCandidates,
    });
    const question = questions.criterion_current_user;
    if (question.type !== "choice" || typeof question.criteria === "string") {
      throw new Error("Expected structured choice criteria");
    }
    const matchedCriteria = question.criteria.matched as Record<
      string,
      unknown
    >;
    expect(matchedCriteria.what).toContain("directly satisfies");
    expect(matchedCriteria.not_for).toContain("job title alone");
    const profileQuestion = questions.criterion_decision_maker;
    if (
      profileQuestion.type !== "choice" ||
      typeof profileQuestion.criteria === "string"
    ) {
      throw new Error("Expected structured choice criteria");
    }
    const profileMatched = profileQuestion.criteria.matched as Record<
      string,
      unknown
    >;
    expect(profileMatched.not_for).not.toContain("a job title alone");
    const notMatchedCriteria = question.criteria.not_matched as Record<
      string,
      unknown
    >;
    expect(notMatchedCriteria.not_for).toContain("inconclusive signals");
  });

  test("shrinks candidate text until the serialized state fits the budget", () => {
    const manyCandidates = Array.from({ length: 80 }, (_, index) =>
      candidate(index, { text: "y".repeat(1200) })
    );
    const bundle = buildJevQualificationState({
      icpDescription: "Budget check.",
      targetingSpec: spec,
      profileData: { name: "Example User" },
      candidates: manyCandidates,
      currentUtcDate: CURRENT_DATE,
    });
    expect(bundle.approxChars).toBeLessThanOrEqual(JEV_MAX_STATE_CHARS);
    expect(bundle.textCapChars).toBeLessThan(JEV_DEFAULT_TEXT_CAP_CHARS);
  });

  test("preserves LinkedIn singular position array with only relevant fields", () => {
    const bundle = buildJevQualificationState({
      icpDescription: "Find staff engineers.",
      targetingSpec: spec,
      profileData: {
        firstName: "Ada",
        lastName: "Lovelace",
        position: [
          {
            companyName: "Acme Corp",
            companyId: "12345",
            companyLogo: "https://cdn.example.com/logo.png",
            companyURL: "https://www.linkedin.com/company/acme",
            companyStaffCountRange: "51-200",
            title: "Staff Engineer",
            description: "Leading distributed systems.",
            location: "London, UK",
            start: { year: 2022, month: 3 },
            end: { year: 2026, month: 1 },
          },
          {
            companyLogo: "https://cdn.example.com/empty.png",
            companyId: "99999",
          },
          "Advisory Engineer",
        ],
      },
      candidates: [],
      currentUtcDate: CURRENT_DATE,
    });

    const profile = bundle.state.prospect_profile as Record<string, unknown>;
    expect(profile.position).toEqual([
      {
        title: "Staff Engineer",
        companyName: "Acme Corp",
        description: "Leading distributed systems.",
        location: "London, UK",
        start: { year: 2022, month: 3 },
        end: { year: 2026, month: 1 },
      },
      "Advisory Engineer",
    ]);
  });
});

describe("hasSubstantiveProfileData", () => {
  test("returns true when singular position has a non-empty entry", () => {
    expect(
      hasSubstantiveProfileData({
        position: [{ companyName: "Acme Corp", title: "Staff Engineer" }],
      })
    ).toBe(true);
    expect(
      hasSubstantiveProfileData({
        position: ["Staff Engineer"],
      })
    ).toBe(true);
  });

  test("returns false when singular position is empty or only contains empty values", () => {
    expect(hasSubstantiveProfileData({ position: [] })).toBe(false);
    expect(
      hasSubstantiveProfileData({
        position: [{ companyName: "   ", title: "" }, {}],
      })
    ).toBe(false);
    expect(hasSubstantiveProfileData({ position: ["", "   "] })).toBe(false);
  });
});

describe("buildJevQualificationQuestions", () => {
  test("creates one choice question per criterion plus goal, bot, and support questions", () => {
    const questions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: twoCandidates,
    });

    expect(Object.keys(questions)).toHaveLength(
      spec.criteria.length + 2 + twoCandidates.length
    );
    for (const criterion of spec.criteria) {
      const question = questions[`criterion_${criterion.id}`];
      expect(question.type).toBe("choice");
      if (question.type === "choice") {
        expect(Object.keys(question.criteria).sort()).toEqual([
          "matched",
          "not_matched",
          "partial",
          "unknown",
        ]);
      }
    }
    expect(questions.goal_assessment.type).toBe("choice");
    expect(questions.likely_bot.type).toBe("noul");
    expect(questions.support_0.type).toBe("noul");
    expect(questions.support_1.type).toBe("noul");
  });

  test("adds exclusion semantics to exclusion criteria only", () => {
    const questions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: [],
    });
    const exclusion = questions.criterion_competitor_employee;
    const required = questions.criterion_current_user;
    if (
      exclusion.type !== "choice" ||
      required.type !== "choice" ||
      typeof exclusion.instructions === "string" ||
      typeof required.instructions === "string"
    ) {
      throw new Error("Expected structured choice instructions");
    }
    const exclusionContext = exclusion.instructions.criterion_context as string;
    const requiredContext = required.instructions.criterion_context as string;
    expect(exclusionContext).toContain("exclusion criterion");
    expect(requiredContext).not.toContain("exclusion criterion");
    expect(requiredContext).toContain("activity criterion");
  });
});

describe("mapJevAnswersToQualification", () => {
  test("maps choice and noul answers into qualification decisions", () => {
    const raw = rawFor({
      criterion_current_user: choiceAnswer("matched", { confidence: 0.92 }),
      criterion_frustrated: choiceAnswer("partial", { confidence: 0.8 }),
      criterion_decision_maker: choiceAnswer("not_matched", {
        confidence: 0.7,
      }),
      criterion_competitor_employee: choiceAnswer("not_matched", {
        confidence: 0.99,
      }),
      goal_assessment: choiceAnswer("compatible", { confidence: 0.9 }),
      likely_bot: noulAnswer(0.05),
      ...supportAnswers([0.9, 0.2]),
    });

    expect(raw.criterionResults).toHaveLength(4);
    const currentUser = raw.criterionResults.find(
      (result) => result.criterionId === "current_user"
    );
    expect(currentUser?.verdict).toBe("matched");
    expect(currentUser?.confidence).toBeCloseTo(0.92);
    expect(currentUser?.sourceIds).toEqual(["100"]);

    const decisionMaker = raw.criterionResults.find(
      (result) => result.criterionId === "decision_maker"
    );
    expect(decisionMaker?.sourceIds).toEqual([]);

    expect(raw.evidenceDecisions[0].supportsQualification).toBe(true);
    expect(raw.evidenceDecisions[1].supportsQualification).toBe(false);
    expect(raw.isLikelyBot).toBe(false);
    expect(raw.goalAssessment.verdict).toBe("compatible");
  });

  test("falls back to unknown with zero confidence on missing or invalid answers", () => {
    const raw = rawFor({
      criterion_frustrated: choiceAnswer("banana"),
      ...supportAnswers([0.9, 0.9], {
        goal_assessment: choiceAnswer("contradicted"),
      }),
    });

    const currentUser = raw.criterionResults.find(
      (result) => result.criterionId === "current_user"
    );
    const frustrated = raw.criterionResults.find(
      (result) => result.criterionId === "frustrated"
    );
    expect(currentUser?.verdict).toBe("unknown");
    expect(currentUser?.confidence).toBe(0);
    expect(frustrated?.verdict).toBe("unknown");
    expect(frustrated?.confidence).toBe(0);
    expect(raw.goalAssessment.verdict).toBe("contradicted");
  });
});

describe("replayJevQualification", () => {
  function fullAnswers(
    overrides: Record<string, JevAnswer> = {}
  ): Record<string, JevAnswer> {
    return {
      criterion_current_user: choiceAnswer("matched", { confidence: 0.95 }),
      criterion_frustrated: choiceAnswer("matched", { confidence: 0.9 }),
      criterion_decision_maker: choiceAnswer("matched", { confidence: 0.85 }),
      criterion_competitor_employee: choiceAnswer("not_matched", {
        confidence: 0.99,
      }),
      goal_assessment: choiceAnswer("compatible", { confidence: 0.95 }),
      likely_bot: noulAnswer(0.02),
      ...supportAnswers([0.95, 0.9]),
      ...overrides,
    };
  }

  test("reproduces a qualified outcome when verdicts and support align", () => {
    const replay = replayJevQualification({
      targetingSpec: spec,
      candidates: twoCandidates,
      answers: fullAnswers(),
      now: NOW,
      threshold: 70,
    });

    expect(replay.supportedSourceCount).toBe(2);
    expect(replay.hardFailureCriterionIds).toEqual([]);
    expect(replay.total).toBeGreaterThanOrEqual(70);
    expect(replay.qualified).toBe(true);
  });

  test("a matched exclusion with confidence fails the qualification gate", () => {
    const replay = replayJevQualification({
      targetingSpec: spec,
      candidates: twoCandidates,
      answers: fullAnswers({
        criterion_competitor_employee: choiceAnswer("matched", {
          confidence: 0.9,
        }),
      }),
      now: NOW,
      threshold: 70,
    });

    expect(replay.hardFailureCriterionIds).toContain("competitor_employee");
    expect(replay.qualified).toBe(false);
  });

  test("bot detection blocks qualification", () => {
    const replay = replayJevQualification({
      targetingSpec: spec,
      candidates: twoCandidates,
      answers: fullAnswers({ likely_bot: noulAnswer(0.8) }),
      now: NOW,
      threshold: 70,
    });

    expect(replay.raw.isLikelyBot).toBe(true);
    expect(replay.hardFailureCriterionIds).toContain("authenticity");
    expect(replay.qualified).toBe(false);
  });

  test("activity matches without supported sources reconcile to unknown", () => {
    const replay = replayJevQualification({
      targetingSpec: spec,
      candidates: twoCandidates,
      answers: fullAnswers({ ...supportAnswers([0.05, 0.05]) }),
      now: NOW,
      threshold: 70,
    });

    expect(replay.supportedSourceCount).toBe(0);
    const currentUser = replay.criterionResults.find(
      (result) => result.criterionId === "current_user"
    );
    expect(currentUser?.verdict).toBe("unknown");
    expect(replay.hardFailureCriterionIds).toContain("verified_evidence");
    expect(replay.qualified).toBe(false);
  });
});

describe("compareJevReplayWithStored", () => {
  const usage = { cost: 0.0012, inputTokens: 1500, outputTokens: 40 };

  function stored(
    overrides: Partial<StoredQualificationSnapshot> = {}
  ): StoredQualificationSnapshot {
    return {
      status: "qualified",
      score: 88,
      breakdown: {
        profileFit: 30,
        signalQuality: 25,
        intentStrength: 20,
        recency: 13,
        total: 88,
      },
      criterionResults: [
        {
          criterionId: "current_user",
          verdict: "matched",
          confidence: 0.9,
          rationale: "Uses the product.",
          sourceIds: ["100"],
        },
        {
          criterionId: "frustrated",
          verdict: "not_matched",
          confidence: 0.7,
          rationale: "No frustration signal.",
          sourceIds: [],
        },
      ],
      isLikelyBot: false,
      sourceIds: ["100"],
      ...overrides,
    };
  }

  function replay(
    overrides: Partial<Parameters<typeof replayJevQualification>[0]> = {}
  ) {
    return replayJevQualification({
      targetingSpec: spec,
      candidates: twoCandidates,
      answers: {
        criterion_current_user: choiceAnswer("matched", { confidence: 0.9 }),
        criterion_frustrated: choiceAnswer("partial", { confidence: 0.8 }),
        criterion_decision_maker: choiceAnswer("matched", { confidence: 0.8 }),
        criterion_competitor_employee: choiceAnswer("not_matched", {
          confidence: 0.95,
        }),
        goal_assessment: choiceAnswer("compatible", { confidence: 0.9 }),
        likely_bot: noulAnswer(0.03),
        ...supportAnswers([0.9, 0.9]),
      },
      now: NOW,
      threshold: 70,
      ...overrides,
    });
  }

  test("counts criterion agreement, support differences, and score deltas", () => {
    const comparison = compareJevReplayWithStored({
      prospectId: "p1",
      stored: stored(),
      replay: replay(),
      candidates: twoCandidates,
      answers: {
        criterion_current_user: choiceAnswer("matched", { confidence: 0.9 }),
        criterion_frustrated: choiceAnswer("partial", { confidence: 0.8 }),
        criterion_decision_maker: choiceAnswer("matched", { confidence: 0.8 }),
        criterion_competitor_employee: choiceAnswer("not_matched", {
          confidence: 0.95,
        }),
        goal_assessment: choiceAnswer("compatible", { confidence: 0.9 }),
        likely_bot: noulAnswer(0.03),
        support_0: noulAnswer(0.9),
        support_1: noulAnswer(0.9),
      },
      sentQuestionIds: [
        "criterion_current_user",
        "criterion_frustrated",
        "criterion_decision_maker",
        "criterion_competitor_employee",
        "goal_assessment",
        "likely_bot",
        "support_0",
        "support_1",
      ],
      usage,
      latencyMs: 180,
      stateChars: 12000,
      questionCount: 8,
    });

    expect(comparison.criterionTotal).toBe(2);
    expect(comparison.criterionAgree).toBe(1);
    const frustrated = comparison.criterionComparisons.find(
      (entry) => entry.criterionId === "frustrated"
    );
    expect(frustrated?.stored).toBe("not_matched");
    expect(frustrated?.jev).toBe("partial");
    expect(frustrated?.agree).toBe(false);

    expect(comparison.supportTotal).toBe(2);
    expect(comparison.supportAgree).toBe(1);
    expect(comparison.botAgree).toBe(true);
    expect(comparison.statusStored).toBe("qualified");
    expect(comparison.statusAgree).toBe(true);
    expect(comparison.scoreStored).toBe(88);
    expect(comparison.scoreDelta).toBe(Math.abs(88 - comparison.scoreJev));
    expect(comparison.goalVerdict).toBe("compatible");
  });

  test("reports null agreement when stored bot or status data is missing", () => {
    const comparison = compareJevReplayWithStored({
      prospectId: "p2",
      stored: stored({
        isLikelyBot: null,
        status: "pending",
        score: undefined,
      }),
      replay: replay(),
      candidates: twoCandidates,
      answers: {},
      sentQuestionIds: ["goal_assessment"],
      usage,
      latencyMs: 150,
      stateChars: 9000,
      questionCount: 8,
    });

    expect(comparison.botAgree).toBeNull();
    expect(comparison.statusStored).toBeNull();
    expect(comparison.statusAgree).toBeNull();
    expect(comparison.scoreDelta).toBeNull();
    expect(comparison.missingAnswerCount).toBe(1);
  });
});

describe("aggregateJevComparisons and report", () => {
  const usage = { cost: 0.0008, inputTokens: 900, outputTokens: 30 };

  function comparisonFixture(
    prospectId: string,
    overrides: Partial<JevReplayComparison> = {}
  ): JevReplayComparison {
    return {
      prospectId,
      criterionComparisons: [
        {
          criterionId: "current_user",
          stored: "matched",
          jev: "matched",
          jevConfidence: 0.9,
          agree: true,
        },
        {
          criterionId: "frustrated",
          stored: "not_matched",
          jev: "partial",
          jevConfidence: 0.6,
          agree: false,
        },
      ],
      criterionAgree: 1,
      criterionTotal: 2,
      botStored: false,
      botJev: false,
      botAgree: true,
      supportStoredSourceIds: ["100"],
      supportJevSourceIds: ["100"],
      supportRows: [
        { sourceId: "100", jevProbability: 0.9, storedVerified: true },
      ],
      supportAgree: 1,
      supportTotal: 1,
      statusStored: "qualified",
      statusJev: "qualified",
      statusAgree: true,
      scoreStored: 88,
      scoreJev: 86,
      scoreDelta: 2,
      breakdownStored: null,
      breakdownJev: {
        profileFit: 30,
        signalQuality: 24,
        intentStrength: 20,
        recency: 12,
        total: 86,
      },
      meanJevConfidence: 0.75,
      jevConfidenceSum: 1.5,
      jevConfidenceCount: 2,
      goalVerdict: "compatible",
      stateChars: 11000,
      questionCount: 8,
      missingAnswerCount: 0,
      lowConfidenceAnswerCount: 0,
      usage,
      latencyMs: 200,
      cost: usage.cost,
      ...overrides,
    };
  }

  test("aggregates counts across comparisons", () => {
    const summary = aggregateJevComparisons([
      comparisonFixture("p1"),
      comparisonFixture("p2"),
    ]);
    expect(summary.prospectCount).toBe(2);
    expect(summary.criterionAgree).toBe(2);
    expect(summary.criterionTotal).toBe(4);
    expect(summary.statusAgree).toBe(2);
    expect(summary.totalCost).toBeCloseTo(0.0016);
    expect(summary.disagreementSamples).toHaveLength(2);
    expect(summary.disagreementSamples[0].criterionId).toBe("frustrated");
  });

  test("averages confidence over decisive verdicts, not per-prospect means", () => {
    // p1: two decisive verdicts (0.9 + 0.6 = 1.5); p2: one decisive verdict
    // at 0.4. A per-prospect mean would give (0.75 + 0.4) / 2 = 0.575; the
    // decisive-verdict mean is (1.5 + 0.4) / 3 ≈ 0.6333.
    const summary = aggregateJevComparisons([
      comparisonFixture("p1"),
      comparisonFixture("p2", {
        jevConfidenceSum: 0.4,
        jevConfidenceCount: 1,
      }),
    ]);
    expect(summary.confidenceSampleCount).toBe(3);
    expect(summary.meanJevConfidence).toBeCloseTo(1.9 / 3, 5);
  });

  test("falls back to zero confidence when no verdict is decisive", () => {
    const summary = aggregateJevComparisons([
      comparisonFixture("p1", {
        jevConfidenceSum: 0,
        jevConfidenceCount: 0,
      }),
    ]);
    expect(summary.confidenceSampleCount).toBe(0);
    expect(summary.meanJevConfidence).toBe(0);
  });

  test("formats a readable report", () => {
    const summary = aggregateJevComparisons([comparisonFixture("p1")]);
    const report = formatJevEvalReport({
      workspaceName: "Demo Workspace",
      workspaceId: "ws-1",
      jevModel: "typesafe/jev-1.13",
      summary,
      stability: { agree: 4, total: 4 },
    });
    expect(report).toContain("[JevEval] Replay report");
    expect(report).toContain("Demo Workspace");
    expect(report).toContain("Criterion verdict agreement: 50.0% (1/2)");
    expect(report).toContain(
      "Final qualification outcome agreement: 100.0% (1/1)"
    );
    expect(report).toContain("Self-stability");
    expect(report).toContain("frustrated: stored=not_matched jev=partial");
  });
});

describe("summarizeJevStability", () => {
  function results(
    entries: Array<[string, QualificationCriterionResult["verdict"]]>
  ): QualificationCriterionResult[] {
    return entries.map(([criterionId, verdict]) => ({
      criterionId,
      verdict,
      confidence: 0.9,
      rationale: "",
      sourceIds: [],
    }));
  }

  test("counts identical verdicts as stable", () => {
    const stability = summarizeJevStability({
      first: results([
        ["a", "matched"],
        ["b", "partial"],
      ]),
      second: results([
        ["a", "matched"],
        ["b", "partial"],
      ]),
    });
    expect(stability).toEqual({ agree: 2, total: 2 });
  });

  test("counts drifted verdicts as unstable", () => {
    const stability = summarizeJevStability({
      first: results([
        ["a", "matched"],
        ["b", "unknown"],
      ]),
      second: results([
        ["a", "matched"],
        ["b", "matched"],
      ]),
    });
    expect(stability).toEqual({ agree: 1, total: 2 });
  });
});

describe("appendJevProfileCandidate and profile projection", () => {
  const liProfile = {
    urn: "urn:li:fsd_profile:ACoAAA123",
    url: "https://www.linkedin.com/in/ada-lovelace",
    headline: "Senior Cloud Security Engineer",
    summary: "Securing AWS and GCP workloads.",
    geo: { full: "Warsaw, Poland" },
    profileLanguage: "ru",
    languages: [{ name: "English", proficiency: "FULL_PROFESSIONAL" }],
    experienceSummary: { yearsSinceFirstRole: 8.5, yearsInCurrentRole: 2.1 },
    position: [
      {
        title: "Senior Cloud Security Engineer",
        companyName: "Acme Cloud",
        start: { year: 2024, month: 3 },
        description: "Built IAM guardrails and cloud hardening.",
      },
    ],
  };

  test("formats profile text including language, location, experience summary, and roles", () => {
    const text = buildJevProfileText(liProfile);
    expect(text).toContain("Senior Cloud Security Engineer");
    expect(text).toContain("Location: Warsaw, Poland");
    expect(text).toContain("Languages: English (Full professional)");
    expect(text).toContain("LinkedIn profile language: Russian (ru)");
    expect(text).toContain("8.5 years since first role");
    expect(text).toContain("2.1 years in current role");
    expect(text).toContain("Mar 2024 to present");
  });

  test("appends a LinkedIn profile candidate for search_people and deduplicates", () => {
    const appended = appendJevProfileCandidate({
      platform: "linkedin",
      discoverySource: "search_people",
      profileData: liProfile,
      discoveryQueries: ["cloud security"],
      candidates: [],
    });
    expect(appended).toHaveLength(1);
    expect(appended[0].candidateId).toBe(
      "profile:linkedin:urn:li:fsd_profile:ACoAAA123"
    );
    expect(appended[0].evidenceKind).toBe("profile");
    expect(appended[0].contentType).toBe("profile");

    const twice = appendJevProfileCandidate({
      platform: "linkedin",
      discoverySource: "search_people",
      profileData: liProfile,
      discoveryQueries: ["cloud security"],
      candidates: appended,
    });
    expect(twice).toHaveLength(1);

    const searchPost = appendJevProfileCandidate({
      platform: "linkedin",
      discoverySource: "search_post",
      profileData: liProfile,
      discoveryQueries: [],
      candidates: [],
    });
    expect(searchPost).toHaveLength(0);

    const missingSource = appendJevProfileCandidate({
      platform: "linkedin",
      profileData: liProfile,
      discoveryQueries: [],
      candidates: [],
    });
    expect(missingSource).toHaveLength(0);

    const otherSource = appendJevProfileCandidate({
      platform: "linkedin",
      discoverySource: "manual_import",
      profileData: liProfile,
      discoveryQueries: [],
      candidates: [],
    });
    expect(otherSource).toHaveLength(0);
  });

  test("skips an oversized role while keeping a later shorter role", () => {
    const oversizedFields = {
      title: "Senior Engineer",
      companyName: "Huge Corp",
      location: "L".repeat(1000),
      employmentType: "E".repeat(1000),
      companyIndustry: "I".repeat(1000),
      description: "D".repeat(4000),
      start: { year: 2024, month: 1 },
    };
    const bundle = buildJevQualificationState({
      icpDescription: "Find senior engineers.",
      targetingSpec: spec,
      profileData: {
        ...liProfile,
        position: [
          {
            title: "Role 1",
            companyName: "Co 1",
            location: "A".repeat(1000),
            employmentType: "B".repeat(1000),
            description: "a".repeat(4000),
          },
          oversizedFields,
          { title: "Later Short Role", companyName: "Small Co" },
        ],
      },
      candidates: [],
      currentUtcDate: CURRENT_DATE,
    });
    const profile = bundle.state.prospect_profile as Record<string, unknown>;
    const positions = profile.position as Array<Record<string, unknown>>;
    expect(positions.map((role) => role.title)).toEqual([
      "Role 1",
      "Later Short Role",
    ]);
  });

  test("checks completeness of score-critical replay answers", () => {
    const questions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: [candidate(0)],
      includeActivityCriteria: false,
      includeGoalAssessment: true,
      includeSupportQuestions: true,
    });
    const completeAnswers: Record<string, JevAnswer> = {
      criterion_decision_maker: choiceAnswer("matched", { confidence: 0.9 }),
      criterion_competitor_employee: choiceAnswer("not_matched", {
        confidence: 0.95,
      }),
      goal_assessment: choiceAnswer("compatible", { confidence: 0.9 }),
      support_0: noulAnswer(0.8),
    };
    expect(
      hasCompleteJevReplayAnswers({ questions, answers: completeAnswers })
    ).toBe(true);

    const missingGoal = { ...completeAnswers };
    delete missingGoal.goal_assessment;
    expect(
      hasCompleteJevReplayAnswers({ questions, answers: missingGoal })
    ).toBe(false);

    const missingSupport = { ...completeAnswers };
    delete missingSupport.support_0;
    expect(
      hasCompleteJevReplayAnswers({ questions, answers: missingSupport })
    ).toBe(false);

    const missingCriterion = { ...completeAnswers };
    delete missingCriterion.criterion_decision_maker;
    expect(
      hasCompleteJevReplayAnswers({ questions, answers: missingCriterion })
    ).toBe(false);
  });

  test("uses profile-specific support wording for profile candidates", () => {
    const [profileCandidate] = appendJevProfileCandidate({
      platform: "linkedin",
      discoverySource: "search_people",
      profileData: liProfile,
      discoveryQueries: [],
      candidates: [],
    });
    const questions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: [profileCandidate],
    });
    expect(questions.support_0.type).toBe("noul");
    if (questions.support_0.type === "noul") {
      expect(questions.support_0.instructions).toContain("(profile)");
      expect(questions.support_0.instructions).not.toContain("this post");
    }
  });

  test("preserves experienceSummary and keeps oversized work history as valid JSON array", () => {
    const manyRoles = Array.from({ length: 10 }, (_, index) => ({
      title: `Role ${index}`,
      companyName: `Company ${index}`,
      description: "x".repeat(2000),
    }));
    const bundle = buildJevQualificationState({
      icpDescription: "Find senior engineers.",
      targetingSpec: spec,
      profileData: {
        ...liProfile,
        position: manyRoles,
      },
      candidates: [],
      currentUtcDate: CURRENT_DATE,
    });
    const profile = bundle.state.prospect_profile as Record<string, unknown>;
    expect(profile.experienceSummary).toEqual({
      yearsSinceFirstRole: 8.5,
      yearsInCurrentRole: 2.1,
    });
    expect(Array.isArray(profile.position)).toBe(true);
    expect((profile.position as unknown[]).length).toBeGreaterThan(0);
    expect((profile.position as unknown[]).length).toBeLessThan(10);
  });

  test("truncates an oversized first role description instead of dropping work history", () => {
    const bundle = buildJevQualificationState({
      icpDescription: "Find senior engineers.",
      targetingSpec: spec,
      profileData: {
        ...liProfile,
        position: [
          {
            title: "Staff Security Engineer",
            companyName: "Big Corp",
            description: "a".repeat(20_000),
          },
          {
            title: "Cloud Security Engineer",
            companyName: "Previous Corp",
            description: "Built AWS guardrails.",
          },
        ],
      },
      candidates: [],
      currentUtcDate: CURRENT_DATE,
    });
    const profile = bundle.state.prospect_profile as Record<string, unknown>;
    const positions = profile.position as Array<Record<string, unknown>>;
    expect(positions).toHaveLength(2);
    expect(positions[0].title).toBe("Staff Security Engineer");
    expect(positions[0].companyName).toBe("Big Corp");
    expect((positions[0].description as string).length).toBeLessThanOrEqual(
      4001
    );
    expect(positions[1].title).toBe("Cloud Security Engineer");
    expect(JSON.stringify(positions).length).toBeLessThanOrEqual(12_000);
  });

  test("projects and formats affirmative openToWork and hiring badges without negative lines", () => {
    const activeProfile = {
      ...liProfile,
      isOpenToWork: true,
      isHiring: true,
    };
    const bundle = buildJevQualificationState({
      icpDescription: "Find senior engineers.",
      targetingSpec: spec,
      profileData: activeProfile,
      candidates: [],
      currentUtcDate: CURRENT_DATE,
    });
    const projected = bundle.state.prospect_profile as Record<string, unknown>;
    expect(projected.isOpenToWork).toBe(true);
    expect(projected.isHiring).toBe(true);

    const activeText = buildJevProfileText(activeProfile);
    expect(activeText).toContain("LinkedIn profile badge: Open to work");
    expect(activeText).toContain("LinkedIn profile badge: Hiring");

    const inactiveText = buildJevProfileText({
      ...liProfile,
      isOpenToWork: false,
      isHiring: false,
    });
    expect(inactiveText).not.toContain("Open to work");
    expect(inactiveText).not.toContain("Hiring");
  });
});
