export const X_CORE_SCOPES = [
  "tweet.read",
  "users.read",
  "tweet.write",
  "media.write",
  "like.read",
  "like.write",
  "bookmark.read",
  "bookmark.write",
  "follows.read",
  "follows.write",
  "dm.read",
  "dm.write",
  "offline.access",
] as const;

export type XScope = (typeof X_CORE_SCOPES)[number];

const X_GRANTED_SCOPE_ALIASES: Readonly<Record<string, XScope>> = {
  media: "media.write",
};

/** Maps provider scope aliases (such as X returning "media" for "media.write") to canonical scope names. */
export function normalizeXScope(scope: string): string {
  const trimmed = scope.trim();
  if (!trimmed) {
    return "";
  }
  return X_GRANTED_SCOPE_ALIASES[trimmed] ?? trimmed;
}

/** Normalizes and deduplicates granted X OAuth scopes while preserving order. */
export function normalizeXScopes(scopes: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const scope of scopes) {
    const canonical = normalizeXScope(scope);
    if (!canonical || seen.has(canonical)) {
      continue;
    }
    seen.add(canonical);
    normalized.push(canonical);
  }
  return normalized;
}

/** Checks whether a granted scope list satisfies a required X scope after alias normalization. */
export function hasRequiredXScope(
  grantedScopes: readonly string[],
  requiredScope: string
): boolean {
  const canonicalRequired = normalizeXScope(requiredScope);
  if (!canonicalRequired) {
    return false;
  }
  return normalizeXScopes(grantedScopes).includes(canonicalRequired);
}
