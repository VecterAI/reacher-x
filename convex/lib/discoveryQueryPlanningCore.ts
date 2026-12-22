import { normalizeMemoryText } from "./memoryHelpers";
import type {
  DiscoveryStage,
  WorkspaceTargetingSpec,
} from "./targetingSpecCore";

function hasStrictPeopleTargeting(spec?: WorkspaceTargetingSpec): boolean {
  if (!spec) return false;
  if (
    spec.criteria.some(
      (c) => c.kind === "required" && c.category === "profile_fit"
    )
  ) {
    return true;
  }
  const peopleFilters = spec.searchFilters?.linkedinPeople;
  if (!peopleFilters) return false;
  return Boolean(
    peopleFilters.location?.trim() ||
    peopleFilters.profileLanguage?.trim() ||
    (peopleFilters.excludeLocations ?? []).some((loc) => loc.trim().length > 0)
  );
}

/** A title alone cannot establish a required workflow/intent criterion unless people-search targeting itself is strict. */
export function resolvePeopleQueryStage(
  query: string,
  stage: DiscoveryStage,
  spec?: WorkspaceTargetingSpec
): DiscoveryStage {
  const hasRequiredWorkflow = spec?.criteria.some(
    (c) =>
      c.kind === "required" &&
      c.category !== "profile_fit" &&
      c.evidence !== "profile"
  );
  const isRoleOnly = spec?.searchHints.roleTitles.some(
    (role) => normalizeMemoryText(role) === normalizeMemoryText(query)
  );
  return hasRequiredWorkflow && isRoleOnly && !hasStrictPeopleTargeting(spec)
    ? "broad"
    : stage;
}

/** Promote up to 2 role-matching (or leading) people queries to strict when a strict-targeted spec has none. */
export function ensureStrictPeopleQueryCoverage<
  T extends { query: string; stage?: DiscoveryStage },
>(queries: readonly T[], spec?: WorkspaceTargetingSpec): T[] {
  if (
    queries.length === 0 ||
    !hasStrictPeopleTargeting(spec) ||
    queries.some((item) => item.stage === "strict")
  ) {
    return [...queries];
  }
  const roleTitles = new Set(
    (spec?.searchHints.roleTitles ?? [])
      .map(normalizeMemoryText)
      .filter(Boolean)
  );
  const preferredIndices: number[] = [];
  const fallbackIndices: number[] = [];
  queries.forEach((item, index) => {
    if (roleTitles.has(normalizeMemoryText(item.query))) {
      preferredIndices.push(index);
    } else {
      fallbackIndices.push(index);
    }
  });
  const promoted = new Set(
    [...preferredIndices, ...fallbackIndices].slice(0, 2)
  );
  return queries.map((item, index) =>
    promoted.has(index) ? { ...item, stage: "strict" as const } : item
  );
}

/** Reject authorless LinkedIn post shells (`author: {}`) before they consume qualification budget. */
export function hasLinkedInAuthorIdentity(
  author: Record<string, unknown> | undefined
): boolean {
  if (!author) return false;
  return ["id", "urn", "url", "name"].some((key) => {
    const value = author[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/** Keep a standalone named-entity query: extra verbs can suppress useful results. */
export function hasDiscoveryEntityCoverage(
  queries: readonly string[],
  entities: readonly string[]
): boolean {
  const meaningfulEntities = entities.map(normalizeMemoryText).filter(Boolean);
  return (
    meaningfulEntities.length === 0 ||
    queries.some((query) => {
      const normalized = normalizeMemoryText(query)
        .replace(/^["“”']+|["“”']+$/g, "")
        .trim();
      return meaningfulEntities.includes(normalized);
    })
  );
}
