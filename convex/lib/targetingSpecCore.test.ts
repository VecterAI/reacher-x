import { describe, expect, test } from "vitest";
import {
  buildLegacyWorkspaceTargetingSpec,
  getAllowedDiscoveryStages,
  getRequiredDiscoverySearchFilterFlags,
  getStricterDiscoveryStage,
  normalizeWorkspaceTargetingSpec,
  resolveDiscoverySearchFiltersForStage,
  shouldUseLinkedInPeopleDiscovery,
  shouldUseLinkedInPostsDiscovery,
  type WorkspaceTargetingSpec,
} from "./targetingSpecCore";

function exampleSpec(): WorkspaceTargetingSpec {
  return {
    version: 1,
    summary: "Find organizers seeking sponsors for technology events.",
    criteria: [
      {
        id: "Event organizer",
        label: "Organizes technology events",
        description: "The person organizes a relevant event.",
        kind: "preferred",
        category: "profile_fit",
        evidence: "either",
        weight: 3,
        terms: ["conference organizer", "event host"],
      },
      {
        id: "Event organizer",
        label: "Currently seeking sponsors",
        description: "Recent activity asks for sponsors or partners.",
        kind: "required",
        category: "intent",
        evidence: "activity",
        weight: 5,
        terms: ["seeking sponsors"],
      },
    ],
    searchHints: {
      entities: ["Technology events"],
      activityPhrases: ["seeking sponsors"],
      roleTitles: ["Event organizer"],
      locations: ["United States"],
      industries: ["Events Services"],
      companyNames: [],
      languageCodes: ["en"],
      exclusionTerms: [],
    },
    searchFilters: {
      twitter: { language: "en", location: "United States" },
      linkedinPeople: {
        location: "United States",
        profileLanguage: "en",
      },
      linkedinPosts: { authorJobTitle: "Event organizer" },
    },
  };
}

describe("workspace targeting specification", () => {
  test.each([
    ["US", "business owners"],
    ["NY", "company founders"],
    ["東京", "東京都 founders"],
  ])("does not infer mandatory %s from a substring", (hint, description) => {
    const spec = exampleSpec();
    spec.searchFilters = undefined;
    spec.searchHints.locations = [hint];
    spec.criteria = [
      { ...spec.criteria[0], kind: "required", description, terms: [] },
    ];
    const result = normalizeWorkspaceTargetingSpec(spec);
    expect(result.searchFilters?.twitter?.location).toBeUndefined();
    expect(result.searchFilters?.linkedinPeople?.location).toBeUndefined();
  });

  test.each(["US", "New York", "東京", "A+B"])(
    "preserves an explicit complete %s hint",
    (hint) => {
      const spec = exampleSpec();
      spec.searchFilters = undefined;
      spec.searchHints.locations = [hint];
      spec.criteria = [
        {
          ...spec.criteria[0],
          kind: "required",
          description: `${hint}-based founders`,
          terms: [hint],
        },
      ];
      expect(
        normalizeWorkspaceTargetingSpec(spec).searchFilters?.linkedinPeople
          ?.location
      ).toBe(hint);
    }
  );
  test("normalizes only model-provided values without inventing use-case rules", () => {
    const spec = exampleSpec();
    spec.criteria = Array.from({ length: 15 }, (_, index) => ({
      ...spec.criteria[index % spec.criteria.length],
    }));
    spec.searchHints.locations = [" United States ", "united states"];

    const normalized = normalizeWorkspaceTargetingSpec(spec);

    expect(normalized.criteria).toHaveLength(12);
    expect(new Set(normalized.criteria.map((item) => item.id)).size).toBe(12);
    expect(normalized.searchHints.locations).toEqual(["United States"]);
    expect(normalized.searchHints.activityPhrases).toEqual([
      "seeking sponsors",
    ]);
    expect(normalized.searchHints.exclusionTerms).toEqual([]);
    expect(normalized.searchFilters?.linkedinPeople).toEqual({
      location: "United States",
      profileLanguage: "en",
    });
  });

  test("drops an undocumented Boolean expression from a single-value provider filter", () => {
    const spec = exampleSpec();
    spec.searchFilters = {
      ...spec.searchFilters!,
      linkedinPosts: {
        authorJobTitle: "CFO OR Finance Director OR Head of Finance",
      },
    };

    expect(
      normalizeWorkspaceTargetingSpec(spec).searchFilters?.linkedinPosts
    ).toEqual({ authorJobTitle: undefined, datePosted: undefined });

    spec.searchFilters.linkedinPosts.authorJobTitle = "CFO AND SaaS leader";
    expect(
      normalizeWorkspaceTargetingSpec(spec).searchFilters?.linkedinPosts
        .authorJobTitle
    ).toBeUndefined();
  });

  test("applies supported filters only for one required extracted value", () => {
    const spec = exampleSpec();
    spec.criteria.push({
      id: "required_location",
      label: "Located in the United States",
      description: "The person must be located in the United States.",
      kind: "required",
      category: "profile_fit",
      evidence: "profile",
      weight: 5,
      terms: ["United States"],
    });
    spec.searchFilters = {
      twitter: {},
      linkedinPeople: {},
      linkedinPosts: {},
    };

    const normalized = normalizeWorkspaceTargetingSpec(spec);

    expect(normalized.searchFilters).toEqual({
      twitter: { language: undefined, location: "United States" },
      linkedinPeople: {
        location: "United States",
        profileLanguage: undefined,
      },
      linkedinPosts: {
        authorJobTitle: undefined,
        datePosted: undefined,
      },
    });

    spec.criteria = spec.criteria.map((criterion) => ({
      ...criterion,
      kind: "preferred" as const,
    }));
    expect(
      normalizeWorkspaceTargetingSpec(spec).searchFilters?.linkedinPeople
        .location
    ).toBeUndefined();
  });

  test("does not guess a single-value provider filter from multiple hints", () => {
    const spec = exampleSpec();
    spec.searchHints.locations = ["United States", "Canada"];
    spec.searchHints.roleTitles = ["Event organizer", "Conference producer"];
    spec.searchFilters = {
      twitter: {},
      linkedinPeople: {},
      linkedinPosts: {},
    };

    const normalized = normalizeWorkspaceTargetingSpec(spec);

    expect(normalized.searchFilters?.twitter.location).toBeUndefined();
    expect(normalized.searchFilters?.linkedinPeople.location).toBeUndefined();
    expect(
      normalized.searchFilters?.linkedinPosts.authorJobTitle
    ).toBeUndefined();
  });

  test("broadens discovery only after earlier bootstrap cycles", () => {
    expect(getAllowedDiscoveryStages({ bootstrapCycleCount: 0 })).toEqual([
      "strict",
    ]);
    expect(getAllowedDiscoveryStages({ bootstrapCycleCount: 1 })).toEqual([
      "strict",
      "balanced",
    ]);
    expect(getAllowedDiscoveryStages({ bootstrapCycleCount: 2 })).toEqual([
      "strict",
      "balanced",
      "broad",
    ]);
    expect(getAllowedDiscoveryStages({ bootstrapCompletedAt: 1 })).toEqual([
      "strict",
      "balanced",
      "broad",
    ]);
  });

  test("keeps the strictest stage when a query serves multiple providers", () => {
    expect(getStricterDiscoveryStage("broad", "strict")).toBe("strict");
    expect(getStricterDiscoveryStage("balanced", "broad")).toBe("balanced");
  });

  test("uses people discovery only when profile data can satisfy all requirements", () => {
    expect(shouldUseLinkedInPeopleDiscovery(exampleSpec())).toBe(false);

    const profileOnlySpec = exampleSpec();
    profileOnlySpec.criteria = profileOnlySpec.criteria.map((criterion) => ({
      ...criterion,
      evidence: "profile" as const,
    }));
    expect(shouldUseLinkedInPeopleDiscovery(profileOnlySpec)).toBe(true);
    expect(shouldUseLinkedInPeopleDiscovery(undefined)).toBe(true);
  });

  test("builds a compatibility spec entirely from an existing workspace", () => {
    const legacy = buildLegacyWorkspaceTargetingSpec({
      description: "Find restaurant owners preparing a second location.",
      profiles: [
        {
          title: "Expanding restaurant owners",
          painPoints: ["Opening another location"],
          qualificationKeywords: ["second location"],
        },
      ],
    });

    expect(legacy.summary).toBe(
      "Find restaurant owners preparing a second location."
    );
    expect(legacy.searchHints.activityPhrases).toEqual(
      expect.arrayContaining(["Opening another location", "second location"])
    );
    expect(legacy.searchHints.locations).toEqual([]);
    expect(legacy.searchHints.exclusionTerms).toEqual([]);
    expect(legacy.searchFilters).toEqual({
      twitter: {},
      linkedinPeople: {},
      linkedinPosts: {},
    });
  });

  test("preserves required and exclusion filters across balanced and broad stages while relaxing preferred filters", () => {
    const recruitingSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "senior_devops",
          label: "Senior DevOps Engineer",
          description: "Experienced Senior DevOps Engineer.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Senior DevOps Engineer", "DevOps"],
        },
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "The candidate must be Russian-speaking.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Russian"],
        },
        {
          id: "berlin_preferred",
          label: "Ideally in Berlin",
          description: "Bonus if located in Berlin.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["Berlin"],
        },
        {
          id: "excluded_countries",
          label: "Located in Russia or Belarus",
          description: "The candidate is located in Russia or Belarus.",
          kind: "exclusion",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Russia", "Belarus"],
        },
      ],
      searchFilters: {
        twitter: { language: "ru", location: "Berlin" },
        linkedinPeople: {
          location: "Berlin",
          excludeLocations: ["Russia", "Belarus"],
          profileLanguage: "ru",
        },
        linkedinPosts: {
          authorJobTitle: "Senior DevOps Engineer",
          datePosted: "past-month",
        },
      },
    };

    expect(getRequiredDiscoverySearchFilterFlags(recruitingSpec)).toEqual({
      twitterLanguage: true,
      twitterLocation: false,
      linkedinPeopleLocation: false,
      linkedinPeopleProfileLanguage: true,
      linkedinPeopleExcludeLocations: true,
    });

    expect(
      resolveDiscoverySearchFiltersForStage(recruitingSpec, "strict")
    ).toEqual({
      twitter: { language: "ru", location: "Berlin" },
      linkedinPeople: {
        location: "Berlin",
        excludeLocations: ["Russia", "Belarus"],
        profileLanguage: "ru",
      },
      linkedinPosts: {
        authorJobTitle: "Senior DevOps Engineer",
        datePosted: "past-month",
      },
    });

    for (const stage of ["balanced", "broad"] as const) {
      expect(
        resolveDiscoverySearchFiltersForStage(recruitingSpec, stage)
      ).toEqual({
        twitter: { language: "ru", location: undefined },
        linkedinPeople: {
          location: undefined,
          excludeLocations: ["Russia", "Belarus"],
          profileLanguage: "ru",
        },
        linkedinPosts: {
          authorJobTitle: undefined,
          datePosted: undefined,
        },
      });
    }
  });

  test("matches required location aliases and language exonyms without pronoun false positives", () => {
    const usLocationSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "us_based",
          label: "U.S.-based founders",
          description: "Must be based in the US.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["US"],
        },
        {
          id: "mandarin_speaking",
          label: "Mandarin speaker",
          description: "Must speak Mandarin.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Mandarin"],
        },
      ],
      searchFilters: {
        twitter: { language: "zh", location: "United States" },
        linkedinPeople: { location: "United States", profileLanguage: "zh" },
        linkedinPosts: {},
      },
    };

    expect(
      resolveDiscoverySearchFiltersForStage(usLocationSpec, "balanced")
    ).toEqual({
      twitter: { language: "zh", location: "United States" },
      linkedinPeople: { location: "United States", profileLanguage: "zh" },
      linkedinPosts: { authorJobTitle: undefined, datePosted: undefined },
    });

    const pronounSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "partner_fit",
          label: "Works with us",
          description: "Founder who can work with us directly.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["founder"],
        },
      ],
      searchFilters: {
        twitter: { location: "United States" },
        linkedinPeople: { location: "United States" },
        linkedinPosts: {},
      },
    };

    expect(
      getRequiredDiscoverySearchFilterFlags(pronounSpec).linkedinPeopleLocation
    ).toBe(false);

    const compoundLocationSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "uk_required",
          label: "Based in the UK",
          description: "Must be in United Kingdom.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["United Kingdom"],
        },
        {
          id: "london_preferred",
          label: "Ideally in London",
          description: "Preferably based in London.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["London"],
        },
      ],
      searchFilters: {
        twitter: {},
        linkedinPeople: { location: "London, United Kingdom" },
        linkedinPosts: {},
      },
    };
    expect(
      getRequiredDiscoverySearchFilterFlags(compoundLocationSpec)
        .linkedinPeopleLocation
    ).toBe(false);

    // Role acronyms like "IT" must not turn a preferred Italian language filter into a required gate.
    const itAcronymSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "it_manager",
          label: "IT Manager",
          description: "Works in IT leadership.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["IT", "IT Manager"],
        },
        {
          id: "italian_preferred",
          label: "Speaks Italian",
          description: "Preferably speaks Italian.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "either",
          weight: 2,
          terms: ["Italian", "it"],
        },
      ],
      searchFilters: {
        twitter: { language: "it" },
        linkedinPeople: { profileLanguage: "it" },
        linkedinPosts: {},
      },
    };
    expect(getRequiredDiscoverySearchFilterFlags(itAcronymSpec)).toEqual({
      twitterLanguage: false,
      twitterLocation: false,
      linkedinPeopleLocation: false,
      linkedinPeopleProfileLanguage: false,
      linkedinPeopleExcludeLocations: false,
    });
    expect(shouldUseLinkedInPostsDiscovery(itAcronymSpec)).toBe(true);

    // Mixed sourceQuote text on a required role criterion must not promote a preferred language or location.
    const mixedSourceQuoteSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "devops_role",
          label: "DevOps Engineer",
          description: "Experienced DevOps Engineer.",
          sourceQuote:
            "Must be a DevOps engineer; Russian and London are preferred.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["DevOps Engineer"],
        },
      ],
      searchFilters: {
        twitter: { language: "ru", location: "London" },
        linkedinPeople: { location: "London", profileLanguage: "ru" },
        linkedinPosts: {},
      },
    };
    expect(getRequiredDiscoverySearchFilterFlags(mixedSourceQuoteSpec)).toEqual(
      {
        twitterLanguage: false,
        twitterLocation: false,
        linkedinPeopleLocation: false,
        linkedinPeopleProfileLanguage: false,
        linkedinPeopleExcludeLocations: false,
      }
    );

    // Company HQ location is not a candidate-residency requirement.
    const companyHqSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "us_company_hq",
          label: "Works for a US-headquartered company",
          description:
            "Works for a company headquartered in the United States.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["United States"],
        },
        {
          id: "us_candidate_preferred",
          label: "Ideally in the United States",
          description: "Preferably located in the United States.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "profile",
          weight: 3,
          terms: ["United States"],
        },
      ],
      searchFilters: {
        twitter: { location: "United States" },
        linkedinPeople: { location: "United States" },
        linkedinPosts: {},
      },
    };
    expect(
      getRequiredDiscoverySearchFilterFlags(companyHqSpec)
        .linkedinPeopleLocation
    ).toBe(false);
    expect(
      getRequiredDiscoverySearchFilterFlags(companyHqSpec).twitterLocation
    ).toBe(false);

    // Market/nationality references must not turn a preferred language into a required gate.
    const chineseMarketSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "china_market_experience",
          label: "Chinese market experience",
          description: "Has experience scaling products in the Chinese market.",
          kind: "required",
          category: "profile_fit",
          evidence: "profile",
          weight: 5,
          terms: ["Chinese market"],
        },
        {
          id: "mandarin_preferred",
          label: "Mandarin preferred",
          description: "Bonus if they speak Mandarin.",
          kind: "preferred",
          category: "profile_fit",
          evidence: "either",
          weight: 3,
          terms: ["Mandarin"],
        },
      ],
      searchFilters: {
        twitter: { language: "zh" },
        linkedinPeople: { profileLanguage: "zh" },
        linkedinPosts: {},
      },
    };
    expect(getRequiredDiscoverySearchFilterFlags(chineseMarketSpec)).toEqual({
      twitterLanguage: false,
      twitterLocation: false,
      linkedinPeopleLocation: false,
      linkedinPeopleProfileLanguage: false,
      linkedinPeopleExcludeLocations: false,
    });
    expect(shouldUseLinkedInPostsDiscovery(chineseMarketSpec)).toBe(true);

    // Explicit usage phrasing like "Posts in French." still marks French as required.
    const frenchPostsSpec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "french_posts",
          label: "Posts in French",
          description: "Regularly posts in French.",
          kind: "required",
          category: "intent",
          evidence: "activity",
          weight: 5,
          terms: ["French"],
        },
      ],
      searchFilters: {
        twitter: { language: "fr" },
        linkedinPeople: { profileLanguage: "fr" },
        linkedinPosts: {},
      },
    };
    expect(
      getRequiredDiscoverySearchFilterFlags(frenchPostsSpec).twitterLanguage
    ).toBe(true);
  });

  test("backfills a single required languageCode hint when searchFilters omit language", () => {
    const spec: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "Must speak Russian.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Russian"],
        },
      ],
      searchHints: {
        ...exampleSpec().searchHints,
        locations: [],
        roleTitles: [],
        languageCodes: ["ru"],
      },
      searchFilters: {
        twitter: {},
        linkedinPeople: {},
        linkedinPosts: {},
      },
    };

    const normalized = normalizeWorkspaceTargetingSpec(spec);
    expect(normalized.searchFilters?.twitter.language).toBe("ru");
    expect(normalized.searchFilters?.linkedinPeople.profileLanguage).toBe("ru");
  });

  test("skips LinkedIn post discovery only when a non-English profileLanguage is required and people discovery is available", () => {
    const requiredRussianProfile: WorkspaceTargetingSpec = {
      ...exampleSpec(),
      criteria: [
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "Must be Russian-speaking.",
          kind: "required",
          category: "profile_fit",
          evidence: "either",
          weight: 5,
          terms: ["Russian"],
        },
      ],
      searchFilters: {
        twitter: { language: "ru" },
        linkedinPeople: { profileLanguage: "ru" },
        linkedinPosts: {},
      },
    };
    expect(shouldUseLinkedInPostsDiscovery(requiredRussianProfile)).toBe(false);

    // Preferred language keeps posts enabled.
    const preferredRussianProfile: WorkspaceTargetingSpec = {
      ...requiredRussianProfile,
      criteria: requiredRussianProfile.criteria.map((c) => ({
        ...c,
        kind: "preferred" as const,
      })),
    };
    expect(shouldUseLinkedInPostsDiscovery(preferredRussianProfile)).toBe(true);

    // Required English keeps posts enabled.
    const requiredEnglishProfile: WorkspaceTargetingSpec = {
      ...requiredRussianProfile,
      criteria: [
        {
          ...requiredRussianProfile.criteria[0],
          id: "english_speaking",
          label: "Speaks English",
          description: "Must speak English.",
          terms: ["English"],
        },
      ],
      searchFilters: {
        twitter: { language: "en" },
        linkedinPeople: { profileLanguage: "en" },
        linkedinPosts: {},
      },
    };
    expect(shouldUseLinkedInPostsDiscovery(requiredEnglishProfile)).toBe(true);

    // Required activity-only criterion disables people discovery, so posts stay enabled.
    const requiredRussianWithActivity: WorkspaceTargetingSpec = {
      ...requiredRussianProfile,
      criteria: [
        ...requiredRussianProfile.criteria,
        {
          id: "recent_post_intent",
          label: "Posted about migrating",
          description: "Recently posted about migrating.",
          kind: "required",
          category: "intent",
          evidence: "activity",
          weight: 5,
          terms: ["migrating"],
        },
      ],
    };
    expect(shouldUseLinkedInPostsDiscovery(requiredRussianWithActivity)).toBe(
      true
    );
  });
});
