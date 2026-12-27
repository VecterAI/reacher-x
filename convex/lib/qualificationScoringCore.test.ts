import { describe, expect, test } from "vitest";
import {
  calculateTargetingQualificationScore,
  reconcileQualificationCriterionResults,
  type QualificationCriterionResult,
} from "./qualificationScoringCore";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";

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
    entities: ["Origami.chat", "Gojiberry AI"],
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

function result(
  criterionId: string,
  verdict: QualificationCriterionResult["verdict"],
  options: { confidence?: number; sourceIds?: string[] } = {}
): QualificationCriterionResult {
  return {
    criterionId,
    verdict,
    confidence: options.confidence ?? 0.9,
    rationale: `${criterionId}: ${verdict}`,
    sourceIds: options.sourceIds ?? [],
  };
}

function score(
  results: QualificationCriterionResult[],
  options: { sourceCount?: number; ageDays?: number; bot?: boolean } = {}
) {
  return calculateTargetingQualificationScore({
    spec,
    results,
    supportedSourceCount: options.sourceCount ?? 1,
    newestEvidenceAgeDays: options.ageDays ?? 3,
    isLikelyBot: options.bot ?? false,
    threshold: 70,
  });
}

describe("targeting qualification scoring", () => {
  test("a claimed activity match without verified source IDs cannot pass a required gate", () => {
    const evaluated = score([
      result("current_user", "matched"),
      result("frustrated", "matched", { sourceIds: ["unrelated-source"] }),
      result("decision_maker", "matched"),
      result("competitor_employee", "not_matched"),
    ]);
    expect(evaluated.qualified).toBe(false);
    expect(evaluated.hardFailureCriterionIds).toContain("current_user");
  });
  test("preferred profile location changes rank without rejecting a useful adjacent match", () => {
    const locationSpec: WorkspaceTargetingSpec = {
      ...spec,
      criteria: [
        ...spec.criteria,
        {
          id: "location",
          label: "Preferred location",
          description: "Preferred market",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 4,
          terms: [],
        },
      ],
    };
    const evaluate = (verdict: QualificationCriterionResult["verdict"]) =>
      calculateTargetingQualificationScore({
        spec: locationSpec,
        results: [
          result("current_user", "matched", { sourceIds: ["post-1"] }),
          result("frustrated", "matched", { sourceIds: ["post-1"] }),
          result("decision_maker", "matched"),
          result("competitor_employee", "not_matched"),
          result("location", verdict),
        ],
        supportedSourceCount: 1,
        newestEvidenceAgeDays: 3,
        isLikelyBot: false,
        threshold: 70,
      });
    const exact = evaluate("matched");
    for (const verdict of ["partial", "unknown", "not_matched"] as const) {
      const adjacent = evaluate(verdict);
      expect(adjacent.qualified).toBe(true);
      expect(adjacent.breakdown.profileFit).toBeLessThan(
        exact.breakdown.profileFit
      );
      expect(adjacent.breakdown.total).toBeLessThan(exact.breakdown.total);
    }
  });
  test("qualifies a verified current user even when frustration is unknown", () => {
    const evaluated = score([
      result("current_user", "matched", { sourceIds: ["post-1"] }),
      result("frustrated", "unknown"),
      result("decision_maker", "unknown"),
      result("competitor_employee", "not_matched"),
    ]);

    expect(evaluated.breakdown.total).toBeGreaterThanOrEqual(70);
    expect(evaluated.qualified).toBe(true);
  });

  test("rewards dissatisfaction and additional verified evidence", () => {
    const userOnly = score([
      result("current_user", "matched", { sourceIds: ["post-1"] }),
      result("frustrated", "unknown"),
      result("decision_maker", "unknown"),
      result("competitor_employee", "not_matched"),
    ]);
    const frustrated = score(
      [
        result("current_user", "matched", { sourceIds: ["post-1"] }),
        result("frustrated", "matched", { sourceIds: ["post-2"] }),
        result("decision_maker", "matched"),
        result("competitor_employee", "not_matched"),
      ],
      { sourceCount: 2 }
    );

    expect(frustrated.breakdown.total).toBeGreaterThan(
      userOnly.breakdown.total
    );
    expect(frustrated.qualified).toBe(true);
  });

  test.each(["partial", "not_matched", "unknown"] as const)(
    "treats a %s required criterion as a hard failure",
    (verdict) => {
      const evaluated = score([
        result("current_user", verdict, { sourceIds: ["post-1"] }),
        result("frustrated", "matched", { sourceIds: ["post-1"] }),
        result("decision_maker", "matched"),
        result("competitor_employee", "not_matched"),
      ]);

      expect(evaluated.qualified).toBe(false);
      expect(evaluated.hardFailureCriterionIds).toContain("current_user");
    }
  );

  test("applies a confident exclusion as a hard failure", () => {
    const evaluated = score([
      result("current_user", "matched", { sourceIds: ["post-1"] }),
      result("frustrated", "matched", { sourceIds: ["post-1"] }),
      result("decision_maker", "matched"),
      result("competitor_employee", "matched", { confidence: 0.95 }),
    ]);

    expect(evaluated.qualified).toBe(false);
    expect(evaluated.hardFailureCriterionIds).toContain("competitor_employee");
  });

  test("requires verified prospect-authored evidence and rejects bots", () => {
    const results = [
      result("current_user", "matched", { sourceIds: ["post-1"] }),
      result("frustrated", "matched", { sourceIds: ["post-1"] }),
      result("decision_maker", "matched"),
      result("competitor_employee", "not_matched"),
    ];

    expect(
      score(results, { sourceCount: 0 }).hardFailureCriterionIds
    ).toContain("verified_evidence");
    expect(score(results, { bot: true }).hardFailureCriterionIds).toContain(
      "authenticity"
    );
  });

  test("reconciles missing, duplicate, and over-confident model output", () => {
    const reconciled = reconcileQualificationCriterionResults({
      spec,
      results: [
        result("current_user", "matched", {
          confidence: 2,
          sourceIds: ["post-1", "post-1"],
        }),
      ],
    });

    expect(reconciled).toHaveLength(spec.criteria.length);
    expect(reconciled[0]).toMatchObject({
      confidence: 1,
      sourceIds: ["post-1"],
    });
    expect(reconciled[1]).toMatchObject({
      criterionId: "frustrated",
      verdict: "unknown",
      confidence: 0,
    });
  });

  test("qualifies all-profile specs without recent posts when criteria match with profile evidence", () => {
    const buildProfileSpec = (
      evidence: "profile" | "either"
    ): WorkspaceTargetingSpec => ({
      ...spec,
      summary: "Software engineers in London with 5+ years",
      criteria: [
        {
          id: "role",
          label: "Software engineering role",
          description: "Works as a software engineer.",
          kind: "required",
          category: "profile_fit",
          evidence,
          weight: 5,
          terms: ["software engineer"],
        },
        {
          id: "location",
          label: "Based in London",
          description: "Located in London.",
          kind: "preferred",
          category: "profile_fit",
          evidence,
          weight: 5,
          terms: ["London"],
        },
        {
          id: "experience",
          label: "5+ years",
          description: "At least five years of experience.",
          kind: "preferred",
          category: "profile_fit",
          evidence,
          weight: 5,
          terms: ["5+ years"],
        },
      ],
    });

    const matchedResults = ["role", "location", "experience"].map((id) =>
      result(id, "matched", { sourceIds: ["profile"] })
    );

    const profileScore = calculateTargetingQualificationScore({
      spec: buildProfileSpec("profile"),
      results: matchedResults,
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    const eitherScore = calculateTargetingQualificationScore({
      spec: buildProfileSpec("either"),
      results: matchedResults,
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(profileScore.qualified).toBe(true);
    expect(profileScore.breakdown.signalQuality).toBeGreaterThan(0);
    expect(profileScore.breakdown.total).toBeGreaterThanOrEqual(70);
    expect(profileScore).toEqual(eitherScore);
  });

  test.each(["partial", "not_matched", "unknown"] as const)(
    "still rejects all-profile specs when a required criterion is %s",
    (verdict) => {
      const profileOnlySpec: WorkspaceTargetingSpec = {
        ...spec,
        summary: "Software engineers in London with 5+ years",
        criteria: [
          {
            id: "role",
            label: "Software engineering role",
            description: "Works as a software engineer.",
            kind: "required",
            category: "profile_fit",
            evidence: "profile",
            weight: 5,
            terms: ["software engineer"],
          },
          {
            id: "location",
            label: "Based in London",
            description: "Located in London.",
            kind: "preferred",
            category: "profile_fit",
            evidence: "profile",
            weight: 5,
            terms: ["London"],
          },
          {
            id: "experience",
            label: "5+ years",
            description: "At least five years of experience.",
            kind: "preferred",
            category: "profile_fit",
            evidence: "profile",
            weight: 5,
            terms: ["5+ years"],
          },
        ],
      };

      const evaluated = calculateTargetingQualificationScore({
        spec: profileOnlySpec,
        results: [
          result("role", verdict, { sourceIds: ["profile"] }),
          result("location", "matched", { sourceIds: ["profile"] }),
          result("experience", "matched", { sourceIds: ["profile"] }),
        ],
        supportedSourceCount: 1,
        newestEvidenceAgeDays: undefined,
        isLikelyBot: false,
        threshold: 70,
      });

      expect(evaluated.qualified).toBe(false);
      expect(evaluated.hardFailureCriterionIds).toContain("role");
    }
  );

  test("qualifies passive recruiting profiles when required gates and exclusions pass despite unknown preferences", () => {
    const recruitingSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary:
        "Russian-speaking Cloud Security Engineers outside Russia and Ukraine",
      criteria: [
        {
          id: "cloud_security_engineer_role",
          label: "Cloud Security Engineer role",
          description: "Works as a hands-on Cloud Security Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Cloud Security Engineer"],
        },
        {
          id: "hands_on_cloud_security",
          label: "Hands-on cloud security",
          description:
            "Concrete AWS/GCP/Azure cloud security engineering work.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["AWS", "cloud security"],
        },
        {
          id: "russian_speaking",
          label: "Russian speaking",
          description: "Speaks Russian.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russian"],
        },
        {
          id: "kubernetes_iac",
          label: "Kubernetes and IaC",
          description: "Bonus experience with Kubernetes and Terraform.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "either",
          weight: 3,
          terms: ["Kubernetes", "Terraform"],
        },
        {
          id: "fintech_background",
          label: "Fintech background",
          description: "Bonus experience in fintech or crypto.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["fintech"],
        },
        {
          id: "open_to_new_role",
          label: "Open to a new role",
          description:
            "Recent signal indicating openness to new opportunities.",
          kind: "preferred",
          category: "intent",
          evidence: "activity",
          weight: 3,
          terms: ["open to work"],
        },
        {
          id: "located_in_russia_or_ukraine",
          label: "Located in Russia or Ukraine",
          description: "Candidate is currently located in Russia or Ukraine.",
          kind: "exclusion",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russia", "Ukraine"],
        },
      ],
    };

    const passiveStrong = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_engineer_role", "matched", {
          confidence: 0.92,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.95,
          sourceIds: [],
        }),
        result("kubernetes_iac", "partial", {
          confidence: 0.8,
          sourceIds: ["profile:1"],
        }),
        result("fintech_background", "unknown"),
        result("open_to_new_role", "unknown"),
        result("located_in_russia_or_ukraine", "not_matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(passiveStrong.qualified).toBe(true);
    expect(passiveStrong.hardFailureCriterionIds).toEqual([]);
    expect(passiveStrong.breakdown.recency).toBe(0);
    expect(passiveStrong.breakdown.total).toBeGreaterThanOrEqual(70);

    // Even when every optional preference is unknown, a high-confidence match
    // on all required criteria still qualifies without fabricating recency.
    const allPreferredUnknown = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_engineer_role", "matched", {
          confidence: 0.88,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.85,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("kubernetes_iac", "unknown"),
        result("fintech_background", "unknown"),
        result("open_to_new_role", "unknown"),
        result("located_in_russia_or_ukraine", "not_matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(allPreferredUnknown.qualified).toBe(true);
    expect(allPreferredUnknown.breakdown.recency).toBe(0);
    expect(allPreferredUnknown.breakdown.total).toBeLessThan(
      passiveStrong.breakdown.total
    );

    // A matched exclusion still hard-fails passive candidates.
    const excluded = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_engineer_role", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("kubernetes_iac", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("fintech_background", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("open_to_new_role", "unknown"),
        result("located_in_russia_or_ukraine", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    expect(excluded.qualified).toBe(false);
    expect(excluded.hardFailureCriterionIds).toContain(
      "located_in_russia_or_ukraine"
    );
  });

  test("still disqualifies thin low-confidence passive profiles even when preferred traits match", () => {
    const profileSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Senior Cloud Security Engineers",
      criteria: [
        {
          id: "hands_on_role",
          label: "Hands-on Cloud Security Engineer",
          description: "Concrete cloud security engineering experience.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["cloud security"],
        },
        {
          id: "location",
          label: "Europe based",
          description: "Based in Europe.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["Germany"],
        },
        {
          id: "language",
          label: "English speaking",
          description: "Speaks English.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["English"],
        },
      ],
    };

    const thinHeadlineOnly = calculateTargetingQualificationScore({
      spec: profileSpec,
      results: [
        result("hands_on_role", "matched", {
          confidence: 0.5,
          sourceIds: ["profile:thin"],
        }),
        result("location", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:thin"],
        }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:thin"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(thinHeadlineOnly.qualified).toBe(false);
    expect(thinHeadlineOnly.breakdown.total).toBeLessThan(70);
  });

  test("keeps recency and multi-source evidence strictly monotonic in profile-eligible workspaces", () => {
    const buyerSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Course creators who record software tutorials",
      criteria: [
        {
          id: "practical_use",
          label: "Creates software tutorials",
          description: "Creates technical walkthroughs or courses.",
          kind: "required",
          category: "intent",
          evidence: "either",
          weight: 5,
          terms: ["tutorials"],
        },
        {
          id: "frustrated",
          label: "Frustrated with current tool",
          description: "Expressed frustration with current recording tools.",
          kind: "preferred",
          category: "intent",
          evidence: "activity",
          weight: 3,
          terms: ["frustrated"],
        },
        {
          id: "decision_maker",
          label: "Solo creator or founder",
          description: "Can choose their own tools.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["founder"],
        },
      ],
    };

    const sameVerdicts = [
      result("practical_use", "matched", {
        confidence: 0.9,
        sourceIds: ["source-1"],
      }),
      result("frustrated", "unknown"),
      result("decision_maker", "matched", {
        confidence: 0.9,
        sourceIds: ["source-1"],
      }),
    ];

    const passive = calculateTargetingQualificationScore({
      spec: buyerSpec,
      results: sameVerdicts,
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    const stalePost = calculateTargetingQualificationScore({
      spec: buyerSpec,
      results: sameVerdicts,
      supportedSourceCount: 1,
      newestEvidenceAgeDays: 730,
      isLikelyBot: false,
      threshold: 70,
    });
    const recentPost = calculateTargetingQualificationScore({
      spec: buyerSpec,
      results: sameVerdicts,
      supportedSourceCount: 2,
      newestEvidenceAgeDays: 3,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(passive.qualified).toBe(true);
    expect(passive.breakdown.recency).toBe(0);
    expect(stalePost.breakdown.total).toBeGreaterThanOrEqual(
      passive.breakdown.total
    );
    expect(recentPost.breakdown.total).toBeGreaterThan(
      stalePost.breakdown.total
    );
    expect(recentPost.breakdown.recency).toBe(10);
  });

  test("preserves full recency and multi-source weighting for activity and timing workspaces", () => {
    const timingSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Teams actively hiring security engineers right now",
      criteria: [
        {
          id: "security_team",
          label: "Security hiring manager",
          description: "Leads a cloud security engineering team.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["security"],
        },
        {
          id: "hiring_now",
          label: "Actively hiring now",
          description: "Posted recently about an open security role.",
          kind: "preferred",
          category: "timing",
          evidence: "activity",
          weight: 4,
          terms: ["hiring"],
        },
      ],
    };

    const stale = calculateTargetingQualificationScore({
      spec: timingSpec,
      results: [
        result("security_team", "matched", {
          confidence: 0.9,
          sourceIds: ["post-old"],
        }),
        result("hiring_now", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: 730,
      isLikelyBot: false,
      threshold: 70,
    });
    const freshMultiSource = calculateTargetingQualificationScore({
      spec: timingSpec,
      results: [
        result("security_team", "matched", {
          confidence: 0.9,
          sourceIds: ["post-1"],
        }),
        result("hiring_now", "matched", {
          confidence: 0.9,
          sourceIds: ["post-2"],
        }),
      ],
      supportedSourceCount: 3,
      newestEvidenceAgeDays: 2,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(stale.breakdown.recency).toBeLessThanOrEqual(2);
    expect(freshMultiSource.breakdown.recency).toBe(15);
    expect(freshMultiSource.breakdown.signalQuality).toBeGreaterThan(
      stale.breakdown.signalQuality
    );
    expect(freshMultiSource.breakdown.total).toBeGreaterThan(
      stale.breakdown.total
    );
  });

  test("citing a verified source on a not_matched profile preference does not change the score", () => {
    const mixedSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Founders who can use our tool",
      criteria: [
        {
          id: "core_use",
          label: "Practical use",
          description: "Has a practical workflow for the tool.",
          kind: "required",
          category: "intent",
          evidence: "either",
          weight: 5,
          terms: ["workflow"],
        },
        {
          id: "pref_a",
          label: "Preference A",
          description: "Optional profile trait A.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["A"],
        },
        {
          id: "pref_b",
          label: "Preference B",
          description: "Optional profile trait B.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["B"],
        },
        {
          id: "pref_c",
          label: "Preference C",
          description: "Optional profile trait C.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["C"],
        },
      ],
    };

    const withoutCitation = calculateTargetingQualificationScore({
      spec: mixedSpec,
      results: [
        result("core_use", "matched", {
          confidence: 0.85,
          sourceIds: ["source-1"],
        }),
        result("pref_a", "not_matched", { confidence: 0.9, sourceIds: [] }),
        result("pref_b", "not_matched", { confidence: 0.9, sourceIds: [] }),
        result("pref_c", "not_matched", { confidence: 0.9, sourceIds: [] }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    const withCitation = calculateTargetingQualificationScore({
      spec: mixedSpec,
      results: [
        result("core_use", "matched", {
          confidence: 0.85,
          sourceIds: ["source-1"],
        }),
        result("pref_a", "not_matched", {
          confidence: 0.9,
          sourceIds: ["source-1"],
        }),
        result("pref_b", "not_matched", { confidence: 0.9, sourceIds: [] }),
        result("pref_c", "not_matched", { confidence: 0.9, sourceIds: [] }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(withCitation).toEqual(withoutCitation);
  });

  test("gaining weak partial support on an optional preference never reduces a strong required foundation", () => {
    const prefSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Cloud Security Engineers",
      criteria: [
        {
          id: "role",
          label: "Cloud Security Engineer",
          description: "Works as a Cloud Security Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Cloud Security Engineer"],
        },
        {
          id: "skill",
          label: "Bonus skill",
          description: "Optional bonus skill.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Terraform"],
        },
        {
          id: "signal",
          label: "Open to new role",
          description: "Optional recent activity signal.",
          kind: "preferred",
          category: "intent",
          evidence: "activity",
          weight: 5,
          terms: ["open to work"],
        },
      ],
    };

    const unknownSkill = calculateTargetingQualificationScore({
      spec: prefSpec,
      results: [
        result("role", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("skill", "unknown"),
        result("signal", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    const weakPartialSkill = calculateTargetingQualificationScore({
      spec: prefSpec,
      results: [
        result("role", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("skill", "partial", {
          confidence: 0.3,
          sourceIds: ["profile:1"],
        }),
        result("signal", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(unknownSkill.qualified).toBe(true);
    expect(weakPartialSkill.qualified).toBe(true);
    expect(weakPartialSkill.breakdown.signalQuality).toBeGreaterThanOrEqual(
      unknownSkill.breakdown.signalQuality
    );
    expect(weakPartialSkill.breakdown.total).toBeGreaterThanOrEqual(
      unknownSkill.breakdown.total
    );
  });

  test("high-confidence required language match cannot offset a low-confidence required role match", () => {
    const mixedSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Russian-speaking Cloud Security Engineers",
      criteria: [
        {
          id: "role",
          label: "Cloud Security Engineer",
          description: "Works as a hands-on Cloud Security Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Cloud Security Engineer"],
        },
        {
          id: "language",
          label: "Russian speaking",
          description: "Speaks Russian.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russian"],
        },
        {
          id: "activity_signal",
          label: "Open to new role",
          description: "Recent signal indicating openness to a new role.",
          kind: "preferred",
          category: "intent",
          evidence: "activity",
          weight: 3,
          terms: ["open to work"],
        },
      ],
    };

    const thinWithStrongLanguage = calculateTargetingQualificationScore({
      spec: mixedSpec,
      results: [
        result("role", "matched", {
          confidence: 0.5,
          sourceIds: ["profile:1"],
        }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: [],
        }),
        result("activity_signal", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(thinWithStrongLanguage.qualified).toBe(false);
    expect(thinWithStrongLanguage.breakdown.total).toBeLessThan(70);

    const withPreferredMatchesSpec: WorkspaceTargetingSpec = {
      ...mixedSpec,
      criteria: [
        ...mixedSpec.criteria.filter((c) => c.id !== "activity_signal"),
        {
          id: "location",
          label: "Europe based",
          description: "Located in Europe.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["Germany"],
        },
        {
          id: "english",
          label: "English speaking",
          description: "Speaks English.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["English"],
        },
      ],
    };

    const thinWithStrongPreferences = calculateTargetingQualificationScore({
      spec: withPreferredMatchesSpec,
      results: [
        result("role", "matched", {
          confidence: 0.5,
          sourceIds: ["profile:1"],
        }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: [],
        }),
        result("location", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("english", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(thinWithStrongPreferences.qualified).toBe(false);
    expect(thinWithStrongPreferences.breakdown.total).toBeLessThan(70);
  });

  test("many unknown preferred criteria do not drop a strong required match below threshold and matched preferences still lift the score", () => {
    const manyPrefSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Cloud Security Engineers with optional bonuses",
      criteria: [
        {
          id: "role",
          label: "Cloud Security Engineer",
          description: "Hands-on Cloud Security Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Cloud Security Engineer"],
        },
        {
          id: "pref_1",
          label: "Bonus 1",
          description: "Optional bonus 1.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["bonus1"],
        },
        {
          id: "pref_2",
          label: "Bonus 2",
          description: "Optional bonus 2.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["bonus2"],
        },
        {
          id: "pref_3",
          label: "Bonus 3",
          description: "Optional bonus 3.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["bonus3"],
        },
        {
          id: "pref_4",
          label: "Bonus 4",
          description: "Optional bonus 4.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["bonus4"],
        },
      ],
    };

    const allUnknown = calculateTargetingQualificationScore({
      spec: manyPrefSpec,
      results: [
        result("role", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("pref_1", "unknown"),
        result("pref_2", "unknown"),
        result("pref_3", "unknown"),
        result("pref_4", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    const oneMatched = calculateTargetingQualificationScore({
      spec: manyPrefSpec,
      results: [
        result("role", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("pref_1", "matched", {
          confidence: 0.9,
          sourceIds: ["profile:1"],
        }),
        result("pref_2", "unknown"),
        result("pref_3", "unknown"),
        result("pref_4", "unknown"),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(allUnknown.qualified).toBe(true);
    expect(allUnknown.breakdown.total).toBeGreaterThanOrEqual(70);
    expect(oneMatched.qualified).toBe(true);
    expect(oneMatched.breakdown.signalQuality).toBeGreaterThan(
      allUnknown.breakdown.signalQuality
    );
    expect(oneMatched.breakdown.total).toBeGreaterThan(
      allUnknown.breakdown.total
    );
  });

  test("downgrades an unsupported required either criterion to unknown while allowing verified sources to pass", () => {
    const eitherSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary: "Cloud Security Engineers",
      criteria: [
        {
          id: "hands_on",
          label: "Hands-on cloud security",
          description: "Hands-on cloud security experience.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["AWS"],
        },
        {
          id: "language",
          label: "Russian speaking",
          description: "Speaks Russian.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russian"],
        },
      ],
    };

    const reconciled = reconcileQualificationCriterionResults({
      spec: eitherSpec,
      results: [
        result("hands_on", "matched", { confidence: 0.95, sourceIds: [] }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
    });
    expect(reconciled[0]).toMatchObject({
      criterionId: "hands_on",
      verdict: "unknown",
      confidence: 0,
      sourceIds: [],
    });

    const unsupported = calculateTargetingQualificationScore({
      spec: eitherSpec,
      results: [
        result("hands_on", "matched", { confidence: 0.95, sourceIds: [] }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    expect(unsupported.qualified).toBe(false);
    expect(unsupported.hardFailureCriterionIds).toContain("hands_on");

    const supported = calculateTargetingQualificationScore({
      spec: eitherSpec,
      results: [
        result("hands_on", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("language", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });
    expect(supported.qualified).toBe(true);
    expect(supported.hardFailureCriterionIds).toEqual([]);
  });
});

describe("recruiting open_to_new_role scoring", () => {
  function buildRecruitingSpec(
    openToNewRoleKind: "preferred" | "required"
  ): WorkspaceTargetingSpec {
    return {
      version: 1,
      summary: "Russian-speaking Cloud Security Engineers outside Russia.",
      criteria: [
        {
          id: "cloud_security_role",
          label: "Cloud Security Engineer role",
          description: "Works as a Cloud Security Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Cloud Security Engineer"],
        },
        {
          id: "hands_on_cloud_security",
          label: "Hands-on cloud security",
          description: "Concrete AWS/GCP/Azure security engineering work.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["AWS", "GCP", "Azure"],
        },
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "Russian language fluency.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 4,
          terms: ["Russian"],
        },
        {
          id: "open_to_new_role",
          label: "Open to a new role",
          description: "Shows signals of being open to work or job-seeking.",
          kind: openToNewRoleKind,
          category: "intent",
          evidence: "either",
          weight: 3,
          terms: ["#OpenToWork", "open to work", "actively looking"],
        },
      ],
      searchHints: {
        entities: [],
        activityPhrases: [],
        roleTitles: ["Cloud Security Engineer"],
        locations: [],
        industries: [],
        companyNames: [],
        languageCodes: ["ru"],
        exclusionTerms: [],
      },
    };
  }

  test("keeps passive full-fit candidates qualified and ranks active seekers higher when preferred", () => {
    const recruitingSpec = buildRecruitingSpec("preferred");
    const passive = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_role", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.92,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.99,
          sourceIds: ["profile:1"],
        }),
        result("open_to_new_role", "unknown", {
          confidence: 0,
          sourceIds: [],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    const active = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_role", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.92,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.99,
          sourceIds: ["profile:1"],
        }),
        result("open_to_new_role", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(passive.qualified).toBe(true);
    expect(passive.hardFailureCriterionIds).toEqual([]);
    expect(active.qualified).toBe(true);
    expect(active.breakdown.total).toBeGreaterThan(passive.breakdown.total);
  });

  test("disqualifies passive candidates when open_to_new_role is required", () => {
    const recruitingSpec = buildRecruitingSpec("required");
    const passive = calculateTargetingQualificationScore({
      spec: recruitingSpec,
      results: [
        result("cloud_security_role", "matched", {
          confidence: 0.95,
          sourceIds: ["profile:1"],
        }),
        result("hands_on_cloud_security", "matched", {
          confidence: 0.92,
          sourceIds: ["profile:1"],
        }),
        result("russian_speaking", "matched", {
          confidence: 0.99,
          sourceIds: ["profile:1"],
        }),
        result("open_to_new_role", "unknown", {
          confidence: 0,
          sourceIds: [],
        }),
      ],
      supportedSourceCount: 1,
      newestEvidenceAgeDays: undefined,
      isLikelyBot: false,
      threshold: 70,
    });

    expect(passive.qualified).toBe(false);
    expect(passive.hardFailureCriterionIds).toContain("open_to_new_role");
  });
});
