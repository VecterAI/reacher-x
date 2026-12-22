import { describe, expect, test } from "vitest";
import {
  buildInlineAutocompleteReplyContext,
  buildRecentAutocompleteMessages,
  clampInlineAutocompleteSuggestion,
  INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGES,
  normalizeInlineAutocompleteSuggestion,
} from "@/shared/lib/autocomplete/inlineAutocomplete";
import { getXPostWeightedLength } from "@/shared/lib/twitter/xPostTextLimit";

describe("buildRecentAutocompleteMessages", () => {
  test("drops empty entries, normalizes whitespace, truncates long turns, and caps to most recent messages", () => {
    const messages = Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("prospect" as const),
      author: index % 2 === 0 ? null : "  Maya   Chen ",
      text:
        index === 7
          ? `  ${"word ".repeat(80)}`
          : `  Message   ${index + 1}\nwith newline `,
    }));

    const result = buildRecentAutocompleteMessages([
      ...messages,
      { role: "assistant", text: "   \n\t  " },
    ]);

    expect(result).toHaveLength(INLINE_AUTOCOMPLETE_MAX_RECENT_MESSAGES);
    expect(result[0]).toEqual({
      role: "user",
      text: "Message 3 with newline",
    });
    expect(result[1]).toEqual({
      role: "prospect",
      author: "Maya Chen",
      text: "Message 4 with newline",
    });
    expect(result.at(-1)?.text.length).toBeLessThanOrEqual(280);
    expect(result.at(-1)?.text.endsWith("…")).toBe(true);
  });
});

describe("clampInlineAutocompleteSuggestion", () => {
  test("allows natural clause-length continuations and preserves leading space", () => {
    const normalized = normalizeInlineAutocompleteSuggestion({
      beforeCursor: "100% this. Most solo founders just want",
      suggestion: "a simple way to track conversations without the bloat",
    });

    const clamped = clampInlineAutocompleteSuggestion({
      suggestion: normalized,
      beforeCursor: "100% this. Most solo founders just want",
    });

    expect(clamped).toBe(
      " a simple way to track conversations without the bloat"
    );
  });

  test("respects x_post weighted budget strictly", () => {
    const beforeCursor =
      "Nothing makes me close a tab faster than seeing 'Book a Demo' for a simple tool. If I have to sit through a 30-minute discovery call just to find out it costs $49/mo, I'm already looking for an open-source alternative or ";

    const clamped = clampInlineAutocompleteSuggestion({
      suggestion:
        "building a quick internal script over the weekend instead of waiting for a sales rep",
      beforeCursor,
      maxLength: 280,
      characterCountMode: "x_post",
    });

    expect(clamped.length).toBeGreaterThan(0);
    expect(`${beforeCursor}${clamped}`.length).toBeLessThanOrEqual(280);
  });

  test("distinguishes X weighted length from raw length for CJK characters", () => {
    const beforeCursor = "a".repeat(277);
    const clamped = clampInlineAutocompleteSuggestion({
      suggestion: "你好",
      beforeCursor,
      maxLength: 280,
      characterCountMode: "x_post",
    });

    expect(clamped).toBe("你");
    expect(
      getXPostWeightedLength(`${beforeCursor}${clamped}`)
    ).toBeLessThanOrEqual(280);
  });

  test("accepts full URL when X weighted length fits even if partial prefixes exceed raw counting", () => {
    const beforeCursor = `${"a".repeat(256)} `;
    const suggestion = "https://verylongexampledomain.com";
    expect(getXPostWeightedLength(beforeCursor)).toBe(257);

    const clamped = clampInlineAutocompleteSuggestion({
      suggestion,
      beforeCursor,
      maxLength: 280,
      characterCountMode: "x_post",
    });

    expect(clamped).toBe(suggestion);
    expect(getXPostWeightedLength(`${beforeCursor}${clamped}`)).toBe(280);
  });
});

describe("buildInlineAutocompleteReplyContext", () => {
  test("preserves the target comment even when the parent LinkedIn post exceeds the cap", () => {
    const parentPostText = `Alex Rivera: ${"Context sentence. ".repeat(90)}`;
    const replyToText = "How did you handle rate limits on day one?";

    const result = buildInlineAutocompleteReplyContext({
      parentPostText,
      replyToText,
      surfaceLabel: "linkedin_comment_thread",
      maxChars: 900,
    });

    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThanOrEqual(900);
    expect(result).toContain("Parent post:\n");
    expect(result).toContain(`Comment being replied to:\n${replyToText}`);
  });

  test("uses accurate labels for DM replies vs post replies", () => {
    expect(
      buildInlineAutocompleteReplyContext({
        replyToText: "Works for Tuesday?",
        surfaceLabel: "linkedin_dm_composer",
      })
    ).toBe("Message being replied to:\nWorks for Tuesday?");

    expect(
      buildInlineAutocompleteReplyContext({
        replyToText: "Warm context beats volume.",
        surfaceLabel: "linkedin_comment_thread",
      })
    ).toBe("Post being replied to:\nWarm context beats volume.");
  });

  test("includes label overhead in maxChars and returns null when budget cannot fit label", () => {
    const replyOnly = buildInlineAutocompleteReplyContext({
      replyToText: "x".repeat(1200),
      surfaceLabel: "linkedin_comment_thread",
      maxChars: 900,
    });
    expect(replyOnly).not.toBeNull();
    expect(replyOnly!.length).toBeLessThanOrEqual(900);

    const parentOnly = buildInlineAutocompleteReplyContext({
      parentPostText: "y".repeat(1200),
      maxChars: 900,
    });
    expect(parentOnly).not.toBeNull();
    expect(parentOnly!.length).toBeLessThanOrEqual(900);

    expect(
      buildInlineAutocompleteReplyContext({
        parentPostText: "Parent",
        replyToText: "Reply",
        maxChars: 20,
      })
    ).toBeNull();
  });
});
