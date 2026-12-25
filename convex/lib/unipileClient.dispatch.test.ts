// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { sendLinkedInChatMessage, startLinkedInChat } from "./unipileClient";

// Uses the installed Unipile SDK and stubs only the network, so these tests
// check the request that would leave the server.
const API_URL = "https://example.unipile.test";
const FILE_URL = "https://files.example.test/file";

const events: string[] = [];
const requests: { url: string; body: FormData }[] = [];
let fileResponse: () => Response;
let apiResponse: () => Promise<Response>;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubEnv("UNIPILE_BASE_URL", API_URL);
  vi.stubEnv("UNIPILE_API_KEY", "test-api-key");
  events.length = 0;
  requests.length = 0;
  fileResponse = () =>
    new Response("file", { headers: { "content-type": "image/png" } });
  apiResponse = async () =>
    jsonResponse({
      object: "ChatStarted",
      chat_id: "chat-1",
      message_id: "message-1",
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(FILE_URL)) {
        events.push("download");
        return fileResponse();
      }
      events.push("write");
      requests.push({ url, body: init?.body as FormData });
      return await apiResponse();
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const onDispatch = () => {
  events.push("dispatch");
};
const startArgs = {
  accountId: "account-1",
  attendeeProviderId: "ACoProspect",
  onDispatch,
};
const replyArgs = { accountId: "account-1", chatId: "chat-1", onDispatch };

describe("LinkedIn new chat request", () => {
  test("asks for an InMail when that is the access basis", async () => {
    await startLinkedInChat({ ...startArgs, text: "Hello", inmail: true });

    expect(requests).toHaveLength(1);
    expect(new URL(requests[0].url).pathname).toBe("/api/v1/chats");
    expect(Object.fromEntries(requests[0].body)).toEqual({
      account_id: "account-1",
      attendees_ids: "ACoProspect",
      text: "Hello",
      "linkedin[api]": "classic",
      "linkedin[inmail]": "true",
    });
  });

  test("keeps the InMail option on a voice message", async () => {
    await startLinkedInChat({
      ...startArgs,
      voiceMessageUrl: FILE_URL,
      inmail: true,
    });

    expect(requests[0].body.get("linkedin[inmail]")).toBe("true");
    expect(requests[0].body.get("linkedin[api]")).toBe("classic");
    expect(requests[0].body.has("voice_message")).toBe(true);
  });

  test("sends connections an ordinary message", async () => {
    await startLinkedInChat({ ...startArgs, text: "Hello", inmail: false });

    expect(Object.fromEntries(requests[0].body)).toEqual({
      account_id: "account-1",
      attendees_ids: "ACoProspect",
      text: "Hello",
    });
  });

  test("keeps the provider error when InMail credits run out", async () => {
    apiResponse = async () =>
      jsonResponse(
        {
          status: 422,
          type: "errors/insufficient_credits",
          title: "Insufficient credits",
          detail: "No InMail credits left.",
        },
        422
      );

    await expect(
      startLinkedInChat({ ...startArgs, text: "Hello", inmail: true })
    ).rejects.toMatchObject({
      status: 422,
      type: "errors/insufficient_credits",
      classification: "unprocessable",
      retryable: false,
    });
  });
});

describe("LinkedIn message dispatch boundary", () => {
  const sends = [
    [
      "new chat attachment",
      () => startLinkedInChat({ ...startArgs, mediaUrls: [FILE_URL] }),
    ],
    [
      "new chat voice message",
      () => startLinkedInChat({ ...startArgs, voiceMessageUrl: FILE_URL }),
    ],
    [
      "reply attachment",
      () => sendLinkedInChatMessage({ ...replyArgs, mediaUrls: [FILE_URL] }),
    ],
    [
      "reply voice message",
      () =>
        sendLinkedInChatMessage({ ...replyArgs, voiceMessageUrl: FILE_URL }),
    ],
  ] as const;

  test.each(sends)(
    "%s: a failed download is not a dispatch",
    async (_, send) => {
      fileResponse = () => new Response(null, { status: 404 });

      await expect(send()).rejects.toThrow("Failed to fetch attachment");
      expect(events).toEqual(["download"]);
    }
  );

  test.each([
    ...sends,
    ["new chat text", () => startLinkedInChat({ ...startArgs, text: "Hi" })],
    ["reply text", () => sendLinkedInChatMessage({ ...replyArgs, text: "Hi" })],
  ] as const)("%s: a failed write is a dispatch", async (_, send) => {
    apiResponse = async () => {
      throw new Error("request timed out");
    };

    await expect(send()).rejects.toThrow();
    expect(events.filter((event) => event !== "download")).toEqual([
      "dispatch",
      "write",
    ]);
  });
});
