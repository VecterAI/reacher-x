import { afterEach, describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import {
  buildQualificationPositions,
  collectQualificationDiscoveryEvidence,
  computeQualificationExperienceSummary,
  formatQualificationPositionDate,
  getQualificationProfileText,
  normalizeQualificationPositionDate,
} from "./qualificationDiscoveryEvidenceCore";
import { prepareQualificationCandidates } from "./qualificationEvidenceCore";
import { sanitizeLinkedInProfileForWorkflow } from "./workflowSafeProspect";
import { areLinkedInProfileUrnsEquivalent } from "../integrations/linkedin/profileIdentity";

const prospect = {
  _id: "prospect",
  workspaceId: "workspace",
  platform: "linkedin",
  discoverySource: "search_people",
  qualificationStatus: "pending",
  linkedinUsername: "educator",
  linkedinUserUrn: "ACo123",
  data: { username: "educator", urn: "ACo123" },
  evidencePosts: [],
} as unknown as Doc<"prospects">;
const profile = {
  id: 123,
  urn: "ACo123",
  username: "educator",
  headline: "Course creator",
  summary: "I teach software workflows.",
  position: [
    {
      title: "Instructor",
      companyName: "Courses",
      description: "I record step-by-step software tutorials.",
    },
  ],
};
function context() {
  const runQuery = vi
    .fn()
    .mockResolvedValue({ description: "Find educators", icps: [] });
  const runAction = vi
    .fn()
    .mockResolvedValueOnce({ success: true, profile })
    .mockResolvedValueOnce({ posts: [] });
  const runMutation = vi.fn().mockResolvedValue(null);
  return {
    ctx: { runQuery, runAction, runMutation } as unknown as ActionCtx,
    runAction,
    runMutation,
  };
}
describe("people-search qualification evidence acquisition", () => {
  test("does not fetch activity again for social-search results", async () => {
    const mock = context();
    expect(
      await collectQualificationDiscoveryEvidence(mock.ctx, {
        ...prospect,
        discoverySource: "search_post",
      })
    ).toBeNull();
    expect(mock.runAction).not.toHaveBeenCalled();
  });
  test("a successful empty activity lookup still retains real responsibilities and a profile source", async () => {
    const mock = context();
    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    expect(result?.evidencePosts).toEqual([]);
    expect(getQualificationProfileText(result!.profileData)).toContain(
      "I record step-by-step software tutorials."
    );
    expect(result?.profileData.url).toBe(
      "https://www.linkedin.com/in/educator"
    );
    expect(mock.runMutation).toHaveBeenCalledOnce();
    expect(mock.runAction.mock.calls[1][1]).toEqual({
      urn: "ACo123",
      maxPosts: 10,
    });
  });
  test("normalizes fetched activity into verifiable stable source identities", async () => {
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: true, profile })
      .mockResolvedValueOnce({
        posts: [
          {
            urn: "urn:li:activity:7501008973442039808",
            text: "I record software tutorials",
            author: { urn: "ACo123" },
          },
        ],
      });
    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    const candidates = prepareQualificationCandidates({
      platform: "linkedin",
      profileData: result!.profileData,
      evidencePosts: result!.evidencePosts,
      discoveryQueries: [],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].sourceId).toBe("urn:li:activity:7501008973442039808");
  });
  test.each(["profile", "activity"])(
    "%s provider failure throws without caching a false negative",
    async (stage) => {
      const mock = context();
      mock.runAction.mockReset();
      if (stage === "activity")
        mock.runAction.mockResolvedValueOnce({ success: true, profile });
      mock.runAction.mockRejectedValueOnce(new Error("Provider rate limited"));
      await expect(
        collectQualificationDiscoveryEvidence(mock.ctx, prospect)
      ).rejects.toThrow("rate limited");
      expect(mock.runMutation).not.toHaveBeenCalled();
    }
  );
  test("profile provider's soft failure also retries", async () => {
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: false, error: "503 unavailable" });
    await expect(
      collectQualificationDiscoveryEvidence(mock.ctx, prospect)
    ).rejects.toThrow("503 unavailable");
    expect(mock.runMutation).not.toHaveBeenCalled();
  });
  test("rejects evidence returned for a different person", async () => {
    const mock = context();
    mock.runAction.mockReset().mockResolvedValueOnce({
      success: true,
      profile: { ...profile, id: 999, urn: "other", username: "other" },
    });
    await expect(
      collectQualificationDiscoveryEvidence(mock.ctx, prospect)
    ).rejects.toThrow("different profile");
    expect(mock.runMutation).not.toHaveBeenCalled();
  });
  test("retry uses the successfully cached evidence without more external requests", async () => {
    const mock = context();
    const result = await collectQualificationDiscoveryEvidence(mock.ctx, {
      ...prospect,
      qualificationProfileData: profile,
      qualificationEvidenceFetchedAt: 1,
    });
    expect(result?.profileData).toEqual(profile);
    expect(mock.runAction).not.toHaveBeenCalled();
  });
  test("a matching username cannot override a conflicting stable profile identity", async () => {
    const mock = context();
    mock.runAction.mockReset().mockResolvedValueOnce({
      success: true,
      profile: { ...profile, id: 999, urn: "ACoOther" },
    });
    await expect(
      collectQualificationDiscoveryEvidence(mock.ctx, prospect)
    ).rejects.toThrow("different profile");
    expect(mock.runAction).toHaveBeenCalledOnce();
    expect(mock.runMutation).not.toHaveBeenCalled();
  });
  test("a matching stable identity allows a renamed username", async () => {
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({
        success: true,
        profile: { ...profile, username: "renamed-educator" },
      })
      .mockResolvedValueOnce({ posts: [] });
    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    expect(result?.profileData.url).toBe(
      "https://www.linkedin.com/in/renamed-educator"
    );
    expect(mock.runMutation).toHaveBeenCalledOnce();
  });
  test("username-only seeds can still acquire verified evidence", async () => {
    const mock = context();
    const result = await collectQualificationDiscoveryEvidence(mock.ctx, {
      ...prospect,
      linkedinUserUrn: undefined,
      data: { username: "educator" },
    });
    expect(result?.profileData.urn).toBe("ACo123");
    expect(mock.runMutation).toHaveBeenCalledOnce();
  });
});

test.each([
  { ...profile, username: undefined },
  { ...profile, username: "urn:li:fsd_profile:ACo123" },
  { ...profile, username: "bad/name" },
  { ...profile, urn: undefined },
  { ...profile, urn: "   " },
])(
  "incomplete provider identifiers do not fetch posts or persist fabricated URLs",
  async (incompleteProfile) => {
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: true, profile: incompleteProfile });
    const seed = {
      ...prospect,
      linkedinUserUrn: undefined,
      data: { urn: String(profile.id) },
    };
    // Identity can still be verified through the stable numeric provider ID.
    await expect(
      collectQualificationDiscoveryEvidence(mock.ctx, seed)
    ).rejects.toThrow("valid public username or URN");
    expect(mock.runAction).toHaveBeenCalledOnce();
    expect(mock.runMutation).not.toHaveBeenCalled();
  }
);
test("a known username remains usable when the provider returns only the matching URN", async () => {
  const mock = context();
  mock.runAction
    .mockReset()
    .mockResolvedValueOnce({
      success: true,
      profile: { ...profile, username: undefined },
    })
    .mockResolvedValueOnce({ posts: [] });
  const result = await collectQualificationDiscoveryEvidence(
    mock.ctx,
    prospect
  );
  expect(result?.profileData.url).toBe("https://www.linkedin.com/in/educator");
});

describe("LinkedIn role dates and experience summary (#161)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("normalizes valid dates and treats zero/missing years and months safely", () => {
    expect(
      normalizeQualificationPositionDate({ year: 2018, month: 3, day: 1 })
    ).toEqual({ year: 2018, month: 3 });
    expect(
      normalizeQualificationPositionDate({ year: 2015, month: 0, day: 0 })
    ).toEqual({ year: 2015 });
    expect(
      normalizeQualificationPositionDate({ year: 0, month: 5 })
    ).toBeUndefined();
    expect(normalizeQualificationPositionDate(undefined)).toBeUndefined();
    expect(formatQualificationPositionDate({ year: 2018, month: 3 })).toBe(
      "Mar 2018"
    );
    expect(formatQualificationPositionDate({ year: 2015 })).toBe("2015");
  });

  test("prefers fullPositions over position, keeps 10 dated roles, and caps descriptions to first 5", () => {
    const fullPositions = Array.from({ length: 12 }, (_, idx) => ({
      title: `Role ${idx + 1}`,
      companyName: `Company ${idx + 1}`,
      description: `Description ${idx + 1} ${"x".repeat(4100)}`,
      start: { year: 2026 - idx, month: idx === 1 ? 0 : 3, day: 0 },
      ...(idx === 0
        ? { end: { year: 0, month: 0, day: 0 } }
        : { end: { year: 2027 - idx, month: 2, day: 0 } }),
    }));
    const positions = buildQualificationPositions({
      fullPositions,
      position: [{ title: "Fallback", companyName: "OldCo" }],
    });

    expect(positions).toHaveLength(10);
    expect(positions[0]).toMatchObject({
      title: "Role 1",
      companyName: "Company 1",
      start: { year: 2026, month: 3 },
      isCurrent: true,
    });
    expect(positions[0].end).toBeUndefined();
    expect(positions[0].description).toHaveLength(4000);
    expect(positions[1].start).toEqual({ year: 2025 });
    expect(positions[4].description).toBeDefined();
    expect(positions[5].description).toBeUndefined();
    expect(positions[9].start).toEqual({ year: 2017, month: 3 });
  });

  test("falls back to position when fullPositions is empty and omits experienceSummary when undated", () => {
    const positions = buildQualificationPositions({
      fullPositions: [],
      position: [{ title: "Instructor", companyName: "Courses" }],
    });
    expect(positions).toHaveLength(1);
    expect(positions[0].title).toBe("Instructor");
    expect(computeQualificationExperienceSummary(positions)).toBeUndefined();
  });

  test("collectQualificationDiscoveryEvidence stores dated roles, experienceSummary, and citable profile text", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 22));
    const datedProfile = {
      ...profile,
      fullPositions: [
        {
          title: "Senior Software Engineer",
          companyName: "Acme",
          description: "Leads platform systems.",
          start: { year: 2023, month: 1, day: 0 },
          end: { year: 0, month: 0, day: 0 },
        },
        {
          title: "Software Engineer",
          companyName: "Beta",
          description: "Built backend APIs.",
          start: { year: 2018, month: 3, day: 0 },
          end: { year: 2022, month: 12, day: 0 },
        },
      ],
    };
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: true, profile: datedProfile })
      .mockResolvedValueOnce({ posts: [] });

    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    expect(result?.profileData.experienceSummary).toEqual({
      yearsSinceFirstRole: 8.8,
      yearsInCurrentRole: 4,
    });

    const profileText = getQualificationProfileText(result!.profileData);
    expect(profileText).toContain(
      "Experience summary: 8.8 years since first role, 4 years in current role"
    );
    expect(profileText).toContain(
      "Senior Software Engineer, Acme (Jan 2023 to present)"
    );
    expect(profileText).toContain(
      "Software Engineer, Beta (Mar 2018 to Dec 2022)"
    );
  });

  test("computes yearsSinceFirstRole across roles beyond the 10-role display cap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 22));
    const longHistoryProfile = {
      ...profile,
      fullPositions: Array.from({ length: 12 }, (_, idx) => ({
        title: `Role ${idx + 1}`,
        companyName: `Company ${idx + 1}`,
        start: { year: 2026 - idx, month: 1, day: 0 },
        ...(idx === 0
          ? { end: { year: 0, month: 0, day: 0 } }
          : { end: { year: 2027 - idx, month: 1, day: 0 } }),
      })),
    };
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: true, profile: longHistoryProfile })
      .mockResolvedValueOnce({ posts: [] });

    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    expect(result?.profileData.position).toHaveLength(10);
    // Earliest role started Jan 2015 (~12 years before Dec 2026), not Jan 2017.
    expect(result?.profileData.experienceSummary).toEqual({
      yearsSinceFirstRole: 12,
      yearsInCurrentRole: 1,
    });
  });

  test("preserves LinkedIn languages and discovery profileLanguage in profileData and citable text", async () => {
    const profileWithLanguages = {
      ...profile,
      languages: [
        { name: "Russian", proficiency: "NATIVE_OR_BILINGUAL" },
        { language: "English", level: "FULL_PROFESSIONAL" },
        "German",
      ],
    };
    const prospectWithLang = {
      ...prospect,
      discoveryContext: {
        linkedinSurface: "people" as const,
        linkedinProfileLanguage: "ru",
      },
    } as Doc<"prospects">;
    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({ success: true, profile: profileWithLanguages })
      .mockResolvedValueOnce({ posts: [] });

    const result = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospectWithLang
    );
    expect(result?.profileData.languages).toEqual([
      { name: "Russian", proficiency: "NATIVE_OR_BILINGUAL" },
      { name: "English", proficiency: "FULL_PROFESSIONAL" },
      { name: "German" },
    ]);
    expect(result?.profileData.profileLanguage).toBe("ru");

    const profileText = getQualificationProfileText(result!.profileData);
    expect(profileText).toContain(
      "Languages: Russian (Native or bilingual), English (Full professional), German"
    );
    expect(profileText).toContain("LinkedIn profile language: Russian (ru)");
  });

  test("sanitizeLinkedInProfileForWorkflow caps languages at 12 and preserves profileLanguage", () => {
    const sanitized = sanitizeLinkedInProfileForWorkflow({
      username: "growth-pm",
      profileLanguage: "ru",
      languages: Array.from({ length: 15 }, (_, index) => ({
        name: `Language ${index + 1}`,
        proficiency: "PROFESSIONAL_WORKING",
      })),
    });
    expect(sanitized.profileLanguage).toBe("ru");
    expect(sanitized.languages).toHaveLength(12);
    expect((sanitized.languages as Array<{ name: string }>)[0]).toEqual({
      name: "Language 1",
      proficiency: "PROFESSIONAL_WORKING",
    });
  });

  test("areLinkedInProfileUrnsEquivalent matches ACw search URNs to canonical ACo profile URNs", () => {
    expect(
      areLinkedInProfileUrnsEquivalent(
        "urn:li:fsd_profile:ACoAAGB263MBD42XNPZnYvbKY5oyJ8b0bMSwFA8",
        "ACwAAGB263MB_zUTaLZHywK2aKhM3CXxUM5fTuI"
      )
    ).toBe(true);
    expect(
      areLinkedInProfileUrnsEquivalent(
        "urn:li:fsd_profile:ACoAACsHVyAB2YGnmEzUnk8shBJqTqutV0UqLlY",
        "ACwAAGB263MB_zUTaLZHywK2aKhM3CXxUM5fTuI"
      )
    ).toBe(false);
    expect(
      areLinkedInProfileUrnsEquivalent(
        "urn:li:fsd_profile:ACoAAGB263MBD42XNPZnYvbKY5oyJ8b0bMSwFA8",
        "urn:li:fsd_profile:ACoAAGB263MB_DIFFERENT_SIGNATURE_BYTES"
      )
    ).toBe(false);
    expect(areLinkedInProfileUrnsEquivalent("12345", "12345")).toBe(true);
    expect(areLinkedInProfileUrnsEquivalent("12345", "99999")).toBe(false);
  });

  test("preserves affirmative openToWork and hiring badges and omits false or absent ones", async () => {
    const sanitizedActive = sanitizeLinkedInProfileForWorkflow({
      username: "candidate",
      isOpenToWork: true,
      isHiring: true,
    });
    expect(sanitizedActive.isOpenToWork).toBe(true);
    expect(sanitizedActive.isHiring).toBe(true);

    const sanitizedInactive = sanitizeLinkedInProfileForWorkflow({
      username: "candidate",
      isOpenToWork: false,
      hiring: false,
    });
    expect("isOpenToWork" in sanitizedInactive).toBe(false);
    expect("isHiring" in sanitizedInactive).toBe(false);

    const activeText = getQualificationProfileText({
      headline: "Engineer",
      isOpenToWork: true,
      isHiring: true,
    });
    expect(activeText).toContain("LinkedIn profile badge: Open to work");
    expect(activeText).toContain("LinkedIn profile badge: Hiring");

    const inactiveText = getQualificationProfileText({
      headline: "Engineer",
      isOpenToWork: false,
      isHiring: false,
    });
    expect(inactiveText).not.toContain("Open to work");
    expect(inactiveText).not.toContain("Hiring");

    const mock = context();
    mock.runAction
      .mockReset()
      .mockResolvedValueOnce({
        success: true,
        profile: { ...profile, isOpenToWork: true, isHiring: true },
      })
      .mockResolvedValueOnce({ posts: [] });
    const collected = await collectQualificationDiscoveryEvidence(
      mock.ctx,
      prospect
    );
    expect(collected?.profileData.isOpenToWork).toBe(true);
    expect(collected?.profileData.isHiring).toBe(true);
    expect(getQualificationProfileText(collected!.profileData)).toContain(
      "LinkedIn profile badge: Open to work"
    );
    expect(getQualificationProfileText(collected!.profileData)).toContain(
      "LinkedIn profile badge: Hiring"
    );
  });
});
