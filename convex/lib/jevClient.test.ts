import { afterEach, describe, expect, test, vi } from "vitest";
import { callJevDecisions, getJevModel, JevClientError } from "./jevClient";

const previousApiKey = process.env.OPENROUTER_API_KEY;
const previousJevModel = process.env.AI_JEV_MODEL;

const validPayload = {
  id: "resp-1",
  model: "typesafe/jev-1.16",
  provider: "typesafe",
  answers: {
    q1: { type: "choice", choice: "matched", confidence: 0.9 },
  },
  usage: { cost: 0.01, input_tokens: 100, output_tokens: 10 },
};

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (previousApiKey === undefined) {
    delete process.env.OPENROUTER_API_KEY;
  } else {
    process.env.OPENROUTER_API_KEY = previousApiKey;
  }
  if (previousJevModel === undefined) {
    delete process.env.AI_JEV_MODEL;
  } else {
    process.env.AI_JEV_MODEL = previousJevModel;
  }
});

describe("callJevDecisions transport retries", () => {
  test("retries when a 2xx body read fails mid-stream", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError("terminated");
        },
      })
      .mockResolvedValueOnce(jsonResponse(validPayload));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callJevDecisions({
      state: {},
      questions: { q1: { type: "choice", instructions: "x", criteria: {} } },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.attempts).toBe(2);
    expect(result.response.answers.q1).toMatchObject({ choice: "matched" });
  });

  test("does not retry a 2xx response with a malformed JSON body", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      callJevDecisions({
        state: {},
        questions: { q1: { type: "choice", instructions: "x", criteria: {} } },
      })
    ).rejects.toThrow(JevClientError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("calls OpenRouter v1 decisions endpoint with typesafe/jev-1.16 by default", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    delete process.env.AI_JEV_MODEL;
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(validPayload));
    vi.stubGlobal("fetch", fetchMock);

    expect(getJevModel()).toBe("typesafe/jev-1.16");
    await callJevDecisions({
      state: { ok: true },
      questions: { q1: { type: "choice", instructions: "x", criteria: {} } },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/decisions",
      expect.objectContaining({
        method: "POST",
      })
    );
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.model).toBe("typesafe/jev-1.16");
  });
});
