import type { Doc } from "../_generated/dataModel";
import { isRecord } from "./typeGuards";

export type AiExecutionLane = "urgent_sync" | "background_batch";

export const AI_BATCH_WORKLOAD_KINDS = [
  "memory_qualification_batch",
  "memory_enrichment",
  "qualification_replay_eval",
  "prospect_rescore_backfill",
] as const;

export type AiBatchWorkloadKind = (typeof AI_BATCH_WORKLOAD_KINDS)[number];

export type AiWorkloadKind =
  | AiBatchWorkloadKind
  | "interactive"
  | "live_qualification"
  | "outreach_outcome"
  | "style";

export const AI_BATCH_JOB_STATUSES = [
  "validating",
  "in_progress",
  "finalizing",
  "completed",
  "failed",
  "expired",
  "cancelled",
] as const;

export type AiBatchJobStatus = (typeof AI_BATCH_JOB_STATUSES)[number];

export const TERMINAL_BATCH_STATUSES = new Set<AiBatchJobStatus>([
  "completed",
  "failed",
  "expired",
  "cancelled",
]);

export const DEFAULT_WORKSPACE_BATCH_WARMUP_HOURS = 24;
export const DEFAULT_OPENROUTER_BATCH_MAX_ESTIMATE_USD = 2.0;
export const DEFAULT_OPENROUTER_BATCH_MAX_ITEMS = 100;
export const DEFAULT_WEBHOOK_MAX_AGE_SECONDS = 300;
export const DEFAULT_WEBHOOK_MAX_FUTURE_SECONDS = 60;
const MS_PER_HOUR = 60 * 60 * 1000;
const BENCHMARK_WORKSPACE_PREFIX = "Benchmark ";

type BatchModelPricing = {
  batchInputPerMillion: number;
  batchOutputPerMillion: number;
  syncDiscountPct: number;
};

/**
 * Only models verified to offer real OpenRouter Batch API discounts are listed
 * here. Unsupported or non-discounted models stay on the synchronous path.
 */
export const BATCH_DISCOUNTED_MODELS: Readonly<
  Record<string, BatchModelPricing>
> = {
  "openai/gpt-6-luna-pro": {
    batchInputPerMillion: 0.05,
    batchOutputPerMillion: 0.25,
    syncDiscountPct: 50,
  },
  "openai/gpt-6-luna": {
    batchInputPerMillion: 0.05,
    batchOutputPerMillion: 0.25,
    syncDiscountPct: 50,
  },
  "openai/gpt-oss-120b": {
    batchInputPerMillion: 0.0296,
    batchOutputPerMillion: 0.136,
    syncDiscountPct: 65,
  },
};

const BATCH_WORKLOAD_SET = new Set<string>(AI_BATCH_WORKLOAD_KINDS);

export function isBatchWorkloadKind(
  workloadKind: string
): workloadKind is AiBatchWorkloadKind {
  return BATCH_WORKLOAD_SET.has(workloadKind);
}

export function isBatchDiscountedModel(model: string): boolean {
  return Object.prototype.hasOwnProperty.call(BATCH_DISCOUNTED_MODELS, model);
}

export function isTerminalBatchStatus(
  status: string
): status is AiBatchJobStatus {
  return TERMINAL_BATCH_STATUSES.has(status as AiBatchJobStatus);
}

function parsePositiveNumberEnv(
  value: string | undefined,
  fallback: number
): number {
  if (!value) return fallback;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type WorkspaceBatchLifecycleFields = Pick<
  Doc<"workspaces">,
  | "_creationTime"
  | "name"
  | "setupCompletedAt"
  | "prospectingBootstrapCompletedAt"
>;

/**
 * Routes eligible background workloads to OpenRouter Batch API only after a
 * workspace finishes its initial bootstrap and warmup window so first-time
 * users always experience snappy, synchronous learning and responsiveness.
 */
export function resolveWorkspaceAiExecutionLane(args: {
  workloadKind: AiWorkloadKind;
  model: string;
  workspace?: WorkspaceBatchLifecycleFields | null;
  now: number;
  urgent?: boolean;
  env?: Record<string, string | undefined>;
}): { lane: AiExecutionLane; reason: string } {
  const env = args.env ?? {};
  if (env.OPENROUTER_BATCH_ENABLED?.trim().toLowerCase() === "false") {
    return { lane: "urgent_sync", reason: "batch_disabled" };
  }
  if (args.urgent) {
    return { lane: "urgent_sync", reason: "urgent_override" };
  }
  if (!isBatchWorkloadKind(args.workloadKind)) {
    return { lane: "urgent_sync", reason: "interactive_workload" };
  }
  if (!isBatchDiscountedModel(args.model)) {
    return { lane: "urgent_sync", reason: "model_not_batch_discounted" };
  }
  if (args.workloadKind === "qualification_replay_eval") {
    return { lane: "background_batch", reason: "offline_replay_eval" };
  }
  if (!args.workspace) {
    return { lane: "urgent_sync", reason: "missing_workspace" };
  }
  if (args.workspace.name.startsWith(BENCHMARK_WORKSPACE_PREFIX)) {
    return { lane: "urgent_sync", reason: "benchmark_live_workspace" };
  }
  if (args.workspace.prospectingBootstrapCompletedAt === undefined) {
    return { lane: "urgent_sync", reason: "workspace_bootstrap_incomplete" };
  }
  const warmupHours = parsePositiveNumberEnv(
    env.OPENROUTER_BATCH_WARMUP_HOURS,
    DEFAULT_WORKSPACE_BATCH_WARMUP_HOURS
  );
  const warmupAnchor =
    args.workspace.setupCompletedAt ?? args.workspace._creationTime;
  if (args.now - warmupAnchor < warmupHours * MS_PER_HOUR) {
    return { lane: "urgent_sync", reason: "workspace_warmup_window" };
  }
  return { lane: "background_batch", reason: "steady_state_background" };
}

export type ChatCompletionMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type OpenRouterBatchChatBody = {
  messages: ChatCompletionMessage[];
  temperature?: number;
  max_tokens?: number;
};

export function buildStructuredChatCompletionBody(args: {
  system: string;
  prompt: string;
  jsonSchema: string;
  temperature?: number;
  maxTokens?: number;
}): OpenRouterBatchChatBody {
  const systemWithSchema = `${args.system}\n\nIMPORTANT: You MUST respond with ONLY valid JSON. No markdown, no explanations, just one JSON object that validates against the provided JSON Schema.\n\nReturn exactly one JSON object matching this JSON Schema:\n${args.jsonSchema}\n\nDo not rename keys. Do not wrap the object in another property. Do not return an array unless the schema root is an array.`;
  const body: OpenRouterBatchChatBody = {
    messages: [
      { role: "system", content: systemWithSchema },
      { role: "user", content: args.prompt },
    ],
  };
  if (args.temperature !== undefined) {
    body.temperature = args.temperature;
  }
  if (args.maxTokens !== undefined) {
    body.max_tokens = args.maxTokens;
  }
  return body;
}

export function estimateBatchRequestCostUsd(args: {
  model: string;
  messages: readonly ChatCompletionMessage[];
  maxTokens?: number;
}): number {
  const pricing = BATCH_DISCOUNTED_MODELS[args.model];
  if (!pricing) {
    return 0.002;
  }
  const totalChars = args.messages.reduce(
    (sum, message) => sum + message.content.length,
    0
  );
  const estimatedInputTokens = Math.ceil(totalChars / 4);
  const estimatedOutputTokens = Math.min(args.maxTokens ?? 1024, 2048);
  const cost =
    (estimatedInputTokens / 1_000_000) * pricing.batchInputPerMillion +
    (estimatedOutputTokens / 1_000_000) * pricing.batchOutputPerMillion;
  return Number(cost.toFixed(6));
}

export function chunkBatchItemsByBudget<
  T extends { estimatedCostUsd: number },
>(args: {
  items: readonly T[];
  maxItems?: number;
  maxEstimatedCostUsd?: number;
}): { chunks: T[][]; skippedOverBudget: T[] } {
  const maxItems = args.maxItems ?? DEFAULT_OPENROUTER_BATCH_MAX_ITEMS;
  const maxCost =
    args.maxEstimatedCostUsd ?? DEFAULT_OPENROUTER_BATCH_MAX_ESTIMATE_USD;
  const chunks: T[][] = [];
  const skippedOverBudget: T[] = [];
  let current: T[] = [];
  let currentCost = 0;

  for (const item of args.items) {
    const itemCost = Math.max(0, item.estimatedCostUsd);
    if (itemCost > maxCost) {
      skippedOverBudget.push(item);
      continue;
    }
    if (
      current.length > 0 &&
      (current.length >= maxItems || currentCost + itemCost > maxCost)
    ) {
      chunks.push(current);
      current = [];
      currentCost = 0;
    }
    current.push(item);
    currentCost += itemCost;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return { chunks, skippedOverBudget };
}

export type OpenRouterBatchRequestItem = {
  custom_id: string;
  body: Record<string, unknown>;
};

export type OpenRouterBatchPayload = {
  endpoint: "/v1/chat/completions";
  model: string;
  callback_url?: string;
  completion_window: "24h";
  requests: OpenRouterBatchRequestItem[];
};

/**
 * OpenRouter expects metadata keys (`endpoint`, `model`, `callback_url`,
 * `completion_window`) before `requests` and the base model slug (no `:batch`).
 */
export function buildOpenRouterBatchPayload(args: {
  endpoint: "/v1/chat/completions";
  model: string;
  callbackUrl?: string;
  requests: OpenRouterBatchRequestItem[];
}): OpenRouterBatchPayload {
  const model = args.model.replace(/:batch$/, "");
  const payload: OpenRouterBatchPayload = {
    endpoint: args.endpoint,
    model,
    ...(args.callbackUrl ? { callback_url: args.callbackUrl } : {}),
    completion_window: "24h",
    requests: args.requests,
  };
  return payload;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

const textEncoder = new TextEncoder();

/**
 * Verifies OpenRouter's `X-OpenRouter-Signature: t=<unix>,v1=<hex>` header
 * using HMAC-SHA256 over `${t},${rawBody}` (comma separator, raw unparsed body).
 */
export async function verifyOpenRouterBatchWebhookSignature(args: {
  rawBody: string;
  signatureHeader: string | null;
  secret: string;
  nowMs?: number;
  maxAgeSeconds?: number;
}): Promise<
  { valid: true; timestamp: number } | { valid: false; reason: string }
> {
  if (!args.signatureHeader?.trim()) {
    return { valid: false, reason: "missing_signature_header" };
  }
  const parts = new Map<string, string>();
  for (const segment of args.signatureHeader.split(",")) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    const value = segment.slice(eqIndex + 1).trim();
    if (key && value) {
      parts.set(key, value);
    }
  }
  const timestampRaw = parts.get("t");
  const signatureHex = parts.get("v1");
  if (!timestampRaw || !signatureHex) {
    return { valid: false, reason: "malformed_signature_header" };
  }
  if (!/^\d+$/.test(timestampRaw)) {
    return { valid: false, reason: "invalid_timestamp" };
  }
  const timestamp = Number(timestampRaw);
  const nowSeconds = (args.nowMs ?? Date.now()) / 1000;
  const maxAgeSeconds = args.maxAgeSeconds ?? DEFAULT_WEBHOOK_MAX_AGE_SECONDS;
  if (
    !Number.isFinite(timestamp) ||
    nowSeconds - timestamp > maxAgeSeconds ||
    timestamp - nowSeconds > DEFAULT_WEBHOOK_MAX_FUTURE_SECONDS
  ) {
    return { valid: false, reason: "timestamp_out_of_window" };
  }

  const expectedBytes = hexToBytes(signatureHex);
  if (!expectedBytes) {
    return { valid: false, reason: "invalid_signature_encoding" };
  }

  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(args.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signedBytes = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      textEncoder.encode(`${timestampRaw},${args.rawBody}`)
    )
  );
  if (!timingSafeEqualBytes(signedBytes, expectedBytes)) {
    return { valid: false, reason: "signature_mismatch" };
  }
  return { valid: true, timestamp };
}

export type OpenRouterBatchResultRow = {
  custom_id: string;
  response?: {
    status_code?: number;
    body?: unknown;
  };
  error?: {
    code?: number | string;
    message?: string;
  };
};

export type ExtractedBatchItemOutcome =
  | {
      ok: true;
      customId: string;
      text: string;
      model?: string;
      provider?: string;
      usage: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        cacheReadTokens?: number;
        cost?: number;
      };
    }
  | {
      ok: false;
      customId: string;
      error: string;
    };

function extractAssistantText(messageContent: unknown): string {
  if (typeof messageContent === "string") {
    return messageContent;
  }
  if (Array.isArray(messageContent)) {
    return messageContent
      .map((part) =>
        isRecord(part) && typeof part.text === "string" ? part.text : ""
      )
      .join("");
  }
  return "";
}

function readFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function extractBatchItemContentAndUsage(
  row: OpenRouterBatchResultRow
): ExtractedBatchItemOutcome {
  if (row.error) {
    const message =
      typeof row.error.message === "string" && row.error.message.trim()
        ? row.error.message
        : `Batch item failed with code ${String(row.error.code ?? "unknown")}`;
    return { ok: false, customId: row.custom_id, error: message.slice(0, 500) };
  }

  const statusCode = row.response?.status_code;
  if (typeof statusCode === "number" && statusCode >= 400) {
    return {
      ok: false,
      customId: row.custom_id,
      error: `Batch item returned HTTP ${statusCode}`,
    };
  }

  const body = isRecord(row.response?.body) ? row.response.body : null;
  if (!body) {
    return {
      ok: false,
      customId: row.custom_id,
      error: "Batch item response is missing body",
    };
  }

  const choices = Array.isArray(body.choices) ? body.choices : [];
  const firstChoice = isRecord(choices[0]) ? choices[0] : null;
  const message =
    firstChoice && isRecord(firstChoice.message) ? firstChoice.message : null;
  const text = extractAssistantText(message?.content);
  if (!text.trim()) {
    return {
      ok: false,
      customId: row.custom_id,
      error: "Batch item returned empty assistant content",
    };
  }

  const usageRecord = isRecord(body.usage) ? body.usage : {};
  const promptDetails = isRecord(usageRecord.prompt_tokens_details)
    ? usageRecord.prompt_tokens_details
    : undefined;
  const inputTokens = readFiniteNumber(usageRecord.prompt_tokens) ?? 0;
  const outputTokens = readFiniteNumber(usageRecord.completion_tokens) ?? 0;
  const totalTokens =
    readFiniteNumber(usageRecord.total_tokens) ?? inputTokens + outputTokens;
  const cacheReadTokens = readFiniteNumber(promptDetails?.cached_tokens);
  const cost = readFiniteNumber(usageRecord.cost);

  return {
    ok: true,
    customId: row.custom_id,
    text,
    model: typeof body.model === "string" ? body.model : undefined,
    provider: typeof body.provider === "string" ? body.provider : undefined,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens,
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
      ...(cost !== undefined ? { cost } : {}),
    },
  };
}

/** Encoded prefix for matching all batch items belonging to one replay ID. */
export function buildReplayBatchCustomIdPrefix(replayId: string): string {
  return `replay:${encodeURIComponent(replayId)}:`;
}

/** Delimiter-safe custom_id for a benchmark replay batch item. */
export function buildReplayBatchCustomId(
  replayId: string,
  caseId: string
): string {
  return `${buildReplayBatchCustomIdPrefix(replayId)}${encodeURIComponent(caseId)}`;
}
