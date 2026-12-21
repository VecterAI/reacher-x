/**
 * Returns the longest non-empty text, trimmed. The first one wins a tie.
 * Used where a provider sends the same bio in several fields and some of them
 * hold only a short version.
 */
export function longestText(...values: unknown[]): string | undefined {
  let longest = "";
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (text.length > longest.length) longest = text;
  }
  return longest || undefined;
}
