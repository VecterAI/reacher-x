import { describe, expect, test } from "vitest";
import type { JevAnswer } from "./jevClient";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";
import {
  evaluateJevHardFailSignals,
  getJevFallbackAuthorIds,
  hasRichLinkedInProfile,
  isJevPrefilterCriterionEligible,
  isTenureOrExperienceCriterion,
  JEV_PREFILTER_HARD_FAIL_CONFIDENCE,
  JEV_PREFILTER_PROFILE_ABSENT_MAX_POSITIVE_MASS,
  resolveJevProspectProfileData,
  workspaceAllowsProfileFitAbsenceKill,
} from "./jevPrefilterCore";
import { prepareQualificationCandidates } from "./qualificationEvidenceCore";
import {
  buildJevQualificationQuestions,
  hasSubstantiveProfileData,
} from "./jevEvalCore";
import { resolveJevPrefilterMode } from "../jevPrefilterStore";

const spec: WorkspaceTargetingSpec = {
  version: 1,
  summary: "Find founders using competitors.",
  criteria: [
    {
      id: "target_role",
      label: "Target role",
      description: "Founder or owner.",
      kind: "required",
      category: "profile_fit",
      evidence: "profile",
      weight: 5,
      terms: ["founder"],
    },
    {
      id: "competitor_fit",
      label: "Competitor fit",
      description: "Uses a competing product.",
      kind: "required",
      category: "intent",
      evidence: "activity",
      weight: 5,
      terms: ["switching"],
    },
    {
      id: "competitor_employee",
      label: "Competitor employee",
      description: "Exclude competitor employees.",
      kind: "exclusion",
      category: "profile_fit",
      evidence: "either",
      weight: 5,
      terms: ["employee"],
    },
  ],
  searchHints: {
    entities: [],
    activityPhrases: [],
    roleTitles: [],
    locations: [],
    industries: [],
    companyNames: [],
    languageCodes: [],
    exclusionTerms: [],
  },
};

function choice(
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

function noul(noul: number): JevAnswer {
  return { type: "noul", noul };
}

describe("evaluateJevHardFailSignals", () => {
  test("passes when no hard-fail signals are present", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: {
        criterion_target_role: choice("matched", { confidence: 0.9 }),
        criterion_competitor_fit: choice("partial", { confidence: 0.6 }),
        criterion_competitor_employee: choice("not_matched", {
          confidence: 0.98,
        }),
        likely_bot: noul(0.05),
      },
    });
    expect(decision.decision).toBe("would_pass");
    expect(decision.reasons).toEqual([]);
    expect(decision.botProbability).toBeCloseTo(0.05);
  });

  test("kills on a high-confidence exclusion match", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: {
        criterion_competitor_employee: choice("matched", {
          confidence: JEV_PREFILTER_HARD_FAIL_CONFIDENCE,
        }),
        likely_bot: noul(0.02),
      },
    });
    expect(decision.decision).toBe("would_kill");
    expect(decision.reasons[0].kind).toBe("exclusion_match");
    expect(decision.reasons[0].criterionId).toBe("competitor_employee");
    expect(decision.reasonCodes).toEqual([
      "exclusion:competitor_employee@0.90",
    ]);
  });

  test("kills on a high-confidence required miss", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: {
        criterion_target_role: choice("not_matched", { confidence: 0.94 }),
        likely_bot: noul(0.02),
      },
    });
    expect(decision.decision).toBe("would_kill");
    expect(decision.reasons[0].kind).toBe("required_miss");
    expect(decision.reasonCodes).toEqual(["required:target_role@0.94"]);
  });

  test("kills on a near-certain bot probability", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: { likely_bot: noul(0.96) },
    });
    expect(decision.decision).toBe("would_kill");
    expect(decision.reasons[0].kind).toBe("likely_bot");
    expect(decision.reasonCodes).toEqual(["bot@0.96"]);
  });

  test("borderline confidence does not kill", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: {
        criterion_competitor_employee: choice("matched", { confidence: 0.89 }),
        criterion_target_role: choice("not_matched", { confidence: 0.88 }),
        likely_bot: noul(0.89),
      },
    });
    expect(decision.decision).toBe("would_pass");
    expect(decision.reasons).toEqual([]);
  });

  test("missing or malformed answers degrade to pass", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      answers: {
        criterion_target_role: choice("banana"),
        likely_bot: { type: "choice", choice: "matched" },
      },
    });
    expect(decision.decision).toBe("would_pass");
    expect(decision.reasons).toEqual([]);
    expect(decision.botProbability).toBe(0);
  });

  test("skips activity-only criteria when no posts are available", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: spec,
      hasPosts: false,
      answers: {
        criterion_competitor_fit: choice("not_matched", { confidence: 0.99 }),
        likely_bot: noul(0.05),
      },
    });
    expect(decision.decision).toBe("would_pass");
    expect(decision.reasons).toEqual([]);

    const profileQuestions = buildJevQualificationQuestions({
      targetingSpec: spec,
      candidates: [],
      includeActivityCriteria: false,
    });
    expect(profileQuestions.criterion_target_role).toBeDefined();
    expect(profileQuestions.criterion_competitor_employee).toBeDefined();
    expect(profileQuestions.criterion_competitor_fit).toBeUndefined();
    expect(profileQuestions.likely_bot).toBeDefined();
  });

  test("never kills on tenure or years-of-experience criteria", () => {
    const experienceSpec: WorkspaceTargetingSpec = {
      ...spec,
      criteria: [
        {
          id: "years_exp",
          label: "Experience",
          description: "At least 5 years of experience in backend engineering.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["5 years"],
        },
        {
          id: "russian_lang",
          label: "Russian language",
          description: "Russian-speaking candidate required.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["russian"],
        },
        {
          id: "five_year_min",
          label: "5-year minimum",
          description:
            "Must have worked in engineering for at least five years.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["five years"],
        },
        {
          id: "b2b_exp",
          label: "B2B background",
          description: "B2B experience is required.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["b2b"],
        },
        {
          id: "thirteen_year_min",
          label: "Experience",
          description: "Minimum of thirteen years building backend systems.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["thirteen years"],
        },
        {
          id: "five_or_more_years",
          label: "Experience",
          description: "Five or more years building backend systems.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["five or more years"],
        },
      ],
    };
    expect(isTenureOrExperienceCriterion(experienceSpec.criteria[0])).toBe(
      true
    );
    expect(isTenureOrExperienceCriterion(experienceSpec.criteria[2])).toBe(
      true
    );
    expect(isTenureOrExperienceCriterion(experienceSpec.criteria[3])).toBe(
      false
    );
    expect(isTenureOrExperienceCriterion(experienceSpec.criteria[4])).toBe(
      true
    );
    expect(isTenureOrExperienceCriterion(experienceSpec.criteria[5])).toBe(
      true
    );
    expect(
      isJevPrefilterCriterionEligible(experienceSpec.criteria[0], true)
    ).toBe(false);
    expect(
      isJevPrefilterCriterionEligible(experienceSpec.criteria[2], true)
    ).toBe(false);
    expect(
      isJevPrefilterCriterionEligible(experienceSpec.criteria[1], false)
    ).toBe(true);
    expect(
      isJevPrefilterCriterionEligible(experienceSpec.criteria[3], false)
    ).toBe(true);

    const decision = evaluateJevHardFailSignals({
      targetingSpec: experienceSpec,
      hasPosts: false,
      answers: {
        criterion_years_exp: choice("not_matched", { confidence: 0.99 }),
        criterion_five_year_min: choice("not_matched", { confidence: 0.99 }),
        likely_bot: noul(0.02),
      },
    });
    expect(decision.decision).toBe("would_pass");
    expect(decision.reasons).toEqual([]);
  });

  test("detects substantive profile data for profile-only pre-filtering", () => {
    expect(hasSubstantiveProfileData({ id: "123", name: "Alice" })).toBe(false);
    expect(
      hasSubstantiveProfileData({
        id: "123",
        positions: [{}],
        languages: ["   "],
        education: [{ school: "  " }],
      })
    ).toBe(false);
    expect(
      hasSubstantiveProfileData({
        id: "123",
        positions: [{ title: "PM" }],
      })
    ).toBe(true);
    expect(
      hasSubstantiveProfileData({
        id: "123",
        headline: "Senior Growth Product Manager",
      })
    ).toBe(true);
    expect(
      hasSubstantiveProfileData({
        id: "123",
        geo: { full: "Warsaw, Poland" },
      })
    ).toBe(true);
  });

  test("resolves off, shadow, and enforce modes safely", () => {
    expect(resolveJevPrefilterMode(undefined)).toBe("off");
    expect(resolveJevPrefilterMode("off")).toBe("off");
    expect(resolveJevPrefilterMode("shadow")).toBe("shadow");
    expect(resolveJevPrefilterMode(" enforce ")).toBe("enforce");
    expect(resolveJevPrefilterMode("unknown")).toBe("off");
  });
});

describe("resolveJevProspectProfileData", () => {
  test("falls back to data.user, data.author, or top-level data when qualificationProfileData is unusable", () => {
    const userRecord = { id: "user-1", name: "User One" };
    const authorRecord = { id: "author-1", name: "Author One" };
    const topLevelRecord = { id: "top-1", name: "Top One" };

    expect(
      resolveJevProspectProfileData({
        data: { user: userRecord, author: authorRecord },
      })
    ).toEqual(userRecord);
    expect(
      resolveJevProspectProfileData({
        data: { author: authorRecord },
        qualificationProfileData: null,
      })
    ).toEqual(authorRecord);
    expect(
      resolveJevProspectProfileData({
        data: topLevelRecord,
        qualificationProfileData: {},
      })
    ).toEqual(topLevelRecord);
  });

  test("merges richer qualificationProfileData over data while preserving valid identity fallbacks", () => {
    const result = resolveJevProspectProfileData({
      data: {
        id: "123456",
        id_str: "123456",
        profileID: "ACoAAA123",
        urn: "urn:li:fsd_profile:ACoAAA123",
        headline: "Old headline",
      },
      qualificationProfileData: {
        id: "0",
        headline: "Staff Engineer",
        summary: "Building distributed systems.",
        languages: [{ name: "English" }],
        position: [{ title: "Staff Engineer", companyName: "Acme" }],
        geo: { full: "Berlin, Germany" },
      },
    });

    expect(result).toEqual({
      id: "123456",
      id_str: "123456",
      profileID: "ACoAAA123",
      urn: "urn:li:fsd_profile:ACoAAA123",
      headline: "Staff Engineer",
      summary: "Building distributed systems.",
      languages: [{ name: "English" }],
      position: [{ title: "Staff Engineer", companyName: "Acme" }],
      geo: { full: "Berlin, Germany" },
    });
  });

  test("keeps valid non-placeholder id and urn from qualificationProfileData", () => {
    const result = resolveJevProspectProfileData({
      data: {
        id: "111",
        profileID: "ACoOLD",
        urn: "urn:li:fsd_profile:ACoOLD",
      },
      qualificationProfileData: {
        id: "999",
        urn: "urn:li:fsd_profile:ACoNEW",
        name: "Ada Lovelace",
      },
    });

    expect(result.id).toBe("999");
    expect(result.urn).toBe("urn:li:fsd_profile:ACoNEW");
    expect(result.profileID).toBe("ACoOLD");
  });

  test("extracts valid non-placeholder fallback author IDs", () => {
    expect(
      getJevFallbackAuthorIds({
        author: {
          id_str: " 123 ",
          id: "0",
          urn: "ACoAAA123",
          profileID: "ACoAAA123",
        },
      })
    ).toEqual(["123", "ACoAAA123"]);

    expect(
      getJevFallbackAuthorIds({
        id: 0,
        id_str: "   ",
        urn: "",
      })
    ).toEqual([]);
  });

  test("admits stored posts authored under fallback urn when qualificationProfileData urn differs", () => {
    const data = {
      urn: "ACoAAA123",
      name: "Mary Example",
    };
    const qualificationProfileData = {
      urn: "urn:li:fsd_profile:ACoAAA123",
      name: "Mary Example",
    };
    const mergedProfile = resolveJevProspectProfileData({
      data,
      qualificationProfileData,
    });
    const post = {
      id: "urn:li:activity:987654321",
      url: "https://www.linkedin.com/posts/mary-example_987654321",
      text: "Sharing notes on scaling engineering teams.",
      author: { urn: "ACoAAA123" },
    };

    expect(
      prepareQualificationCandidates({
        platform: "linkedin",
        evidencePosts: [post],
        profileData: mergedProfile,
        discoveryQueries: ["engineering"],
      })
    ).toEqual([]);

    const candidates = prepareQualificationCandidates({
      platform: "linkedin",
      evidencePosts: [post],
      profileData: mergedProfile,
      discoveryQueries: ["engineering"],
      additionalAuthorIds: getJevFallbackAuthorIds(data),
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].authorId).toBe("ACoAAA123");
  });
});

describe("calibrated full-profile absence kill", () => {
  const recruitingSpec: WorkspaceTargetingSpec = {
    ...spec,
    summary: "Hire senior cloud security engineers.",
    criteria: [
      {
        id: "cloud_role",
        label: "Cloud security role",
        description: "Hands-on cloud security engineering role.",
        kind: "required",
        category: "profile_fit",
        evidence: "either",
        weight: 5,
        terms: ["cloud security"],
      },
      {
        id: "open_to_new_role",
        label: "Open to new role",
        description: "Prefer candidates actively looking for a new role.",
        kind: "preferred",
        category: "intent",
        evidence: "either",
        weight: 2,
        terms: ["#OpenToWork"],
      },
      {
        id: "years_exp",
        label: "5+ years experience",
        description: "At least 5 years of experience in security.",
        kind: "required",
        category: "profile_fit",
        evidence: "profile",
        weight: 4,
        terms: ["5 years"],
      },
    ],
  };

  const productIntentSpec: WorkspaceTargetingSpec = {
    ...spec,
    summary: "Find macOS screen recorders.",
    criteria: [
      {
        id: "screen_recording_use",
        label: "Screen recording use",
        description: "Creates tutorials or screen recordings.",
        kind: "required",
        category: "intent",
        evidence: "either",
        weight: 5,
        terms: ["screen recording"],
      },
      {
        id: "macos_compat",
        label: "macOS user",
        description: "Uses macOS.",
        kind: "required",
        category: "profile_fit",
        evidence: "either",
        weight: 5,
        terms: ["macos"],
      },
    ],
  };

  test("hasRichLinkedInProfile checks substantive positions or summary length", () => {
    expect(
      hasRichLinkedInProfile({
        headline: "Engineer",
        position: [{ title: "Backend Engineer", companyName: "Acme" }],
      })
    ).toBe(true);
    expect(
      hasRichLinkedInProfile({
        summary: "x".repeat(40),
      })
    ).toBe(true);
    expect(
      hasRichLinkedInProfile({
        headline: "Senior Engineer at Acme",
        summary: "Short bio.",
        position: [],
      })
    ).toBe(false);
    expect(hasRichLinkedInProfile({ position: [{}] })).toBe(false);
  });

  test("workspaceAllowsProfileFitAbsenceKill allows preferred intent and protects required intent/activity/timing", () => {
    expect(workspaceAllowsProfileFitAbsenceKill(recruitingSpec)).toBe(true);
    expect(workspaceAllowsProfileFitAbsenceKill(productIntentSpec)).toBe(false);
    expect(workspaceAllowsProfileFitAbsenceKill(spec)).toBe(false);
    expect(
      workspaceAllowsProfileFitAbsenceKill({
        ...recruitingSpec,
        criteria: [
          ...recruitingSpec.criteria,
          {
            id: "recent_launch",
            label: "Recent launch",
            description: "Launched in the past 30 days.",
            kind: "required",
            category: "timing",
            evidence: "either",
            weight: 4,
            terms: ["launched"],
          },
        ],
      })
    ).toBe(false);
  });

  test("kills required profile_fit criteria on rich profile when P(matched)+P(partial) <= 0.05", () => {
    const decision = evaluateJevHardFailSignals({
      targetingSpec: recruitingSpec,
      hasPosts: false,
      hasRichProfile: true,
      answers: {
        criterion_cloud_role: choice("unknown", {
          confidence: 0.72,
          probabilities: {
            matched: 0.01,
            partial: JEV_PREFILTER_PROFILE_ABSENT_MAX_POSITIVE_MASS - 0.01,
            not_matched: 0.23,
            unknown: 0.72,
          },
        }),
        criterion_years_exp: choice("unknown", {
          confidence: 0.99,
          probabilities: { matched: 0, partial: 0, not_matched: 0, unknown: 1 },
        }),
        likely_bot: noul(0.01),
      },
    });
    expect(decision.decision).toBe("would_kill");
    expect(decision.reasons).toHaveLength(1);
    expect(decision.reasons[0]).toMatchObject({
      kind: "required_miss",
      criterionId: "cloud_role",
    });
    expect(decision.reasons[0].probability).toBeCloseTo(0.95);
  });

  test("protects evidence=either when workspace requires intent, but still kills evidence=profile", () => {
    const protectedEither = evaluateJevHardFailSignals({
      targetingSpec: productIntentSpec,
      hasPosts: false,
      hasRichProfile: true,
      answers: {
        criterion_macos_compat: choice("unknown", {
          confidence: 0.9,
          probabilities: {
            matched: 0,
            partial: 0.01,
            not_matched: 0.09,
            unknown: 0.9,
          },
        }),
        likely_bot: noul(0.01),
      },
    });
    expect(protectedEither.decision).toBe("would_pass");

    const strictProfileOnly = evaluateJevHardFailSignals({
      targetingSpec: spec,
      hasPosts: false,
      hasRichProfile: true,
      answers: {
        criterion_target_role: choice("unknown", {
          confidence: 0.96,
          probabilities: {
            matched: 0.01,
            partial: 0.02,
            not_matched: 0.01,
            unknown: 0.96,
          },
        }),
        likely_bot: noul(0.01),
      },
    });
    expect(strictProfileOnly.decision).toBe("would_kill");
    expect(strictProfileOnly.reasons[0].criterionId).toBe("target_role");
  });

  test("does not kill when profile is thin, positive mass > 0.05, or probabilities are missing", () => {
    const baseProb = {
      matched: 0.01,
      partial: 0.05,
      not_matched: 0.14,
      unknown: 0.8,
    };
    expect(
      evaluateJevHardFailSignals({
        targetingSpec: recruitingSpec,
        hasPosts: false,
        hasRichProfile: true,
        answers: {
          criterion_cloud_role: choice("unknown", {
            confidence: 0.8,
            probabilities: baseProb,
          }),
        },
      }).decision
    ).toBe("would_pass");

    expect(
      evaluateJevHardFailSignals({
        targetingSpec: recruitingSpec,
        hasPosts: false,
        hasRichProfile: false,
        answers: {
          criterion_cloud_role: choice("unknown", {
            confidence: 0.99,
            probabilities: {
              matched: 0,
              partial: 0,
              not_matched: 0,
              unknown: 1,
            },
          }),
        },
      }).decision
    ).toBe("would_pass");

    expect(
      evaluateJevHardFailSignals({
        targetingSpec: recruitingSpec,
        hasPosts: false,
        hasRichProfile: true,
        answers: {
          criterion_cloud_role: choice("unknown", { confidence: 0.99 }),
        },
      }).decision
    ).toBe("would_pass");

    // Incomplete probability distributions must not treat omitted keys as 0.
    expect(
      evaluateJevHardFailSignals({
        targetingSpec: recruitingSpec,
        hasPosts: false,
        hasRichProfile: true,
        answers: {
          criterion_cloud_role: choice("unknown", {
            confidence: 0.6,
            probabilities: { unknown: 0.6, not_matched: 0.1 },
          }),
        },
      }).decision
    ).toBe("would_pass");
  });
});
