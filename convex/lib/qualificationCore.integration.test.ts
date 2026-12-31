import { afterEach, describe, expect, test, vi } from "vitest";
import { qualifyProspectCore } from "./qualificationCore";
import { robustGenerateObject } from "./ai";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";

vi.mock("./ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai")>()),
  robustGenerateObject: vi.fn(),
}));
const spec: WorkspaceTargetingSpec = {
  version: 1,
  summary: "Find current users to offer services",
  criteria: [
    {
      id: "usage",
      label: "Current use",
      description: "Currently uses the product",
      kind: "required",
      category: "intent",
      evidence: "activity",
      weight: 5,
      terms: [],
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
const text = "I use the product daily. No service offers, please.";
const candidateId = "social:twitter:123";
const params = {
  routing: "reasoning" as const,
  platform: "twitter" as const,
  evidencePosts: [
    {
      id_str: "123",
      url: "https://x.com/author/status/123",
      full_text: text,
      user: { id_str: "42" },
      created_at: "2026-09-04T12:00:00Z",
    },
  ],
  profileData: { id_str: "42" },
  targetingSpec: spec,
  discoveryQueries: [],
  totalKeywords: 1,
  icpDescription: spec.summary,
};
function response(
  verdict: "matched" | "partial" | "not_matched" = "matched",
  conflict = false,
  evidenceCandidateId = candidateId
) {
  return {
    object: {
      goalAssessment: {
        objective: spec.summary,
        rationale:
          "Compare the user's service offer with this author's stated preference",
        verdict: conflict ? "contradicted" : "unknown",
        candidateId: conflict ? candidateId : "",
        conflictingQuote: conflict ? "No service offers, please." : "",
      },
      criterionResults: [
        {
          criterionId: "usage",
          verdict,
          confidence: 1,
          rationale: "Direct use evidence",
          candidateIds: [candidateId],
        },
      ],
      evidenceDecisions: [
        {
          candidateId: evidenceCandidateId,
          supportsQualification: verdict !== "not_matched",
          supportingQuote:
            verdict !== "not_matched" ? "I use the product daily." : "",
        },
      ],
      reasoning: "Evidence assessment",
      isLikelyBot: false,
      botFlags: [],
    },
  } as Awaited<ReturnType<typeof robustGenerateObject>>;
}
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("evidence-backed qualification verification", () => {
  test("a provisional positive is reviewed against the same evidence by the strong route", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    vi.mocked(robustGenerateObject)
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response("matched", true));
    const result = await qualifyProspectCore(params);
    expect(result.qualified).toBe(false);
    expect(result.reasoning).toContain("Evidence contradicts");
    expect(robustGenerateObject).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(robustGenerateObject).mock.calls.map(([args]) => args.routing)
    ).toEqual(["reasoning", "onboarding"]);
    expect(
      vi
        .mocked(robustGenerateObject)
        .mock.calls.map(([args]) => args.nativeStructuredOutput)
    ).toEqual([true, false]);
    expect(
      vi.mocked(robustGenerateObject).mock.calls[1][0].fallbackRouting
    ).toBeUndefined();
    expect(vi.mocked(robustGenerateObject).mock.calls[1][0].prompt).toContain(
      text
    );
  });
  test("clear negative cases do not incur a second model pass", async () => {
    vi.mocked(robustGenerateObject).mockResolvedValueOnce(
      response("not_matched")
    );
    expect((await qualifyProspectCore(params)).qualified).toBe(false);
    expect(robustGenerateObject).toHaveBeenCalledTimes(1);
  });
  test("a first-pass provider failure rebuilds compatible strong-route parameters", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    vi.mocked(robustGenerateObject)
      .mockRejectedValueOnce(new Error("First-pass provider unavailable"))
      .mockResolvedValueOnce(response());
    expect((await qualifyProspectCore(params)).qualified).toBe(true);
    const calls = vi.mocked(robustGenerateObject).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].fallbackRouting).toBeUndefined();
    expect(calls[1][0].routing).toBe("onboarding");
    expect(calls[1][0].nativeStructuredOutput).toBe(false);
    expect(calls[1][0].fallbackRouting).toBeUndefined();
  });
  test("an evidence-backed first-pass false negative gets the same strong review", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    vi.mocked(robustGenerateObject)
      .mockResolvedValueOnce(response("partial"))
      .mockResolvedValueOnce(response());
    expect((await qualifyProspectCore(params)).qualified).toBe(true);
    expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  });
  test("preview already uses the strong route and is not evaluated twice", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    vi.mocked(robustGenerateObject).mockResolvedValueOnce(response());
    expect(
      (await qualifyProspectCore({ ...params, routing: "onboarding" }))
        .qualified
    ).toBe(true);
    expect(robustGenerateObject).toHaveBeenCalledTimes(1);
  });
  test("a claimed essential activity match with broken source references is independently verified", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    const provisional = response("matched", false, "invalid-source");
    vi.mocked(robustGenerateObject)
      .mockResolvedValueOnce(provisional)
      .mockResolvedValueOnce(response());
    expect((await qualifyProspectCore(params)).qualified).toBe(true);
    expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  });
  test("verification cannot publish a claimed match whose sources remain invalid", async () => {
    const provisional = response("matched", false, "invalid-source");
    vi.mocked(robustGenerateObject).mockResolvedValue(provisional);
    const result = await qualifyProspectCore(params);
    expect(result.qualified).toBe(false);
    expect(result.qualificationSources).toEqual([]);
    expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  });
  test("a verifier outage remains an evaluation failure, never a published first-pass positive", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00Z"));
    vi.mocked(robustGenerateObject)
      .mockResolvedValueOnce(response())
      .mockRejectedValueOnce(new Error("Verifier unavailable"));
    await expect(qualifyProspectCore(params)).rejects.toThrow(
      "Verifier unavailable"
    );
    expect(robustGenerateObject).toHaveBeenCalledTimes(2);
  });
});

describe("direct strong qualification and profile evidence", () => {
  test("default uses one strong evaluation even for an immediate negative", async () => {
    vi.mocked(robustGenerateObject).mockResolvedValueOnce(
      response("not_matched")
    );
    await qualifyProspectCore({ ...params, routing: undefined });
    expect(robustGenerateObject).toHaveBeenCalledOnce();
    expect(vi.mocked(robustGenerateObject).mock.calls[0][0]).toMatchObject({
      routing: "onboarding",
      maxOutputTokens: 16_384,
      nativeStructuredOutput: false,
    });
  });
  test.each(["profile", "either", "activity"] as const)(
    "profile evidence respects %s criterion requirements",
    async (evidence) => {
      // Old workers lack URL.parse during a Node runtime rollout.
      vi.spyOn(URL, "parse").mockImplementation(() => {
        throw new TypeError("URL.parse is unavailable");
      });
      const id = "profile:linkedin:ACo123";
      const resultObject = response().object as Record<string, unknown>;
      vi.mocked(robustGenerateObject).mockResolvedValueOnce({
        object: {
          ...resultObject,
          criterionResults: [
            {
              criterionId: "usage",
              verdict: "matched",
              confidence: 1,
              rationale: "Records software tutorials as an instructor",
              candidateIds: [id],
            },
          ],
          evidenceDecisions: [
            {
              candidateId: id,
              supportsQualification: true,
              supportingQuote: "I record software tutorials.",
            },
          ],
          reasoning:
            "Creates software tutorials as an instructor, a practical screen-recording workflow.",
        },
      } as Awaited<ReturnType<typeof robustGenerateObject>>);
      const result = await qualifyProspectCore({
        ...params,
        routing: undefined,
        platform: "linkedin",
        evidencePosts: [],
        profileData: { urn: "ACo123" },
        profileEvidence: {
          authorId: "ACo123",
          url: "https://www.linkedin.com/in/educator",
          text: "I record software tutorials.",
        },
        targetingSpec: {
          ...spec,
          criteria: spec.criteria.map((c) => ({ ...c, evidence })),
        },
      });
      expect(result.qualificationVerification.candidateSourceCount).toBe(1);
      expect(result.qualificationSources[0].evidenceKind).toBe("profile");
      expect(result.scoreBreakdown.recency).toBe(0);
      expect(result.criterionResults[0].verdict).toBe(
        evidence === "activity" ? "unknown" : "matched"
      );
      // Verified profile evidence satisfies profile and either criteria, but not activity-only criteria.
      expect(result.qualified).toBe(evidence !== "activity");
      if (evidence !== "activity") expect(result.score).toBeGreaterThan(0);
      expect(result.matchReasoning).not.toContain("usage");
    }
  );
  test("invented or malformed profile evidence cannot bypass proof validation", async () => {
    for (const url of ["not-a-url", "https://evil.example/in/educator"]) {
      const result = await qualifyProspectCore({
        ...params,
        routing: undefined,
        platform: "linkedin",
        evidencePosts: [],
        profileData: { urn: "ACo123" },
        profileEvidence: {
          authorId: "ACo123",
          url,
          text: "I record software tutorials.",
        },
      });
      expect(result.qualified).toBe(false);
      expect(result.evidenceCount).toBe(0);
    }
    expect(robustGenerateObject).not.toHaveBeenCalled();
  });
  test("prompt treats profileLanguage and localized labels as valid language evidence", async () => {
    vi.mocked(robustGenerateObject).mockResolvedValueOnce(
      response("not_matched")
    );
    await qualifyProspectCore(params);
    const stableContext =
      vi.mocked(robustGenerateObject).mock.calls[0]?.[0].stableContext;
    expect(stableContext).toContain("profile or either language criterion");
    expect(stableContext).toContain(
      "profileLanguage / LinkedIn profile language"
    );
    expect(stableContext).toContain("Английский");
    expect(stableContext).toContain(
      "Do not treat omitting that language from a languages list as counterevidence"
    );
    expect(stableContext).toContain("bare headline or job title");
  });

  test("two candidates in the same workspace share identical cached prefix and session ID while volatile data stays in prompt", async () => {
    vi.mocked(robustGenerateObject)
      .mockResolvedValueOnce(response("not_matched"))
      .mockResolvedValueOnce(response("not_matched"));

    await qualifyProspectCore({
      ...params,
      routing: "onboarding",
      workspaceMemoryPolicy: "Candidate A policy memory",
      profileData: { id_str: "candidate-a", bio: "Candidate Alpha" },
      evidencePosts: [
        {
          id_str: "post-a",
          url: "https://x.com/alpha/status/post-a",
          full_text: "Alpha unique tweet text",
          user: { id_str: "candidate-a" },
          created_at: "2026-09-04T12:00:00Z",
        },
      ],
      now: Date.parse("2026-09-05T12:00:00Z"),
    });
    await qualifyProspectCore({
      ...params,
      routing: "onboarding",
      workspaceMemoryPolicy: "Candidate B policy memory",
      profileData: { id_str: "candidate-b", bio: "Candidate Beta" },
      evidencePosts: [
        {
          id_str: "post-b",
          url: "https://x.com/beta/status/post-b",
          full_text: "Beta unique tweet text",
          user: { id_str: "candidate-b" },
          created_at: "2026-09-04T12:00:00Z",
        },
      ],
      now: Date.parse("2026-09-05T12:00:00Z"),
    });

    const firstCall = vi.mocked(robustGenerateObject).mock.calls[0]?.[0];
    const secondCall = vi.mocked(robustGenerateObject).mock.calls[1]?.[0];
    expect(firstCall?.system).toBe(secondCall?.system);
    expect(firstCall?.stableContext).toBe(secondCall?.stableContext);
    expect(firstCall?.promptCache).toEqual(secondCall?.promptCache);
    expect(firstCall?.promptCache?.enabled).toBe(true);
    expect(firstCall?.system).not.toContain("Candidate A policy memory");
    expect(firstCall?.stableContext).toContain(spec.summary);
    expect(firstCall?.stableContext).not.toContain("Candidate A policy memory");
    expect(firstCall?.stableContext).not.toContain("Candidate Alpha");
    expect(firstCall?.stableContext).not.toContain("Alpha unique tweet text");
    expect(firstCall?.prompt).toContain("Candidate A policy memory");
    expect(firstCall?.prompt).toContain("Candidate Alpha");
    expect(firstCall?.prompt).toContain("Alpha unique tweet text");
    expect(secondCall?.prompt).toContain("Candidate B policy memory");
    expect(secondCall?.prompt).toContain("Candidate Beta");
    expect(secondCall?.prompt).toContain("Beta unique tweet text");
  });

  test("passive LinkedIn recruiting candidates qualify with concrete profile proof while thin low-confidence profiles still fail", async () => {
    const id = "profile:linkedin:ACoRecruit1";
    const recruitingSpec: WorkspaceTargetingSpec = {
      ...spec,
      summary:
        "Russian-speaking Cloud Security Engineers outside Russia and Ukraine",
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
          id: "hands_on",
          label: "Hands-on cloud security",
          description: "Hands-on AWS/GCP/Azure security work.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["AWS"],
        },
        {
          id: "russian",
          label: "Russian speaking",
          description: "Speaks Russian.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russian"],
        },
        {
          id: "open_to_new_role",
          label: "Open to a new role",
          description: "Shows recent intent to switch jobs.",
          kind: "preferred",
          category: "intent",
          evidence: "activity",
          weight: 3,
          terms: ["open to work"],
        },
        {
          id: "k8s",
          label: "Kubernetes",
          description: "Experience with Kubernetes security.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "either",
          weight: 3,
          terms: ["Kubernetes"],
        },
        {
          id: "ru_ua_exclusion",
          label: "Located in Russia or Ukraine",
          description: "Located in Russia or Ukraine.",
          kind: "exclusion",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russia", "Ukraine"],
        },
      ],
    };

    const runPassive = async (
      roleConfidence: number,
      profileText: string,
      languageConfidence = roleConfidence
    ) => {
      const base = response().object as Record<string, unknown>;
      vi.mocked(robustGenerateObject).mockResolvedValueOnce({
        object: {
          ...base,
          criterionResults: [
            {
              criterionId: "role",
              verdict: "matched",
              confidence: roleConfidence,
              rationale: "Cloud Security Engineer in Berlin.",
              candidateIds: [id],
            },
            {
              criterionId: "hands_on",
              verdict: "matched",
              confidence: roleConfidence,
              rationale: "Hands-on AWS IAM and CSPM engineering.",
              candidateIds: [id],
            },
            {
              criterionId: "russian",
              verdict: "matched",
              confidence: languageConfidence,
              rationale: "profileLanguage is ru.",
              candidateIds: [],
            },
            {
              criterionId: "open_to_new_role",
              verdict: "unknown",
              confidence: 0,
              rationale: "No dated posts.",
              candidateIds: [],
            },
            {
              criterionId: "k8s",
              verdict: "unknown",
              confidence: 0,
              rationale: "Not listed on profile.",
              candidateIds: [],
            },
            {
              criterionId: "ru_ua_exclusion",
              verdict: "not_matched",
              confidence: 0.95,
              rationale: "Based in Berlin, Germany.",
              candidateIds: [id],
            },
          ],
          evidenceDecisions: [
            {
              candidateId: id,
              supportsQualification: true,
              supportingQuote: profileText,
            },
          ],
          reasoning: "Passive LinkedIn engineer evaluated from profile data.",
        },
      } as Awaited<ReturnType<typeof robustGenerateObject>>);

      return await qualifyProspectCore({
        ...params,
        routing: undefined,
        platform: "linkedin",
        evidencePosts: [],
        profileData: {
          urn: "ACoRecruit1",
          profileLanguage: "ru",
          geoLocationName: "Berlin, Germany",
        },
        profileEvidence: {
          authorId: "ACoRecruit1",
          url: "https://www.linkedin.com/in/cloud-sec-eng",
          text: profileText,
        },
        targetingSpec: recruitingSpec,
      });
    };

    const strong = await runPassive(
      0.9,
      "Senior Cloud Security Engineer securing AWS IAM, GuardDuty, and Terraform pipelines."
    );
    expect(strong.qualified).toBe(true);
    expect(strong.scoreBreakdown.recency).toBe(0);
    expect(strong.score).toBeGreaterThanOrEqual(70);

    const thin = await runPassive(0.5, "Cloud Security Engineer");
    expect(thin.qualified).toBe(false);
    expect(thin.scoreBreakdown.recency).toBe(0);
    expect(thin.score).toBeLessThan(70);

    const thinMixedConfidence = await runPassive(
      0.5,
      "Cloud Security Engineer",
      0.95
    );
    expect(thinMixedConfidence.qualified).toBe(false);
    expect(thinMixedConfidence.scoreBreakdown.recency).toBe(0);
    expect(thinMixedConfidence.score).toBeLessThan(70);
  });

  test("downgrades a required profile criterion whose cited evidence fails verification instead of falling back to implicit support", async () => {
    const id = "profile:linkedin:ACoProfileReject";
    const profileSpec: WorkspaceTargetingSpec = {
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
          id: "russian",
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

    const base = response().object as Record<string, unknown>;
    vi.mocked(robustGenerateObject).mockResolvedValueOnce({
      object: {
        ...base,
        criterionResults: [
          {
            criterionId: "role",
            verdict: "matched",
            confidence: 0.95,
            rationale: "Claimed from an unverified source.",
            candidateIds: ["invalid-source"],
          },
          {
            criterionId: "russian",
            verdict: "matched",
            confidence: 0.95,
            rationale: "profileLanguage is ru.",
            candidateIds: [id],
          },
        ],
        evidenceDecisions: [
          {
            candidateId: id,
            supportsQualification: true,
            supportingQuote: "Speaks Russian and works in Berlin.",
          },
        ],
        reasoning: "Evaluated with one invalid citation.",
      },
    } as Awaited<ReturnType<typeof robustGenerateObject>>);

    const result = await qualifyProspectCore({
      ...params,
      routing: undefined,
      platform: "linkedin",
      evidencePosts: [],
      profileData: { urn: "ACoProfileReject", profileLanguage: "ru" },
      profileEvidence: {
        authorId: "ACoProfileReject",
        url: "https://www.linkedin.com/in/profile-reject",
        text: "Speaks Russian and works in Berlin.",
      },
      targetingSpec: profileSpec,
    });

    expect(result.criterionResults[0]).toMatchObject({
      criterionId: "role",
      verdict: "unknown",
      confidence: 0,
      sourceIds: [],
    });
    expect(result.criterionResults[0]?.rationale).toContain(
      "Cited evidence failed verification."
    );
    expect(result.qualified).toBe(false);
  });
});
