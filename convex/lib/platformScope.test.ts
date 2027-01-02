import { describe, expect, test } from "vitest";
import {
  evaluatePlatformFallbackOffer,
  inferPlatformScopeFromPrompt,
  normalizePlatformScope,
  normalizeWorkspaceTargetingSpec,
  reconcilePlatformScope,
  resolveWorkspacePlatformScope,
  validateExplicitDiscoveryPlatforms,
  type WorkspaceTargetingSpec,
} from "./targetingSpecCore";
import { getLearningTargetingFingerprint } from "./learningTargetingHelpers";
import {
  decideProspectingSchedule,
  resolveEnabledProviderRetryAfterAt,
} from "./prospectingSchedulingCore";
import { buildProspectingCycleOutcome } from "./prospectingCycleCore";

function makeBaseSpec(): WorkspaceTargetingSpec {
  return {
    version: 1,
    summary: "Find tech founders building developer tools.",
    criteria: [
      {
        id: "tech_founder",
        label: "Tech founder",
        description: "The person is a founder of a technology company.",
        kind: "required",
        category: "profile_fit",
        evidence: "either",
        weight: 5,
        terms: ["founder", "cto"],
      },
    ],
    searchHints: {
      entities: [],
      activityPhrases: ["building devtools"],
      roleTitles: ["Founder", "CTO"],
      locations: [],
      industries: ["Software"],
      companyNames: [],
      languageCodes: [],
      exclusionTerms: [],
    },
  };
}

describe("platformScope prompt inference and normalization", () => {
  test("infers X primary with allow_fallback when user mentions X without prohibiting LinkedIn", () => {
    expect(
      inferPlatformScopeFromPrompt("Find tech founders and CTOs on X")
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    });
  });

  test("infers strict X-only when user restricts or excludes LinkedIn", () => {
    expect(
      inferPlatformScopeFromPrompt(
        "Find tech founders on X only, no LinkedIn profiles"
      )
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    });

    expect(
      inferPlatformScopeFromPrompt("Search Twitter, exclude LinkedIn")
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    });

    // Adversarial natural-language exclusions ("not LinkedIn", "instead of LinkedIn", "do not search X")
    expect(
      inferPlatformScopeFromPrompt("Find founders on X, not LinkedIn")
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    });
    expect(
      inferPlatformScopeFromPrompt("Find CTOs on X instead of LinkedIn")
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    });
    expect(
      inferPlatformScopeFromPrompt(
        "Find engineering managers on LinkedIn, do not search X"
      )
    ).toEqual({
      platforms: ["linkedin"],
      fallbackPolicy: "strict",
      source: "prompt",
    });
  });

  test("infers LinkedIn-only strict and allow_fallback correctly", () => {
    expect(
      inferPlatformScopeFromPrompt("Find VP Engineering candidates on LinkedIn")
    ).toEqual({
      platforms: ["linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    });

    expect(
      inferPlatformScopeFromPrompt("LinkedIn only, don't search X")
    ).toEqual({
      platforms: ["linkedin"],
      fallbackPolicy: "strict",
      source: "prompt",
    });
  });

  test("does not false-positive on words containing X like ReacherX, 10x, or Series X", () => {
    expect(
      inferPlatformScopeFromPrompt(
        "Find 10x engineers and Series X founders who love ReacherX"
      )
    ).toBeUndefined();
  });

  test("normalizes order, deduplicates, and preserves legacy compatibility", () => {
    expect(
      normalizePlatformScope({
        platforms: ["linkedin", "twitter", "linkedin"],
        fallbackPolicy: "allow_fallback",
        source: "prompt",
      })
    ).toEqual({
      platforms: ["twitter", "linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    });

    expect(resolveWorkspacePlatformScope(undefined)).toEqual({
      platforms: ["twitter", "linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "default",
    });

    expect(() => validateExplicitDiscoveryPlatforms([])).toThrow(
      /at least one discovery platform/i
    );
    expect(() => validateExplicitDiscoveryPlatforms(["threads"])).toThrow(
      /unsupported discovery platform/i
    );
  });

  test("preserves user_override across revisions unless revision explicitly changes platforms", () => {
    const userOverride = {
      platforms: ["twitter"] as const,
      fallbackPolicy: "strict" as const,
      source: "user_override" as const,
    };

    expect(
      reconcilePlatformScope({
        previousScope: {
          ...userOverride,
          platforms: [...userOverride.platforms],
        },
        modelScope: {
          platforms: ["twitter", "linkedin"],
          fallbackPolicy: "allow_fallback",
          source: "default",
        },
        promptText: "Find founders",
        revisionFeedback: "Focus more on seed-stage AI founders",
      })
    ).toEqual(userOverride);

    expect(
      reconcilePlatformScope({
        previousScope: {
          ...userOverride,
          platforms: [...userOverride.platforms],
        },
        modelScope: {
          platforms: ["twitter", "linkedin"],
          fallbackPolicy: "allow_fallback",
          source: "prompt",
        },
        promptText: "Find founders",
        revisionFeedback: "Actually search both X and LinkedIn",
      })
    ).toEqual({
      platforms: ["twitter", "linkedin"],
      fallbackPolicy: "allow_fallback",
      source: "prompt",
    });
  });

  test("model output cannot soften an explicit strict prompt exclusion", () => {
    expect(
      reconcilePlatformScope({
        promptText: "Find CTOs only on X, no LinkedIn",
        modelScope: {
          platforms: ["twitter", "linkedin"],
          fallbackPolicy: "allow_fallback",
          source: "default",
        },
      })
    ).toEqual({
      platforms: ["twitter"],
      fallbackPolicy: "strict",
      source: "prompt",
    });
  });
});

describe("learning targeting fingerprint with platformScope", () => {
  test("legacy workspaces without platformScope keep identical fingerprint to default", () => {
    const baseSpec = normalizeWorkspaceTargetingSpec(makeBaseSpec());
    const legacyWorkspace = {
      description: "Find tech founders",
      rawUserDescription: "Find tech founders",
      useCaseKey: "customer_prospecting" as const,
      icps: [],
      targetingSpec: baseSpec,
    };
    const defaultScopedWorkspace = {
      ...legacyWorkspace,
      targetingSpec: {
        ...baseSpec,
        platformScope: {
          platforms: ["twitter", "linkedin"] as ("twitter" | "linkedin")[],
          fallbackPolicy: "allow_fallback" as const,
          source: "default" as const,
        },
      },
    };
    const xOnlyWorkspace = {
      ...legacyWorkspace,
      targetingSpec: {
        ...baseSpec,
        platformScope: {
          platforms: ["twitter"] as ("twitter" | "linkedin")[],
          fallbackPolicy: "allow_fallback" as const,
          source: "prompt" as const,
        },
      },
    };
    const xStrictWorkspace = {
      ...legacyWorkspace,
      targetingSpec: {
        ...baseSpec,
        platformScope: {
          platforms: ["twitter"] as ("twitter" | "linkedin")[],
          fallbackPolicy: "strict" as const,
          source: "prompt" as const,
        },
      },
    };

    const legacyHash = getLearningTargetingFingerprint(legacyWorkspace);
    expect(getLearningTargetingFingerprint(defaultScopedWorkspace)).toBe(
      legacyHash
    );
    expect(getLearningTargetingFingerprint(xOnlyWorkspace)).not.toBe(
      legacyHash
    );
    expect(getLearningTargetingFingerprint(xStrictWorkspace)).not.toBe(
      getLearningTargetingFingerprint(xOnlyWorkspace)
    );
  });
});

describe("scheduling and fallback evaluation per platformScope", () => {
  const schedulingConfig = {
    steadyStateIntervalMs: 3_600_000,
    bootstrap: {
      readyTarget: 12,
      intervalMs: 120_000,
      maxCycles: 8,
      noProgressTimeoutMs: 1_200_000,
      pendingQualificationYieldPercent: 25,
    },
  };

  test("disabled LinkedIn circuit outage never triggers provider_wait on an X-only workspace", () => {
    const now = 1_700_000_000_000;
    const retryAfterAt = resolveEnabledProviderRetryAfterAt({
      enabledPlatforms: ["twitter"],
      circuitsByPlatform: {
        twitter: { status: "closed" },
        linkedin: { status: "open", retryAfterAt: now + 600_000 },
      },
    });
    expect(retryAfterAt).toBeUndefined();

    const decision = decideProspectingSchedule({
      now,
      bootstrapStartedAt: now - 60_000,
      bootstrapCycleCount: 1,
      readyCount: 0,
      qualifiedCount: 0,
      enrichedCount: 0,
      pendingQualificationCount: 0,
      qualifiedPendingEnrichmentCount: 0,
      providerRetryAfterAt: retryAfterAt,
      config: schedulingConfig,
    });
    expect(decision.mode).toBe("accelerated_discovery");
  });

  test("open X circuit DOES trigger provider_wait on an X-only workspace even when LinkedIn is closed", () => {
    const now = 1_700_000_000_000;
    const retryAfterAt = resolveEnabledProviderRetryAfterAt({
      enabledPlatforms: ["twitter"],
      circuitsByPlatform: {
        twitter: { status: "open", retryAfterAt: now + 300_000 },
        linkedin: { status: "closed" },
      },
    });
    expect(retryAfterAt).toBe(now + 300_000);

    const decision = decideProspectingSchedule({
      now,
      bootstrapStartedAt: now - 60_000,
      bootstrapCycleCount: 1,
      readyCount: 0,
      qualifiedCount: 0,
      enrichedCount: 0,
      pendingQualificationCount: 0,
      qualifiedPendingEnrichmentCount: 0,
      providerRetryAfterAt: retryAfterAt,
      config: schedulingConfig,
    });
    expect(decision.mode).toBe("provider_wait");
    expect(decision.delayMs).toBe(300_000);
  });

  test("buildProspectingCycleOutcome filters out disabled platforms from failedPlatforms", () => {
    const outcome = buildProspectingCycleOutcome({
      twitterSaved: 4,
      linkedinSaved: 0,
      failedPlatforms: ["linkedin"],
      enabledPlatforms: ["twitter"],
    });
    expect(outcome.status).toBe("completed");
    expect(outcome.failedPlatforms).toBeUndefined();
    expect(outcome.prospectsFound).toBe(4);
  });

  test("evaluatePlatformFallbackOffer respects strict exclusions and surfaces opt-in offer for allow_fallback", () => {
    // Strict policy never offers fallback
    expect(
      evaluatePlatformFallbackOffer({
        platformScope: {
          platforms: ["twitter"],
          fallbackPolicy: "strict",
          source: "prompt",
        },
        readyCount: 0,
        bootstrapCycleCount: 5,
        primaryProviderUnavailable: true,
      })
    ).toBeNull();

    // allow_fallback offers suggestion after low-match cycles
    expect(
      evaluatePlatformFallbackOffer({
        platformScope: {
          platforms: ["twitter"],
          fallbackPolicy: "allow_fallback",
          source: "prompt",
        },
        readyCount: 1,
        bootstrapCycleCount: 2,
        primaryProviderUnavailable: false,
      })
    ).toEqual({
      primaryPlatform: "twitter",
      suggestedPlatform: "linkedin",
      reason: "low_matches",
    });

    // allow_fallback offers suggestion immediately on primary provider outage
    expect(
      evaluatePlatformFallbackOffer({
        platformScope: {
          platforms: ["linkedin"],
          fallbackPolicy: "allow_fallback",
          source: "prompt",
        },
        readyCount: 0,
        bootstrapCycleCount: 0,
        primaryProviderUnavailable: true,
      })
    ).toEqual({
      primaryPlatform: "linkedin",
      suggestedPlatform: "twitter",
      reason: "provider_unavailable",
    });

    // Dismissed offer stays hidden
    expect(
      evaluatePlatformFallbackOffer({
        platformScope: {
          platforms: ["twitter"],
          fallbackPolicy: "allow_fallback",
          source: "prompt",
        },
        readyCount: 0,
        bootstrapCycleCount: 4,
        primaryProviderUnavailable: false,
        dismissed: true,
      })
    ).toBeNull();
  });
});
