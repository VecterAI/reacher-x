import { describe, expect, test } from "vitest";
import {
  DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS,
  DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS,
  MAX_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS,
  canReuseQualificationEvidenceForEnrichment,
  canReuseStoredLinkedInPosts,
  getStoredLinkedInEvidenceFetchedAt,
  isLinkedInEvidenceTimestampFresh,
  postsContainFinanceKeyword,
  resolveLinkedInEvidenceFreshnessMs,
  resolveLinkedInFinanceKeywordSearchMaxCalls,
  shouldRunLinkedInFinanceKeywordSearch,
  workspaceTargetingUsesFinanceSignals,
} from "./linkedinEvidenceReuseCore";

describe("linkedinEvidenceReuseCore", () => {
  test("resolves freshness window with 24h default and custom overrides", () => {
    expect(resolveLinkedInEvidenceFreshnessMs(undefined)).toBe(
      DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS
    );
    expect(resolveLinkedInEvidenceFreshnessMs("")).toBe(
      DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS
    );
    expect(resolveLinkedInEvidenceFreshnessMs("-5")).toBe(
      DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS
    );
    expect(resolveLinkedInEvidenceFreshnessMs("not-a-number")).toBe(
      DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS
    );
    expect(resolveLinkedInEvidenceFreshnessMs("6")).toBe(6 * 60 * 60 * 1000);
    expect(resolveLinkedInEvidenceFreshnessMs("0.5")).toBe(30 * 60 * 1000);
  });

  test("resolves finance keyword search maxCalls with default, disable, and clamp", () => {
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls(undefined)).toBe(
      DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS
    );
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls("0")).toBe(0);
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls("5")).toBe(5);
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls("999")).toBe(
      MAX_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS
    );
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls("-1")).toBe(
      DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS
    );
    expect(resolveLinkedInFinanceKeywordSearchMaxCalls("3.5")).toBe(
      DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS
    );
  });

  test("checks timestamp freshness and qualification evidence reuse preconditions", () => {
    const now = 1_800_000_000_000;
    expect(isLinkedInEvidenceTimestampFresh(now - 60_000, now)).toBe(true);
    expect(
      isLinkedInEvidenceTimestampFresh(
        now - DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS,
        now
      )
    ).toBe(true);
    expect(
      isLinkedInEvidenceTimestampFresh(
        now - DEFAULT_LINKEDIN_EVIDENCE_FRESHNESS_MS - 1,
        now
      )
    ).toBe(false);
    expect(isLinkedInEvidenceTimestampFresh(undefined, now)).toBe(false);

    expect(
      canReuseQualificationEvidenceForEnrichment({
        qualificationProfileData: { urn: "ACo123", firstName: "Ada" },
        qualificationEvidenceFetchedAt: now - 10_000,
        hasStoredEvidencePosts: true,
        nowMs: now,
      })
    ).toBe(true);

    // Empty profile object is rejected
    expect(
      canReuseQualificationEvidenceForEnrichment({
        qualificationProfileData: {},
        qualificationEvidenceFetchedAt: now - 10_000,
        hasStoredEvidencePosts: true,
        nowMs: now,
      })
    ).toBe(false);

    // Missing evidencePosts field falls back to live reads
    expect(
      canReuseQualificationEvidenceForEnrichment({
        qualificationProfileData: { urn: "ACo123" },
        qualificationEvidenceFetchedAt: now - 10_000,
        hasStoredEvidencePosts: false,
        nowMs: now,
      })
    ).toBe(false);
  });

  test("resolves latest stored evidence timestamp across qualification and enrichment", () => {
    expect(
      getStoredLinkedInEvidenceFetchedAt({
        qualificationEvidenceFetchedAt: 1000,
        enrichmentEvidenceFetchedAt: 2000,
      })
    ).toBe(2000);
    expect(
      getStoredLinkedInEvidenceFetchedAt({
        qualificationEvidenceFetchedAt: 3000,
      })
    ).toBe(3000);
    expect(getStoredLinkedInEvidenceFetchedAt({})).toBeUndefined();

    expect(
      canReuseStoredLinkedInPosts({
        fetchedAt: 1000,
        evidencePosts: [],
        nowMs: 2000,
        freshnessMs: 5000,
      })
    ).toBe(true);
    expect(
      canReuseStoredLinkedInPosts({
        fetchedAt: 1000,
        evidencePosts: undefined,
        nowMs: 2000,
        freshnessMs: 5000,
      })
    ).toBe(false);
  });

  test("matches finance keywords with word boundaries to avoid false positives", () => {
    expect(
      postsContainFinanceKeyword([
        { text: "We just crossed $40k MRR this month." },
      ])
    ).toBe(true);
    expect(
      postsContainFinanceKeyword([
        { text: "Excited to announce we raised our Series A!" },
      ])
    ).toBe(true);
    // "array" contains "arr" and "tomorrow" contains "mrr"-like letters, should not match
    expect(
      postsContainFinanceKeyword([
        { text: "Working on a TypeScript array helper tomorrow." },
      ])
    ).toBe(false);
  });

  test("gates finance keyword search by cap, existing posts, and workspace targeting", () => {
    const financeWorkspace = {
      description: "B2B SaaS founders who raised Series A or hit $1M ARR",
    };
    const creatorWorkspace = {
      description: "YouTube educators recording screen tutorials",
      icps: [
        {
          title: "Course creators",
          description: "People who teach software workflows online",
          painPoints: ["Video editing takes too long"],
        },
      ],
    };

    expect(workspaceTargetingUsesFinanceSignals(financeWorkspace)).toBe(true);
    expect(workspaceTargetingUsesFinanceSignals(creatorWorkspace)).toBe(false);

    expect(
      shouldRunLinkedInFinanceKeywordSearch({
        maxCalls: 0,
        workspace: financeWorkspace,
        existingPosts: [],
      })
    ).toEqual({ shouldRun: false, reason: "disabled_by_cap" });

    expect(
      shouldRunLinkedInFinanceKeywordSearch({
        maxCalls: 3,
        workspace: financeWorkspace,
        existingPosts: [{ text: "Bootstrapped to $25K MRR last quarter" }],
      })
    ).toEqual({ shouldRun: false, reason: "already_satisfied_by_posts" });

    expect(
      shouldRunLinkedInFinanceKeywordSearch({
        maxCalls: 3,
        workspace: creatorWorkspace,
        existingPosts: [{ text: "Just published a new tutorial." }],
      })
    ).toEqual({ shouldRun: false, reason: "workspace_not_targeting_finance" });

    expect(
      shouldRunLinkedInFinanceKeywordSearch({
        maxCalls: 3,
        workspace: financeWorkspace,
        existingPosts: [{ text: "Hiring a staff engineer." }],
      })
    ).toEqual({ shouldRun: true, reason: "run", maxCalls: 3 });
  });
});
