import { getXPostWeightedLength } from "@/shared/lib/twitter/xPostTextLimit";

export type InlineAutocompleteSurface = "composer" | "prompt_input";
export type InlineAutocompletePlatform = "twitter" | "linkedin" | "generic";
export type InlineAutocompleteCharacterCountMode = "raw" | "x_post";

export type InlineAutocompleteMessage = {
  role: "user" | "assistant" | "prospect";
  author?: string;
  text: string;
};

export type InlineAutocompleteContext = {
  enabled?: boolean;
  surface?: InlineAutocompleteSurface;
  surfaceLabel?: string;
  platform?: InlineAutocompletePlatform;
  workspaceId?: string;
  prospectId?: string;
  threadId?: string;
  maxLength?: number;
  characterCountMode?: InlineAutocompleteCharacterCountMode;
  replyToText?: string;
  parentPostText?: string;
  replyToAuthorHandle?: string;
  recentMessages?: InlineAutocompleteMessage[];
  useCaseKey?: string;
  toneHint?: string;
};

export type InlineAutocompleteRequest = InlineAutocompleteContext & {
  beforeCursor: string;
  afterCursor?: string;
};

export type InlineAutocompleteResponse = {
  suggestion: string;
  latencyMs: number;
  model: string;
  workspaceId?: string;
  styleProfileCategory?: string;
  styleProfileApplied: boolean;
};

export const INLINE_AUTOCOMPLETE_MIN_PREFIX_CHARS = 8;
export const INLINE_AUTOCOMPLETE_MAX_PREFIX_CHARS = 600;
export const INLINE_AUTOCOMPLETE_MAX_SUFFIX_CHARS = 96;
export const INLINE_AUTOCOMPLETE_MAX_SUGGESTION_CHARS = 110;
export const INLINE_AUTOCOMPLETE_MAX_SUGGESTION_WORDS = 16;
export const INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGES = 6;
export const INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGE_CHARS = 280;
// Non-reasoning autocomplete models only need enough budget for a single clause.
export const INLINE_AUTOCOMPLETE_MAX_OUTPUT_TOKENS = 40;
export const INLINE_AUTOCOMPLETE_DEBOUNCE_MS = 180;
export const INLINE_AUTOCOMPLETE_NO_SUGGESTION = "__NO_COMPLETION__";

/**
 * Normalizes and caps recent conversation turns for inline autocomplete so
 * callers pass a compact, cache-stable history window.
 */
export function buildRecentAutocompleteMessages(
  messages: ReadonlyArray<{
    role: InlineAutocompleteMessage["role"];
    author?: string | null;
    text?: string | null;
  }>,
  options?: {
    maxMessages?: number;
    maxCharsPerMessage?: number;
  }
): InlineAutocompleteMessage[] {
  const maxMessages =
    options?.maxMessages ?? INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGES;
  const maxChars =
    options?.maxCharsPerMessage ?? INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGE_CHARS;

  const cleaned: InlineAutocompleteMessage[] = [];
  for (const message of messages) {
    const normalizedText = (message.text ?? "").replace(/\s+/g, " ").trim();
    if (!normalizedText) {
      continue;
    }

    const text =
      normalizedText.length <= maxChars
        ? normalizedText
        : `${normalizedText.slice(0, maxChars - 1).trimEnd()}…`;
    const author = message.author?.replace(/\s+/g, " ").trim() || undefined;

    cleaned.push(
      author
        ? { role: message.role, author, text }
        : { role: message.role, text }
    );
  }

  return cleaned.slice(-maxMessages);
}

const URL_LIKE_REGEX = /https?:\/\/\S*$/i;
const EMAIL_LIKE_REGEX = /\S+@\S*$/i;
const TRAILING_TRIGGER_REGEX = /[@#/]$/;
const SUGGESTION_NO_LEADING_SPACE_REGEX = /^[,.;:!?%)\]}'"’]/;
const BEFORE_CURSOR_ATTACH_REGEX = /[\s([{/'"“‘@#._/-]$/;

export function shouldRequestInlineAutocomplete(
  request: InlineAutocompleteRequest | null | undefined
): request is InlineAutocompleteRequest {
  if (!request || request.enabled === false) {
    return false;
  }

  const beforeCursor = normalizeInlineAutocompleteWhitespace(
    request.beforeCursor
  );
  const afterCursor = normalizeInlineAutocompleteWhitespace(
    request.afterCursor ?? ""
  );

  if (beforeCursor.trim().length < INLINE_AUTOCOMPLETE_MIN_PREFIX_CHARS) {
    return false;
  }

  if (
    /\w$/.test(beforeCursor) &&
    afterCursor.length > 0 &&
    /^\w/.test(afterCursor)
  ) {
    return false;
  }

  if (
    URL_LIKE_REGEX.test(beforeCursor) ||
    EMAIL_LIKE_REGEX.test(beforeCursor) ||
    TRAILING_TRIGGER_REGEX.test(beforeCursor)
  ) {
    return false;
  }

  return true;
}

export function buildInlineAutocompleteRequestSignature(
  request: InlineAutocompleteRequest | null | undefined
): string {
  if (!request) {
    return "";
  }

  return JSON.stringify({
    ...request,
    beforeCursor: normalizeInlineAutocompleteWhitespace(request.beforeCursor),
    afterCursor: normalizeInlineAutocompleteWhitespace(
      request.afterCursor ?? ""
    ),
  });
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

export function normalizeInlineAutocompleteWhitespace(value: string): string {
  return value.replace(/\r\n?/g, "\n");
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

const MIN_PARENT_POST_CONTEXT_CHARS = 24;
const COMMENT_TARGET_MAX_RESERVED_CHARS = 600;

function truncateInlineContextText(
  value: string | null | undefined,
  maxChars: number
): string | null {
  if (!value || maxChars <= 0) {
    return null;
  }

  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }

  if (normalized.length <= maxChars) {
    return normalized;
  }

  if (maxChars === 1) {
    return "…";
  }

  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Formats reply context with separate budgets for parent post and target
 * comment so a long LinkedIn post never pushes the comment past the cap.
 */
export function buildInlineAutocompleteReplyContext(args: {
  replyToText?: string;
  parentPostText?: string;
  surfaceLabel?: string;
  maxChars?: number;
}): string | null {
  const maxChars = args.maxChars ?? 900;
  const normalizedReply =
    args.replyToText?.replace(/\s+/g, " ").trim() || undefined;
  const normalizedPost =
    args.parentPostText?.replace(/\s+/g, " ").trim() || undefined;

  if (!normalizedReply && !normalizedPost) {
    return null;
  }

  if (normalizedReply && normalizedPost) {
    const parentLabel = "Parent post:\n";
    const separator = "\n\n";
    const commentLabel = "Comment being replied to:\n";
    const labelOverhead =
      parentLabel.length + separator.length + commentLabel.length;

    const maxCommentOnly = maxChars - commentLabel.length;
    if (maxCommentOnly <= 0) {
      return null;
    }
    const spaceLeftAfterPost =
      maxChars - labelOverhead - Math.min(normalizedPost.length, maxChars);
    const commentBudget = Math.min(
      maxCommentOnly,
      Math.max(COMMENT_TARGET_MAX_RESERVED_CHARS, spaceLeftAfterPost)
    );
    const formattedReply = truncateInlineContextText(
      normalizedReply,
      commentBudget
    );
    if (!formattedReply) {
      return null;
    }

    const remainingForPost = maxChars - labelOverhead - formattedReply.length;
    if (remainingForPost >= MIN_PARENT_POST_CONTEXT_CHARS) {
      const formattedPost = truncateInlineContextText(
        normalizedPost,
        remainingForPost
      );
      if (formattedPost) {
        return `${parentLabel}${formattedPost}${separator}${commentLabel}${formattedReply}`;
      }
    }

    return `${commentLabel}${formattedReply}`;
  }

  if (normalizedReply) {
    const label = args.surfaceLabel?.includes("dm")
      ? "Message being replied to:\n"
      : "Post being replied to:\n";
    const contentBudget = maxChars - label.length;
    const formattedReply = truncateInlineContextText(
      normalizedReply,
      contentBudget
    );
    return formattedReply ? `${label}${formattedReply}` : null;
  }

  const label = "Post being replied to:\n";
  const contentBudget = maxChars - label.length;
  const formattedPost = truncateInlineContextText(
    normalizedPost,
    contentBudget
  );
  return formattedPost ? `${label}${formattedPost}` : null;
}

export function clampInlineAutocompleteSuggestion(args: {
  suggestion: string;
  beforeCursor: string;
  afterCursor?: string;
  maxLength?: number;
  characterCountMode?: InlineAutocompleteCharacterCountMode;
}) {
  const suggestion = trimSuggestionToWordLimit(
    trimSuggestionToNaturalBoundary(
      args.suggestion,
      INLINE_AUTOCOMPLETE_MAX_SUGGESTION_CHARS
    ),
    INLINE_AUTOCOMPLETE_MAX_SUGGESTION_WORDS
  );
  const maxLength = args.maxLength;

  if (!maxLength || maxLength <= 0 || !suggestion) {
    return suggestion;
  }

  const beforeCursor = args.beforeCursor;
  const afterCursor = args.afterCursor ?? "";
  const currentText = `${beforeCursor}${afterCursor}`;

  if (args.characterCountMode === "x_post") {
    if (getXPostWeightedLength(currentText) >= maxLength) {
      return "";
    }

    if (
      getXPostWeightedLength(`${beforeCursor}${suggestion}${afterCursor}`) <=
      maxLength
    ) {
      return suggestion;
    }

    let accepted = "";
    for (const char of suggestion) {
      const candidate = `${beforeCursor}${accepted}${char}${afterCursor}`;
      if (getXPostWeightedLength(candidate) > maxLength) {
        break;
      }
      accepted += char;
    }
    return accepted;
  }

  const remaining = maxLength - currentText.length;
  if (remaining <= 0) {
    return "";
  }

  return trimSuggestionToWordLimit(
    trimSuggestionToNaturalBoundary(suggestion, remaining),
    INLINE_AUTOCOMPLETE_MAX_SUGGESTION_WORDS
  );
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
    if (beforeCursor.slice(-overlap) === suggestion.slice(0, overlap)) {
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

function trimSuggestionToNaturalBoundary(suggestion: string, limit: number) {
  if (!suggestion || limit <= 0) {
    return "";
  }

  if (suggestion.length <= limit) {
    return suggestion.trimEnd();
  }

  const slice = suggestion.slice(0, limit);
  const lastBoundary = Math.max(
    slice.lastIndexOf(" "),
    slice.lastIndexOf("."),
    slice.lastIndexOf(","),
    slice.lastIndexOf("!"),
    slice.lastIndexOf("?"),
    slice.lastIndexOf(";"),
    slice.lastIndexOf(":")
  );

  if (lastBoundary >= Math.max(12, limit - 24)) {
    return slice.slice(0, lastBoundary).trimEnd();
  }

  return slice.trimEnd();
}

function trimSuggestionToWordLimit(suggestion: string, maxWords: number) {
  if (!suggestion || maxWords <= 0) {
    return "";
  }

  const leadingSpace = suggestion.startsWith(" ") ? " " : "";
  const trimmed = suggestion.trim();
  if (!trimmed) {
    return "";
  }

  const words = trimmed.split(/\s+/);
  if (words.length <= maxWords) {
    return `${leadingSpace}${trimmed}`;
  }

  return `${leadingSpace}${words.slice(0, maxWords).join(" ").trimEnd()}`;
}
