import twitterText from "twitter-text";

export type InlineAutocompletePlatform = "twitter" | "linkedin" | "generic";
export type InlineAutocompleteCharacterCountMode = "raw" | "x_post";

export const INLINE_AUTOCOMPLETE_MAX_PREFIX_CHARS = 600;
export const INLINE_AUTOCOMPLETE_MAX_SUFFIX_CHARS = 96;
export const INLINE_AUTOCOMPLETE_MAX_SUGGESTION_CHARS = 110;
export const INLINE_AUTOCOMPLETE_MAX_SUGGESTION_WORDS = 16;
export const INLINE_AUTOCOMPLETE_NO_SUGGESTION = "__NO_COMPLETION__";

const SUGGESTION_NO_LEADING_SPACE_REGEX = /^[,.;:!?%)\]}'"’]/;
const BEFORE_CURSOR_ATTACH_REGEX = /[\s([{/'"“‘@#._/-]$/;

export function getXPostWeightedLength(text: string): number {
  return twitterText.getTweetLength(text);
}

export function normalizeInlineAutocompleteWhitespace(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

export function getInlineAutocompletePromptWindow(args: {
  beforeCursor: string;
  afterCursor?: string;
}) {
  const beforeCursor = normalizeInlineAutocompleteWhitespace(args.beforeCursor);
  const afterCursor = normalizeInlineAutocompleteWhitespace(
    args.afterCursor ?? ""
  );

  return {
    beforeCursor: beforeCursor.slice(-INLINE_AUTOCOMPLETE_MAX_PREFIX_CHARS),
    afterCursor: afterCursor.slice(0, INLINE_AUTOCOMPLETE_MAX_SUFFIX_CHARS),
  };
}

export function getInlineAutocompleteInsertionText(args: {
  beforeCursor: string;
  suggestion: string;
}) {
  const suggestion = args.suggestion.trimEnd();

  if (!suggestion) {
    return "";
  }

  if (!args.beforeCursor) {
    return suggestion.replace(/^ +/, "");
  }

  if (/[\s\n]$/.test(args.beforeCursor)) {
    return suggestion.replace(/^ +/, "");
  }

  if (suggestion.startsWith(" ")) {
    return suggestion;
  }

  if (
    BEFORE_CURSOR_ATTACH_REGEX.test(args.beforeCursor) ||
    SUGGESTION_NO_LEADING_SPACE_REGEX.test(suggestion)
  ) {
    return suggestion;
  }

  return ` ${suggestion}`;
}

function trimSuggestionOverlapWithBeforeCursor(
  beforeCursor: string,
  suggestion: string
) {
  const maxOverlap = Math.min(beforeCursor.length, suggestion.length, 80);

  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    const startIndex = beforeCursor.length - overlap;
    const startsAtBoundary =
      startIndex === 0 || !/\w/.test(beforeCursor[startIndex - 1] ?? "");
    if (
      startsAtBoundary &&
      beforeCursor.slice(-overlap) === suggestion.slice(0, overlap)
    ) {
      return suggestion.slice(overlap);
    }
  }

  return suggestion;
}

function trimSuggestionOverlapWithAfterCursor(
  suggestion: string,
  afterCursor: string
) {
  const maxOverlap = Math.min(afterCursor.length, suggestion.length, 80);

  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    if (suggestion.slice(-overlap) === afterCursor.slice(0, overlap)) {
      return suggestion.slice(0, suggestion.length - overlap);
    }
  }

  return suggestion;
}

export function normalizeInlineAutocompleteSuggestion(args: {
  suggestion: string;
  beforeCursor: string;
  afterCursor?: string;
}) {
  let nextSuggestion = normalizeInlineAutocompleteWhitespace(args.suggestion)
    .replace(/^["'`]+/, "")
    .replace(/["'`]+$/, "")
    .replace(/^\s*```(?:\w+)?/i, "")
    .replace(/```\s*$/i, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\t+/g, " ")
    .replace(/ {2,}/g, " ")
    .trimEnd();

  if (!nextSuggestion) {
    return "";
  }

  if (
    nextSuggestion === INLINE_AUTOCOMPLETE_NO_SUGGESTION ||
    nextSuggestion.includes(INLINE_AUTOCOMPLETE_NO_SUGGESTION)
  ) {
    return "";
  }

  nextSuggestion = trimSuggestionOverlapWithBeforeCursor(
    args.beforeCursor,
    nextSuggestion
  );
  nextSuggestion = trimSuggestionOverlapWithAfterCursor(
    nextSuggestion,
    args.afterCursor ?? ""
  );

  if (nextSuggestion.startsWith(" ") && /[\s\n]$/.test(args.beforeCursor)) {
    nextSuggestion = nextSuggestion.replace(/^ +/, "");
  }

  return getInlineAutocompleteInsertionText({
    beforeCursor: args.beforeCursor,
    suggestion: nextSuggestion.trimEnd(),
  });
}
