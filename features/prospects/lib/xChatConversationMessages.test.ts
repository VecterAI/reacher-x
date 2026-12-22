import { describe, expect, test } from "vitest";
import type { BrowserXChatSession } from "@/features/agent/lib/xChatBrowserSession";
import type { XDmMessage } from "@/shared/lib/twitter/dm";
import { mergeXChatConversationMessages } from "./xChatConversationMessages";

function makeSession(
  overrides?: Partial<BrowserXChatSession>
): BrowserXChatSession {
  return {
    conversationId: "conv-1",
    hasMore: false,
    messages: [
      {
        id: "m-2",
        sequenceId: "2",
        senderId: "u-2",
        direction: "received",
        text: "Original encrypted text",
        occurredAt: Date.parse("2026-11-01T12:00:00.000Z"),
        attachments: [],
        reactions: [],
      },
    ],
    messageUpdates: [],
    ...overrides,
  } as BrowserXChatSession;
}

describe("mergeXChatConversationMessages", () => {
  test("applies decrypted XChat edit text to xchat rows but not surviving legacy rows", () => {
    const legacyMessages: XDmMessage[] = [
      {
        id: "legacy-1",
        sequenceId: "1",
        conversationId: "conv-1",
        senderUserId: "u-2",
        text: "Original legacy text",
        createdAt: "2026-11-01T10:00:00.000Z",
        direction: "received",
      },
    ];

    const session = makeSession({
      messageUpdates: [
        {
          targetMessageId: "m-2",
          text: "Edited encrypted text",
          editedAt: "2026-11-01T12:05:00.000Z",
        },
        {
          targetMessageId: "legacy-1",
          text: "Decrypted replacement that must not leak onto legacy row",
          editedAt: "2026-11-01T12:06:00.000Z",
          reactions: [{ emoji: "👍", count: 1, reactedByViewer: true }],
        },
      ],
    });

    const merged = mergeXChatConversationMessages(legacyMessages, session);
    const xChatRow = merged.find(
      (message) => message.id === "xchat:conv-1:m-2"
    );
    const legacyRow = merged.find((message) => message.id === "legacy-1");

    expect(xChatRow?.text).toBe("Edited encrypted text");
    expect(xChatRow?.editedAt).toBe("2026-11-01T12:05:00.000Z");

    expect(legacyRow?.text).toBe("Original legacy text");
    expect(legacyRow?.editedAt).toBe("2026-11-01T12:06:00.000Z");
    expect(legacyRow?.reactions).toEqual([
      { emoji: "👍", count: 1, reactedByViewer: true },
    ]);
  });
});
