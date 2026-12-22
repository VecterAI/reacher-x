import { describe, expect, test } from "vitest";
import {
  ensureStrictPeopleQueryCoverage,
  hasDiscoveryEntityCoverage,
  hasLinkedInAuthorIdentity,
  resolvePeopleQueryStage,
} from "./discoveryQueryPlanningCore";
import { buildLegacyWorkspaceTargetingSpec } from "./targetingSpecCore";
const spec = buildLegacyWorkspaceTargetingSpec({
  description: "Find software trainers",
  profiles: [],
});
const base = {
  ...spec,
  searchHints: { ...spec.searchHints, roleTitles: ["Software Trainer"] },
  criteria: [
    {
      id: "use",
      label: "Recording use",
      description: "Creates tutorials",
      kind: "required" as const,
      category: "intent" as const,
      evidence: "either" as const,
      weight: 5,
      terms: [],
    },
  ],
};
describe("query planning coverage and stage guards", () => {
  test("a generic role cannot be strict proof of a required practical workflow", () => {
    expect(resolvePeopleQueryStage(" software trainer ", "strict", base)).toBe(
      "broad"
    );
    expect(resolvePeopleQueryStage("software trainer", "balanced", base)).toBe(
      "broad"
    );
  });
  test("preserves strict role-based recruiting when role fit is the actual requirement", () => {
    expect(
      resolvePeopleQueryStage("software trainer", "strict", {
        ...base,
        criteria: base.criteria.map((c) => ({
          ...c,
          category: "profile_fit",
          evidence: "profile",
        })),
      })
    ).toBe("strict");
    expect(
      resolvePeopleQueryStage("recorded software tutorials", "strict", base)
    ).toBe("strict");
  });
  test("keeps role queries strict when required profile_fit or LinkedIn people filters exist", () => {
    const recruitingSpec = {
      ...base,
      searchHints: {
        ...base.searchHints,
        roleTitles: ["Senior Growth Product Manager"],
      },
      criteria: [
        ...base.criteria,
        {
          id: "russian_speaking",
          label: "Speaks Russian",
          description: "The candidate speaks Russian.",
          kind: "required" as const,
          category: "profile_fit" as const,
          evidence: "either" as const,
          weight: 5,
          terms: ["Russian"],
        },
      ],
    };
    expect(
      resolvePeopleQueryStage(
        "Senior Growth Product Manager",
        "strict",
        recruitingSpec
      )
    ).toBe("strict");

    const filteredSpec = {
      ...base,
      searchHints: {
        ...base.searchHints,
        roleTitles: ["Senior Growth Product Manager"],
      },
      searchFilters: {
        twitter: {},
        linkedinPosts: {},
        linkedinPeople: {
          profileLanguage: "ru",
          excludeLocations: ["Russia", "Belarus"],
        },
      },
    };
    expect(
      resolvePeopleQueryStage(
        "Senior Growth Product Manager",
        "strict",
        filteredSpec
      )
    ).toBe("strict");
  });

  test("ensureStrictPeopleQueryCoverage promotes up to 2 matching role queries for strict-targeted specs", () => {
    const recruitingSpec = {
      ...base,
      searchHints: {
        ...base.searchHints,
        roleTitles: ["Senior Growth Product Manager", "Growth Product Manager"],
      },
      searchFilters: {
        twitter: {},
        linkedinPosts: {},
        linkedinPeople: { profileLanguage: "ru" },
      },
    };
    const promoted = ensureStrictPeopleQueryCoverage(
      [
        { query: "product growth lead", stage: "broad" as const },
        { query: "growth product manager", stage: "balanced" as const },
        { query: "senior growth product manager", stage: "broad" as const },
        { query: "growth experimentation", stage: "balanced" as const },
      ],
      recruitingSpec
    );
    expect(promoted.map((item) => item.stage)).toEqual([
      "broad",
      "strict",
      "strict",
      "balanced",
    ]);

    const nonStrict = ensureStrictPeopleQueryCoverage(
      [{ query: "software trainer", stage: "broad" as const }],
      base
    );
    expect(nonStrict[0].stage).toBe("broad");
  });

  test("hasLinkedInAuthorIdentity rejects empty author shells and accepts real identifiers", () => {
    expect(hasLinkedInAuthorIdentity(undefined)).toBe(false);
    expect(hasLinkedInAuthorIdentity({})).toBe(false);
    expect(hasLinkedInAuthorIdentity({ name: "   " })).toBe(false);
    expect(hasLinkedInAuthorIdentity({ name: "Elena" })).toBe(true);
    expect(hasLinkedInAuthorIdentity({ id: "ACoAA123" })).toBe(true);
    expect(
      hasLinkedInAuthorIdentity({ urn: "urn:li:fsd_profile:ACoAA123" })
    ).toBe(true);
    expect(
      hasLinkedInAuthorIdentity({ url: "https://www.linkedin.com/in/elena" })
    ).toBe(true);
  });

  test("recognizes named entities across quotes/case, without substring false matches", () => {
    expect(
      hasDiscoveryEntityCoverage(['"Screen Studio"'], ["screen studio"])
    ).toBe(true);
    expect(hasDiscoveryEntityCoverage(["training videos"], ["AI"])).toBe(false);
    expect(
      hasDiscoveryEntityCoverage(["using Screen Studio"], ["Screen Studio"])
    ).toBe(false);
    expect(hasDiscoveryEntityCoverage(["C++"], ["C++"])).toBe(true);
    expect(
      hasDiscoveryEntityCoverage(["software tutorials"], ["Screen Studio"])
    ).toBe(false);
    expect(hasDiscoveryEntityCoverage(["software tutorials"], [])).toBe(true);
  });
});
