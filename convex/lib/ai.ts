// convex/lib/ai.ts
// OpenRouter provider setup for Convex actions
// Docs: https://openrouter.ai/docs

import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import {
  generateText,
  NoObjectGeneratedError,
  Output,
  wrapLanguageModel,
  type JSONValue,
} from "ai";
import { z } from "zod";
import { logger } from "../../shared/lib/logger";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import { env } from "../_generated/server";
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { structuredPromptCacheMiddleware } from "./agentMetadata";
import { getConfiguredModel } from "./modelConfigHelpers";
import {
  combineStructuredGenerationErrors,
  getStructuredAttemptProviderOptions,
  resolveOpenRouterProviderSlug,
  StructuredGenerationError,
  type OpenRouterProviderOptions,
  type OpenRouterProviderRouting,
  type StructuredGenerationAttempt,
} from "./structuredOutputCore";

export type { OpenRouterProviderOptions } from "./structuredOutputCore";
export { StructuredGenerationError } from "./structuredOutputCore";

// ============================================================================
// Provider Factory
// ============================================================================

/**
 * Creates an OpenRouter provider instance.
 *
 * OpenRouter provides:
 * - Provider routing for speed-focused inference
 * - Model/provider fallbacks
 * - Usage tracking and selected provider metadata
 * - Structured outputs
 *
 * @see https://openrouter.ai/docs/guides/overview/principles
 *
 * @example
 * ```typescript
 * import { generateText } from 'ai';
 * import { createAIProvider, AGENT_PROVIDER_OPTIONS, REASONING_MODEL } from './lib/ai';
 *
 * const provider = createAIProvider();
 * const { text } = await generateText({
 *   model: provider(REASONING_MODEL),
 *   providerOptions: AGENT_PROVIDER_OPTIONS,
 *   prompt: 'Hello!',
 * });
 * ```
 */
export function createAIProvider() {
  const apiKey = process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    throw new Error(
      "[AI] Missing OPENROUTER_API_KEY environment variable. " +
        "Get it from: https://openrouter.ai/settings/keys"
    );
  }

  return createOpenRouter({
    apiKey,
    // App attribution for OpenRouter analytics
    // https://openrouter.ai/docs/app-attribution
    headers: {
      "HTTP-Referer": "https://reacherx.com",
      "X-Title": "ReacherX",
    },
  });
}

// ============================================================================
// Model Identifiers
// ============================================================================

/** Available models via OpenRouter. */
export const MODELS = {
  GPT_6_LUNA: "openai/gpt-6-luna",
  GPT_6_LUNA_PRO: "openai/gpt-6-luna-pro",
  KIMI_K2_6: "moonshotai/kimi-k2.6",
  GPT_OSS: "openai/gpt-oss-120b",
  GEMMA_4_26B_A4B: "google/gemma-4-26b-a4b-it",
} as const;

export type ModelId = string;

export const OPENROUTER_PROVIDERS = {
  OPENAI: "openai",
  AZURE: "azure",
  BASETEN: "baseten",
  WANDB_FP4: "wandb/fp4",
  DECART: "decart",
  CEREBRAS: "cerebras",
  GROQ: "groq",
} as const;

export const OPENROUTER_ROUTING_PRESETS = {
  CURRENT: "current",
  COST_OPTIMIZED: "cost_optimized",
} as const;

type OpenRouterProviderSlug =
  (typeof OPENROUTER_PROVIDERS)[keyof typeof OPENROUTER_PROVIDERS];
type OpenRouterRoutingPreset =
  (typeof OPENROUTER_ROUTING_PRESETS)[keyof typeof OPENROUTER_ROUTING_PRESETS];

const FAST_MODEL_TIMEOUT_MS = 10_000;
const REASONING_MODEL_TIMEOUT_MS = 45_000;
// Targeting generation returns a description, criteria, profiles, and search
// signals in one response. Production refreshes can exceed the shorter
// qualification budget; two bounded attempts still fit within an action.
const ONBOARDING_MODEL_TIMEOUT_MS = 120_000;

type RoutingPreset = "fast" | "reasoning";

/**
 * The app supports two local routing presets:
 * - "current" preserves today's production model/provider behavior
 * - "cost_optimized" standardizes both fast and reasoning paths on GPT-OSS
 *
 * Switch presets with OPENROUTER_ROUTING_PRESET=current|cost_optimized.
 */
const DEFAULT_OPENROUTER_ROUTING_PRESET: OpenRouterRoutingPreset =
  OPENROUTER_ROUTING_PRESETS.COST_OPTIMIZED;

function createOrderedProviderOptions(args: {
  order: OpenRouterProviderSlug[];
  allowFallbacks?: boolean;
  requireParameters?: boolean;
}): OpenRouterProviderOptions {
  const provider: OpenRouterProviderRouting = {
    order: args.order,
    require_parameters: args.requireParameters ?? true,
  };
  if (args.allowFallbacks !== undefined) {
    provider.allow_fallbacks = args.allowFallbacks;
  }

  return {
    openrouter: {
      provider,
    },
  };
}

function createOnlyProviderOptions(
  only: OpenRouterProviderSlug[]
): OpenRouterProviderOptions {
  return {
    openrouter: {
      provider: {
        only,
        require_parameters: true,
      },
    },
  };
}

/**
 * Keep premium OpenAI-family model traffic on standard OpenAI first with
 * standard Azure fallback. An explicit allow-list prevents OpenRouter from
 * choosing Flex, Priority, or region-specific endpoints whose price/latency
 * behavior differs materially.
 */
function createOpenAIProviderOptions(args?: {
  requireParameters?: boolean;
}): OpenRouterProviderOptions {
  return {
    openrouter: {
      provider: {
        only: [OPENROUTER_PROVIDERS.OPENAI, OPENROUTER_PROVIDERS.AZURE],
        order: [OPENROUTER_PROVIDERS.OPENAI, OPENROUTER_PROVIDERS.AZURE],
        allow_fallbacks: true,
        require_parameters: args?.requireParameters ?? true,
      },
    },
  };
}

function createGenericProviderOptions(args?: {
  requireParameters?: boolean;
}): OpenRouterProviderOptions {
  return {
    openrouter: {
      provider: {
        allow_fallbacks: true,
        require_parameters: args?.requireParameters ?? true,
      },
    },
  };
}

/**
 * Premium OpenAI chat families that pin to standard OpenAI/Azure providers and
 * support OpenRouter's explicit prompt-cache mode. GPT-5.6 stays listed so
 * deployments that still configure it via env keep those routing benefits.
 */
function isPremiumOpenAIChatModel(model: string): boolean {
  return (
    model.startsWith("openai/gpt-5.6-") || model.startsWith("openai/gpt-6")
  );
}

function getConfiguredProviderOptions(args: {
  model: string;
  defaultModel: string;
  defaultOptions: OpenRouterProviderOptions;
  requireParameters?: boolean;
}): OpenRouterProviderOptions {
  if (args.model === args.defaultModel) {
    return args.defaultOptions;
  }

  if (isPremiumOpenAIChatModel(args.model)) {
    return createOpenAIProviderOptions({
      requireParameters: args.requireParameters,
    });
  }

  return createGenericProviderOptions({
    requireParameters: args.requireParameters,
  });
}

type RoutingModelConfig = {
  model: ModelId;
  providerOptions: OpenRouterProviderOptions;
  providerLabel: string;
  timeoutMs: number;
};

type RoutingPresetConfig = Record<RoutingPreset, RoutingModelConfig>;

const CURRENT_ROUTING_CONFIG: RoutingPresetConfig = {
  fast: {
    model: MODELS.GPT_OSS,
    providerOptions: createOnlyProviderOptions([OPENROUTER_PROVIDERS.CEREBRAS]),
    providerLabel: OPENROUTER_PROVIDERS.CEREBRAS,
    timeoutMs: FAST_MODEL_TIMEOUT_MS,
  },
  reasoning: {
    model: MODELS.KIMI_K2_6,
    providerOptions: createOrderedProviderOptions({
      order: [OPENROUTER_PROVIDERS.BASETEN, OPENROUTER_PROVIDERS.WANDB_FP4],
      allowFallbacks: false,
    }),
    providerLabel: `${OPENROUTER_PROVIDERS.BASETEN}/${OPENROUTER_PROVIDERS.WANDB_FP4}`,
    timeoutMs: REASONING_MODEL_TIMEOUT_MS,
  },
};

const COST_OPTIMIZED_ROUTING_CONFIG: RoutingPresetConfig = {
  fast: {
    model: MODELS.GPT_OSS,
    providerOptions: createOrderedProviderOptions({
      order: [OPENROUTER_PROVIDERS.CEREBRAS, OPENROUTER_PROVIDERS.GROQ],
      allowFallbacks: true,
    }),
    providerLabel: `${OPENROUTER_PROVIDERS.CEREBRAS}/${OPENROUTER_PROVIDERS.GROQ}`,
    timeoutMs: FAST_MODEL_TIMEOUT_MS,
  },
  reasoning: {
    model: MODELS.GPT_OSS,
    providerOptions: createOrderedProviderOptions({
      order: [OPENROUTER_PROVIDERS.CEREBRAS, OPENROUTER_PROVIDERS.GROQ],
      allowFallbacks: true,
    }),
    providerLabel: `${OPENROUTER_PROVIDERS.CEREBRAS}/${OPENROUTER_PROVIDERS.GROQ}`,
    timeoutMs: REASONING_MODEL_TIMEOUT_MS,
  },
};

function getConfiguredRoutingPreset(): OpenRouterRoutingPreset {
  const configuredPreset = env.OPENROUTER_ROUTING_PRESET;
  if (configuredPreset === OPENROUTER_ROUTING_PRESETS.CURRENT) {
    return OPENROUTER_ROUTING_PRESETS.CURRENT;
  }
  if (configuredPreset === OPENROUTER_ROUTING_PRESETS.COST_OPTIMIZED) {
    return OPENROUTER_ROUTING_PRESETS.COST_OPTIMIZED;
  }
  return DEFAULT_OPENROUTER_ROUTING_PRESET;
}

const ACTIVE_OPENROUTER_ROUTING_PRESET = getConfiguredRoutingPreset();

function getRoutingPresetConfig(): RoutingPresetConfig {
  if (ACTIVE_OPENROUTER_ROUTING_PRESET === OPENROUTER_ROUTING_PRESETS.CURRENT) {
    return CURRENT_ROUTING_CONFIG;
  }
  return COST_OPTIMIZED_ROUTING_CONFIG;
}

const activeRoutingConfig = getRoutingPresetConfig();

export const FAST_MODEL = getConfiguredModel(
  "AI_FAST_MODEL",
  activeRoutingConfig.fast.model
);
export const REASONING_MODEL = getConfiguredModel(
  "AI_REASONING_MODEL",
  activeRoutingConfig.reasoning.model
);
export const AUTOCOMPLETE_MODEL = getConfiguredModel(
  "AI_AUTOCOMPLETE_MODEL",
  MODELS.GEMMA_4_26B_A4B
);
export const HELPER_MODEL = AUTOCOMPLETE_MODEL;

export const AGENT_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: REASONING_MODEL,
    defaultModel: activeRoutingConfig.reasoning.model,
    defaultOptions: activeRoutingConfig.reasoning.providerOptions,
  });

export const FAST_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: FAST_MODEL,
    defaultModel: activeRoutingConfig.fast.model,
    defaultOptions: activeRoutingConfig.fast.providerOptions,
  });

function createAutocompleteDefaultProviderOptions(): OpenRouterProviderOptions {
  return {
    openrouter: {
      provider: {
        sort: "latency",
        allow_fallbacks: true,
      },
      reasoning: {
        enabled: false,
      },
    },
  };
}

/**
 * Inline autocomplete runs on a dedicated low-latency non-reasoning route
 * (Gemma 4 26B A4B by default, latency-sorted with reasoning disabled) so
 * ghost-text requests stay sub-500ms and isolated from main-agent capacity.
 */
export const HELPER_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: AUTOCOMPLETE_MODEL,
    defaultModel: MODELS.GEMMA_4_26B_A4B,
    defaultOptions: createAutocompleteDefaultProviderOptions(),
    requireParameters: false,
  });
export const AUTOCOMPLETE_PROVIDER_OPTIONS = HELPER_PROVIDER_OPTIONS;

/**
 * Onboarding determines the audience, targeting profile, and durable workspace
 * configuration. Keep it on the highest-judgment lane independently of the
 * cost-optimized fast/reasoning preset.
 */
export const ONBOARDING_MODEL = getConfiguredModel(
  "AI_ONBOARDING_MODEL",
  MODELS.GPT_6_LUNA_PRO
);

export const ONBOARDING_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: ONBOARDING_MODEL,
    defaultModel: MODELS.GPT_6_LUNA_PRO,
    defaultOptions: createOpenAIProviderOptions({ requireParameters: false }),
    requireParameters: false,
  });

const ONBOARDING_PROVIDER_LABEL = isPremiumOpenAIChatModel(ONBOARDING_MODEL)
  ? `${OPENROUTER_PROVIDERS.OPENAI}/${OPENROUTER_PROVIDERS.AZURE}`
  : "openrouter";

/**
 * Interactive setup chat defaults to non-Pro GPT-6 Luna for fast conversational
 * first-token latency while keeping OpenAI/Azure routing and prompt caching.
 * Background onboarding generation and qualification stay on ONBOARDING_MODEL.
 */
export const PINNED_AGENT_MODEL = getConfiguredModel(
  "AI_SETUP_AGENT_MODEL",
  MODELS.GPT_6_LUNA
);

export const PINNED_AGENT_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: PINNED_AGENT_MODEL,
    defaultModel: MODELS.GPT_6_LUNA,
    defaultOptions: createOpenAIProviderOptions({ requireParameters: false }),
    requireParameters: false,
  });

/**
 * Interactive workspace main chat and interactive prospect chat default to
 * non-Pro GPT-6 Luna so simple prompts and multi-step tool turns respond
 * quickly on the OpenAI/Azure lane.
 */
export const MAIN_AGENT_MODEL = getConfiguredModel(
  "AI_MAIN_AGENT_MODEL",
  MODELS.GPT_6_LUNA
);

export const MAIN_AGENT_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: MAIN_AGENT_MODEL,
    defaultModel: MODELS.GPT_6_LUNA,
    defaultOptions: createOpenAIProviderOptions(),
  });

/**
 * Autonomous background outreach generation (auto-plans for >= 90 prospects,
 * batch plans, and adaptive outreach) stays on GPT-6 Luna Pro independently of
 * interactive chat so background plan quality and judgment do not regress.
 */
export const OUTREACH_AGENT_MODEL = getConfiguredModel(
  "AI_OUTREACH_AGENT_MODEL",
  MODELS.GPT_6_LUNA_PRO
);

export const OUTREACH_AGENT_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: OUTREACH_AGENT_MODEL,
    defaultModel: MODELS.GPT_6_LUNA_PRO,
    defaultOptions: createOpenAIProviderOptions(),
  });

/**
 * OpenAI GPT-5.6+ and GPT-6 models support OpenRouter's explicit prompt-cache
 * mode. The corresponding cache breakpoint is added by prompt-cache middleware
 * after the stable instructions and workspace context.
 */
export const EXPLICIT_PROMPT_CACHE_OPTIONS = {
  prompt_cache_options: {
    mode: "explicit",
    ttl: "30m",
  },
} as const satisfies Record<string, JSONValue>;

export const OUTREACH_AGENT_PROMPT_CACHE_OPTIONS =
  EXPLICIT_PROMPT_CACHE_OPTIONS;

/**
 * Vision-capable turns are pinned to Kimi and must stay on a true multimodal
 * route. We allow a provider fallback within Kimi's lane, but never a silent
 * downgrade to the default text-only agent model.
 */
export const PINNED_VISION_MODEL = getConfiguredModel(
  "AI_VISION_MODEL",
  MODELS.KIMI_K2_6
);

export const PINNED_VISION_PROVIDER_OPTIONS: OpenRouterProviderOptions =
  getConfiguredProviderOptions({
    model: PINNED_VISION_MODEL,
    defaultModel: MODELS.KIMI_K2_6,
    defaultOptions: createOrderedProviderOptions({
      order: [OPENROUTER_PROVIDERS.BASETEN, OPENROUTER_PROVIDERS.WANDB_FP4],
      allowFallbacks: true,
    }),
  });

export function supportsExplicitPromptCaching(model: string): boolean {
  return isPremiumOpenAIChatModel(model);
}

export type ModelRouting = RoutingPreset | "onboarding";
type JsonFailureLogLevel = "error" | "warn" | "info";
const aiLogger = logger.withScope("AI");

/**
 * Backward-compatible alias for older fast-route imports.
 * Prefer FAST_PROVIDER_OPTIONS for new code.
 */
export const CEREBRAS_PROVIDER_OPTIONS = FAST_PROVIDER_OPTIONS;

export function getActiveOpenRouterRoutingPreset(): OpenRouterRoutingPreset {
  return ACTIVE_OPENROUTER_ROUTING_PRESET;
}

export function getOpenRouterExtraBody(
  providerOptions: OpenRouterProviderOptions
): Record<string, JSONValue> {
  return providerOptions.openrouter;
}

function getConfiguredProviderLabel(args: {
  model: string;
  defaultModel: string;
  defaultLabel: string;
}): string {
  if (args.model === args.defaultModel) {
    return args.defaultLabel;
  }

  return isPremiumOpenAIChatModel(args.model)
    ? `${OPENROUTER_PROVIDERS.OPENAI}/${OPENROUTER_PROVIDERS.AZURE}`
    : "openrouter";
}

function getModelForRouting(routing: ModelRouting): RoutingModelConfig {
  if (routing === "onboarding") {
    return {
      model: ONBOARDING_MODEL,
      providerOptions: ONBOARDING_PROVIDER_OPTIONS,
      providerLabel: ONBOARDING_PROVIDER_LABEL,
      timeoutMs: ONBOARDING_MODEL_TIMEOUT_MS,
    };
  }

  if (routing === "fast") {
    return {
      model: FAST_MODEL,
      providerOptions: FAST_PROVIDER_OPTIONS,
      providerLabel: getConfiguredProviderLabel({
        model: FAST_MODEL,
        defaultModel: activeRoutingConfig.fast.model,
        defaultLabel: activeRoutingConfig.fast.providerLabel,
      }),
      timeoutMs: activeRoutingConfig.fast.timeoutMs,
    };
  }

  return {
    model: REASONING_MODEL,
    providerOptions: AGENT_PROVIDER_OPTIONS,
    providerLabel: getConfiguredProviderLabel({
      model: REASONING_MODEL,
      defaultModel: activeRoutingConfig.reasoning.model,
      defaultLabel: activeRoutingConfig.reasoning.providerLabel,
    }),
    timeoutMs: activeRoutingConfig.reasoning.timeoutMs,
  };
}

export function getRoutingTelemetry(routing: ModelRouting): {
  model: ModelId;
  providerLabel: string;
  timeoutMs: number;
} {
  const { model, providerLabel, timeoutMs } = getModelForRouting(routing);

  return {
    model,
    providerLabel,
    timeoutMs,
  };
}

function logJsonFailure(level: JsonFailureLogLevel, ...args: unknown[]) {
  if (level === "info") {
    aiLogger.info(...args);
    return;
  }

  if (level === "warn") {
    aiLogger.warn(...args);
    return;
  }

  aiLogger.error(...args);
}

function logJsonAttemptFailure(level: JsonFailureLogLevel, ...args: unknown[]) {
  logJsonFailure(level === "info" ? "info" : "warn", ...args);
}

// ============================================================================
// Usage Extraction
// ============================================================================

/**
 * Extracts usage information from AI SDK response.
 * Works with OpenRouter's usage tracking.
 *
 * @see https://openrouter.ai/docs/guides/community/vercel-ai-sdk
 */
export function extractUsage(result: {
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cachedInputTokens?: number;
    inputTokenDetails?: {
      noCacheTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    };
  };

  providerMetadata?: any;
  experimental_providerMetadata?: any;
}): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost?: number;
  modelSelected?: string;
  providerSelected?: string;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  noCacheTokens?: number;
} {
  const usage = result.usage || {};
  const metadata =
    result.providerMetadata?.openrouter ??
    result.experimental_providerMetadata?.openrouter;

  // OpenRouter returns cost as a decimal string, so parse it
  const rawCost = metadata?.usage?.cost;
  const parsedCost =
    rawCost !== undefined ? parseFloat(String(rawCost)) : undefined;
  const cost =
    parsedCost !== undefined && isFinite(parsedCost) ? parsedCost : undefined;
  const rawMetadataCachedTokens =
    metadata?.usage?.prompt_tokens_details?.cached_tokens;
  const parsedMetadataCachedTokens =
    typeof rawMetadataCachedTokens === "number" &&
    Number.isFinite(rawMetadataCachedTokens)
      ? rawMetadataCachedTokens
      : undefined;
  const cacheReadTokens =
    usage.inputTokenDetails?.cacheReadTokens ??
    usage.cachedInputTokens ??
    parsedMetadataCachedTokens;

  return {
    inputTokens: usage.inputTokens ?? usage.promptTokens ?? 0,
    outputTokens: usage.outputTokens ?? usage.completionTokens ?? 0,
    totalTokens: usage.totalTokens || 0,
    cost,
    modelSelected: metadata?.model,
    providerSelected: metadata?.provider,
    cacheReadTokens,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
    noCacheTokens: usage.inputTokenDetails?.noCacheTokens,
  };
}

export function extractJsonPayload(text: string) {
  let jsonStr = text.trim();

  if (jsonStr.startsWith("```json")) {
    jsonStr = jsonStr.slice(7);
  } else if (jsonStr.startsWith("```")) {
    jsonStr = jsonStr.slice(3);
  }
  if (jsonStr.endsWith("```")) {
    jsonStr = jsonStr.slice(0, -3);
  }
  jsonStr = jsonStr.trim();

  const objectStart = jsonStr.indexOf("{");
  const arrayStart = jsonStr.indexOf("[");
  const starts = [objectStart, arrayStart].filter((index) => index >= 0);
  if (starts.length === 0) {
    return jsonStr;
  }

  const start = Math.min(...starts);
  const objectEnd = jsonStr.lastIndexOf("}");
  const arrayEnd = jsonStr.lastIndexOf("]");
  const end = Math.max(objectEnd, arrayEnd);

  if (end > start) {
    return jsonStr.slice(start, end + 1).trim();
  }

  return jsonStr;
}

// ============================================================================
// Robust Structured Output Generation
// ============================================================================

/**
 * Optional per-attempt usage telemetry for structured generation. Actions that
 * own an execution context pass this in so every billed model attempt (including
 * failures) lands in agentUsageEvents instead of staying invisible spend.
 */
export interface StructuredGenerationTelemetry {
  ctx: ActionCtx;
  /** Stable surface label, e.g. "Qualification Evaluator" or "Enrichment Evaluator". */
  agentName: string;
  workspaceId?: Id<"workspaces">;
  userId?: string;
}

const TELEMETRY_ERROR_MESSAGE_MAX_LENGTH = 300;

function toUsageSnapshot(usage: ReturnType<typeof extractUsage> | undefined) {
  if (!usage) return {};
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cachedInputTokens: usage.cacheReadTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    noCacheTokens: usage.noCacheTokens,
    cost: usage.cost,
    modelSelected: usage.modelSelected,
    providerSelected: usage.providerSelected,
  };
}

async function recordStructuredGenerationUsage(
  telemetry: StructuredGenerationTelemetry,
  args: {
    model: string;
    usage?: ReturnType<typeof extractUsage>;
    errorMessage?: string;
  }
): Promise<void> {
  try {
    const usage = toUsageSnapshot(args.usage);
    const providerMetadata = args.usage?.cost
      ? { openrouter: { usage: { cost: args.usage.cost } } }
      : undefined;
    await telemetry.ctx.runMutation(internal.agentTelemetry.insertUsageEvent, {
      agentName: telemetry.agentName,
      workspaceId: telemetry.workspaceId,
      userId: telemetry.userId,
      model: args.usage?.modelSelected ?? args.model,
      provider: args.usage?.providerSelected,
      usage,
      providerMetadata,
      errorMessage: args.errorMessage?.slice(
        0,
        TELEMETRY_ERROR_MESSAGE_MAX_LENGTH
      ),
    });
  } catch (error) {
    aiLogger.warn("Failed to record structured generation usage", {
      agentName: telemetry.agentName,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

interface RobustGenerateObjectOptions<T> {
  /** Operation name for logging */
  operation: string;
  /** Zod schema for the output */
  schema: z.ZodType<T>;
  /** System prompt */
  system: string;
  /** User prompt */
  prompt: string;
  /** Temperature (default: 0.5) */
  temperature?: number;
  /** Maximum completion tokens to request from the provider. */
  maxOutputTokens?: number;
  /** Maximum retry attempts per model (default: 2) */
  maxRetries?: number;
  /** Initial delay between retries in ms (default: 500) */
  initialDelayMs?: number;
  /** fast/reasoning resolve through the active local routing preset */
  routing?: ModelRouting;
  /** Optional one-shot stronger route after the primary route is exhausted. */
  fallbackRouting?: ModelRouting;
  /** Ask the provider for schema-constrained output and validate it in SDK. */
  nativeStructuredOutput?: boolean;
  /** Optional repair step before Zod validation for known provider edge cases. */
  normalizeParsed?: (value: unknown) => unknown;
  /**
   * Defaults to error/warn. Use info for optional AI steps whose callers
   * intentionally recover with deterministic fallback data.
   */
  failureLogLevel?: JsonFailureLogLevel;
  /**
   * Workspace-stable context placed inside the cacheable system prefix, after
   * `system` and before the volatile user `prompt`.
   */
  stableContext?: string;
  /**
   * Enable OpenRouter explicit prompt caching + optional sticky `session_id`
   * when the resolved model supports explicit caching.
   */
  promptCache?: {
    enabled?: boolean;
    sessionId?: string;
  };
  /** Optional per-attempt usage telemetry into agentUsageEvents. */
  telemetry?: StructuredGenerationTelemetry;
}

/**
 * Robustly generates a structured object with explicit model routing.
 * The active preset decides which model/providers back "fast" and "reasoning".
 * In the cost-optimized preset both routes use GPT-OSS with different timeouts.
 */
export async function robustGenerateObject<T>({
  operation,
  schema,
  system,
  stableContext,
  prompt,
  temperature = 0.5,
  maxOutputTokens,
  maxRetries = 2,
  initialDelayMs = 500,
  routing = "reasoning",
  fallbackRouting,
  nativeStructuredOutput = false,
  normalizeParsed,
  failureLogLevel = "error",
  promptCache,
  telemetry,
}: RobustGenerateObjectOptions<T>): Promise<{
  object: T;
  model: string;
  usage: ReturnType<typeof extractUsage>;
  providerMetadata?: unknown;
}> {
  if (routing === "fast") {
    try {
      return await generateTextWithJsonParse({
        operation,
        schema,
        system,
        stableContext,
        prompt,
        temperature,
        maxOutputTokens,
        maxRetries: 1,
        initialDelayMs,
        routing,
        nativeStructuredOutput,
        normalizeParsed,
        failureLogLevel,
        promptCache,
        telemetry,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      logJsonAttemptFailure(
        failureLogLevel,
        `[AI] ${operation} fast JSON generation failed; falling back to reasoning route:`,
        errorMessage
      );

      try {
        return await robustGenerateObject({
          operation,
          schema,
          system,
          stableContext,
          prompt,
          temperature,
          maxOutputTokens,
          maxRetries: 1,
          initialDelayMs,
          routing: "reasoning",
          fallbackRouting,
          nativeStructuredOutput,
          normalizeParsed,
          failureLogLevel,
          promptCache,
          telemetry,
        });
      } catch (fallbackError) {
        throw combineStructuredGenerationErrors({
          operation,
          errors: [error, fallbackError],
        });
      }
    }
  }

  try {
    return await generateTextWithJsonParse({
      operation,
      schema,
      system,
      stableContext,
      prompt,
      temperature,
      maxOutputTokens,
      maxRetries,
      initialDelayMs,
      routing,
      nativeStructuredOutput,
      normalizeParsed,
      failureLogLevel,
      promptCache,
      telemetry,
    });
  } catch (error) {
    if (!fallbackRouting || fallbackRouting === routing) {
      throw error;
    }

    logJsonAttemptFailure(
      failureLogLevel,
      `[AI] ${operation} ${routing} structured generation failed; falling back to ${fallbackRouting} route`
    );
    try {
      return await generateTextWithJsonParse({
        operation,
        schema,
        system,
        stableContext,
        prompt,
        temperature,
        maxOutputTokens,
        maxRetries: 1,
        initialDelayMs,
        routing: fallbackRouting,
        nativeStructuredOutput,
        normalizeParsed,
        failureLogLevel,
        promptCache,
        telemetry,
      });
    } catch (fallbackError) {
      throw combineStructuredGenerationErrors({
        operation,
        errors: [error, fallbackError],
      });
    }
  }
}

/**
 * Fallback: Generate text and manually parse JSON.
 * Use this when generateObject fails repeatedly.
 */
export async function generateTextWithJsonParse<T>({
  operation,
  schema,
  system,
  stableContext,
  prompt,
  temperature = 0.5,
  maxOutputTokens,
  maxRetries = 2,
  initialDelayMs = 500,
  routing = "fast",
  nativeStructuredOutput = false,
  normalizeParsed,
  failureLogLevel = "error",
  promptCache,
  telemetry,
}: RobustGenerateObjectOptions<T>): Promise<{
  object: T;
  model: string;
  usage: ReturnType<typeof extractUsage>;
  providerMetadata?: unknown;
}> {
  const provider = createAIProvider();
  const modelConfig = getModelForRouting(routing);
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema), null, 2);
  const systemWithSchema = `${system}\n\nIMPORTANT: You MUST respond with ONLY valid JSON. No markdown, no explanations, just one JSON object that validates against the provided JSON Schema.\n\nReturn exactly one JSON object matching this JSON Schema:\n${jsonSchema}\n\nDo not rename keys. Do not wrap the object in another property. Do not return an array unless the schema root is an array.`;
  const trimmedStableContext = stableContext?.trim();
  const effectiveSystem = trimmedStableContext
    ? `${systemWithSchema}\n\n${trimmedStableContext}`
    : systemWithSchema;
  const useExplicitPromptCache = Boolean(
    promptCache?.enabled && supportsExplicitPromptCaching(modelConfig.model)
  );
  const providerModelSettings =
    nativeStructuredOutput || useExplicitPromptCache
      ? {
          ...(nativeStructuredOutput
            ? { plugins: [{ id: "response-healing" }] }
            : {}),
          ...(useExplicitPromptCache
            ? {
                extraBody: {
                  ...EXPLICIT_PROMPT_CACHE_OPTIONS,
                  ...(promptCache?.sessionId
                    ? { session_id: promptCache.sessionId.slice(0, 256) }
                    : {}),
                },
              }
            : {}),
        }
      : undefined;
  const attempts: StructuredGenerationAttempt[] = [];
  const ignoredProviders = new Set<string>();

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const startTime = getCurrentUTCTimestamp();
    const attemptRouting = getStructuredAttemptProviderOptions({
      providerOptions: modelConfig.providerOptions,
      ignoredProviders: [...ignoredProviders],
      requireStructuredOutput: nativeStructuredOutput,
    });
    let resultDiagnostics:
      | Omit<StructuredGenerationAttempt, "errorMessage" | "durationMs">
      | undefined;
    let completedStepDiagnostics:
      | Omit<StructuredGenerationAttempt, "errorMessage" | "durationMs">
      | undefined;
    // Full per-step usage snapshot so failed attempts still land in telemetry.
    let stepUsage: ReturnType<typeof extractUsage> | undefined;

    try {
      const baseModel = provider(
        modelConfig.model,
        providerModelSettings as any
      ) as any;
      const model = useExplicitPromptCache
        ? wrapLanguageModel({
            model: baseModel,
            middleware: [structuredPromptCacheMiddleware],
          })
        : baseModel;
      const result = await generateText({
        model,
        system: effectiveSystem,
        prompt,
        temperature,
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(nativeStructuredOutput
          ? { output: Output.object({ schema }) }
          : {}),
        providerOptions: attemptRouting.providerOptions,
        onStepFinish: (stepResult) => {
          const usage = extractUsage(stepResult);
          stepUsage = usage;
          completedStepDiagnostics = {
            attemptNumber: attempt + 1,
            routing,
            model: modelConfig.model,
            configuredProvider: attemptRouting.configuredProvider,
            providerSelected: usage.providerSelected,
            modelSelected: usage.modelSelected,
            finishReason: stepResult.finishReason,
            responseLength: stepResult.text.length,
            outputTokens: usage.outputTokens,
          };
        },
        ...(modelConfig.timeoutMs
          ? { abortSignal: AbortSignal.timeout(modelConfig.timeoutMs) }
          : {}),
      });

      const usage = extractUsage(result);
      resultDiagnostics = {
        attemptNumber: attempt + 1,
        routing,
        model: modelConfig.model,
        configuredProvider: attemptRouting.configuredProvider,
        providerSelected: usage.providerSelected,
        modelSelected: usage.modelSelected,
        finishReason: result.finishReason,
        responseLength: result.text.length,
        outputTokens: usage.outputTokens,
      };
      const parsed = nativeStructuredOutput
        ? result.output
        : JSON.parse(extractJsonPayload(result.text));
      const validated = schema.parse(
        normalizeParsed ? normalizeParsed(parsed) : parsed
      );

      if (telemetry) {
        await recordStructuredGenerationUsage(telemetry, {
          model: modelConfig.model,
          usage,
        });
      }

      return {
        object: validated,
        model: usage.modelSelected ?? modelConfig.model,
        usage,
        providerMetadata: (result as { providerMetadata?: unknown })
          .providerMetadata,
      };
    } catch (error) {
      const durationMs = getCurrentUTCTimestamp() - startTime;
      const errorMessage = getSafeStructuredGenerationErrorMessage(error);
      const noObjectDiagnostics = NoObjectGeneratedError.isInstance(error)
        ? {
            finishReason: error.finishReason,
            responseLength: error.text?.length,
            outputTokens: error.usage?.outputTokens,
            modelSelected: error.response?.modelId,
          }
        : undefined;
      const attemptFailure: StructuredGenerationAttempt = {
        attemptNumber: attempt + 1,
        routing,
        model: modelConfig.model,
        configuredProvider: attemptRouting.configuredProvider,
        durationMs,
        errorMessage,
        ...completedStepDiagnostics,
        ...resultDiagnostics,
        ...noObjectDiagnostics,
      };
      attempts.push(attemptFailure);

      if (telemetry) {
        // onStepFinish may not fire for every failure mode; recover usage
        // from NoObjectGeneratedError so billed failed attempts stay visible.
        const failureUsage =
          stepUsage ??
          (NoObjectGeneratedError.isInstance(error) && error.usage
            ? extractUsage({ usage: error.usage })
            : undefined);
        await recordStructuredGenerationUsage(telemetry, {
          model: modelConfig.model,
          usage: failureUsage,
          errorMessage,
        });
      }

      if (attemptFailure.providerSelected) {
        const providerRouting = modelConfig.providerOptions.openrouter.provider;
        const providerSlug = resolveOpenRouterProviderSlug({
          providerName: attemptFailure.providerSelected,
          configuredProviderSlugs:
            providerRouting.only ?? providerRouting.order ?? [],
        });
        if (providerSlug) {
          ignoredProviders.add(providerSlug);
        }
      }

      logJsonAttemptFailure(
        failureLogLevel,
        `[AI] ${operation} structured attempt failed`,
        attemptFailure
      );

      if (attempt < maxRetries - 1) {
        const delay = initialDelayMs * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  logJsonFailure(
    failureLogLevel,
    `[AI] ${operation} structured generation failed`,
    { attempts }
  );
  throw new StructuredGenerationError({ operation, attempts });
}

function getSafeStructuredGenerationErrorMessage(error: unknown): string {
  if (NoObjectGeneratedError.isInstance(error)) {
    const causeName =
      error.cause instanceof Error ? error.cause.name : "unknown_parse_error";
    return `${error.name}: ${causeName}`;
  }
  if (error instanceof z.ZodError) {
    return "Structured output did not match the required schema";
  }
  if (error instanceof SyntaxError) {
    return error.message;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return "Structured output request timed out";
  }
  if (error instanceof Error) {
    return error.message.slice(0, 500);
  }
  return "Unknown structured output error";
}
