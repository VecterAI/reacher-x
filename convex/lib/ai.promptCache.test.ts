import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { generateTextWithJsonParse, MODELS } from "./ai";

const { generateTextMock, providerModelMock, wrapLanguageModelMock } =
  vi.hoisted(() => ({
    generateTextMock: vi.fn(),
    providerModelMock: vi.fn((modelId: string, settings?: unknown) => ({
      specificationVersion: "v3",
      modelId,
      settings,
    })),
    wrapLanguageModelMock: vi.fn(({ model, middleware }) => ({
      ...model,
      wrappedMiddlewareCount: middleware.length,
    })),
  }));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: generateTextMock,
  wrapLanguageModel: wrapLanguageModelMock,
}));

vi.mock("@openrouter/ai-sdk-provider", () => ({
  createOpenRouter: () => providerModelMock,
}));

describe("structured generation prompt caching", () => {
  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    generateTextMock.mockResolvedValue({
      text: '{"ok":true}',
      usage: {},
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    generateTextMock.mockReset();
    providerModelMock.mockClear();
    wrapLanguageModelMock.mockClear();
  });

  it("puts JSON schema in system, sends stableContext as second system message, and enables explicit cache for GPT-6 models", async () => {
    const result = await generateTextWithJsonParse({
      operation: "qualifyProspect",
      schema: z.object({ ok: z.boolean() }),
      system: "BASE RULES",
      stableContext: "WORKSPACE ICP AND TARGETING SPEC",
      prompt: "CANDIDATE PROFILE",
      routing: "onboarding",
      maxRetries: 1,
      promptCache: {
        enabled: true,
        sessionId: "qualify:ws1:abc123",
      },
    });

    expect(result.object).toEqual({ ok: true });
    expect(providerModelMock).toHaveBeenCalledWith(MODELS.GPT_6_LUNA_PRO, {
      extraBody: {
        prompt_cache_options: {
          mode: "explicit",
          ttl: "30m",
        },
        session_id: "qualify:ws1:abc123",
      },
    });
    expect(wrapLanguageModelMock).toHaveBeenCalledTimes(1);

    const callArgs = generateTextMock.mock.calls[0]?.[0];
    expect(callArgs.messages).toBeUndefined();
    expect(callArgs.system).toContain("BASE RULES");
    expect(callArgs.system).toContain("JSON Schema");
    expect(callArgs.system).toContain("WORKSPACE ICP AND TARGETING SPEC");
    expect(callArgs.prompt).toBe("CANDIDATE PROFILE");
  });

  it("does not attach explicit prompt cache options or middleware for unsupported models", async () => {
    await generateTextWithJsonParse({
      operation: "distillQualificationBatchLearning",
      schema: z.object({ ok: z.boolean() }),
      system: "BASE RULES",
      stableContext: "STABLE",
      prompt: "VOLATILE",
      routing: "fast",
      maxRetries: 1,
      promptCache: {
        enabled: true,
        sessionId: "batch:ws1",
      },
    });

    expect(providerModelMock).toHaveBeenCalledWith(MODELS.GPT_OSS, undefined);
    expect(wrapLanguageModelMock).not.toHaveBeenCalled();

    const callArgs = generateTextMock.mock.calls[0]?.[0];
    expect(callArgs.messages).toBeUndefined();
    expect(callArgs.system).toContain("JSON Schema");
    expect(callArgs.system).toContain("STABLE");
    expect(callArgs.prompt).toBe("VOLATILE");
  });
});
