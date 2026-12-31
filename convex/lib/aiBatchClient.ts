import type {
  AiBatchJobStatus,
  OpenRouterBatchPayload,
  OpenRouterBatchResultRow,
} from "./aiBatchCore";
import { isRecord } from "./typeGuards";

const OPENROUTER_BATCH_ENDPOINT = "https://openrouter.ai/api/v1/batches";
const OPENROUTER_BATCH_TIMEOUT_MS = 30_000;
const MAX_RESULT_PAGES = 50;

export class OpenRouterBatchApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly isInsufficientCredits: boolean;

  constructor(args: { status: number; body: string; message?: string }) {
    super(
      args.message ??
        `OpenRouter Batch API request failed with HTTP ${args.status}`
    );
    this.name = "OpenRouterBatchApiError";
    this.status = args.status;
    this.body = args.body.slice(0, 1000);
    this.isInsufficientCredits = args.status === 402;
  }
}

function getBatchHeaders(): Record<string, string> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "[AI Batch] Missing OPENROUTER_API_KEY environment variable."
    );
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://reacherx.com",
    "X-Title": "ReacherX",
  };
}

export type OpenRouterBatchCreateResponse = {
  id: string;
  status: AiBatchJobStatus;
  created_at?: number;
};

export type OpenRouterBatchDetailsResponse = {
  id: string;
  status: AiBatchJobStatus;
  usage?: { cost?: number };
  results?: OpenRouterBatchResultRow[] | null;
  error?: { message?: string } | string | null;
};

function parseBatchStatus(value: unknown): AiBatchJobStatus {
  if (
    value === "validating" ||
    value === "in_progress" ||
    value === "finalizing" ||
    value === "completed" ||
    value === "failed" ||
    value === "expired" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "in_progress";
}

function parseCost(usage: unknown): number | undefined {
  if (!isRecord(usage)) return undefined;
  const raw = usage.cost;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export async function submitOpenRouterBatch(
  payload: OpenRouterBatchPayload
): Promise<OpenRouterBatchCreateResponse> {
  const response = await fetch(OPENROUTER_BATCH_ENDPOINT, {
    method: "POST",
    headers: getBatchHeaders(),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(OPENROUTER_BATCH_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new OpenRouterBatchApiError({
      status: response.status,
      body: text,
      message:
        response.status === 402
          ? "OpenRouter balance too low to submit batch"
          : `OpenRouter batch submit failed with HTTP ${response.status}`,
    });
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || typeof parsed.id !== "string" || !parsed.id) {
    throw new Error("OpenRouter batch submit returned an invalid payload");
  }
  return {
    id: parsed.id,
    status: parseBatchStatus(parsed.status),
    created_at:
      typeof parsed.created_at === "number" ? parsed.created_at : undefined,
  };
}

export async function getOpenRouterBatch(
  externalBatchId: string
): Promise<OpenRouterBatchDetailsResponse> {
  const url = `${OPENROUTER_BATCH_ENDPOINT}/${encodeURIComponent(externalBatchId)}`;
  const response = await fetch(url, {
    method: "GET",
    headers: getBatchHeaders(),
    signal: AbortSignal.timeout(OPENROUTER_BATCH_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new OpenRouterBatchApiError({
      status: response.status,
      body: text,
      message: `OpenRouter batch fetch failed with HTTP ${response.status}`,
    });
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || typeof parsed.id !== "string") {
    throw new Error("OpenRouter batch fetch returned an invalid payload");
  }
  const cost = parseCost(parsed.usage);
  const results = Array.isArray(parsed.results)
    ? (parsed.results as OpenRouterBatchResultRow[])
    : null;
  const error =
    typeof parsed.error === "string"
      ? parsed.error
      : isRecord(parsed.error) && typeof parsed.error.message === "string"
        ? { message: parsed.error.message }
        : null;
  return {
    id: parsed.id,
    status: parseBatchStatus(parsed.status),
    ...(cost !== undefined ? { usage: { cost } } : {}),
    results,
    error,
  };
}

export async function getOpenRouterBatchResults(
  externalBatchId: string
): Promise<OpenRouterBatchResultRow[]> {
  const rows: OpenRouterBatchResultRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_RESULT_PAGES; page += 1) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const url = `${OPENROUTER_BATCH_ENDPOINT}/${encodeURIComponent(externalBatchId)}/results${query}`;
    const response = await fetch(url, {
      method: "GET",
      headers: getBatchHeaders(),
      signal: AbortSignal.timeout(OPENROUTER_BATCH_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new OpenRouterBatchApiError({
        status: response.status,
        body: text,
        message: `OpenRouter batch results fetch failed with HTTP ${response.status}`,
      });
    }
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
      throw new Error("OpenRouter batch results returned an invalid payload");
    }
    rows.push(...(parsed.data as OpenRouterBatchResultRow[]));
    cursor =
      typeof parsed.next_cursor === "string" && parsed.next_cursor
        ? parsed.next_cursor
        : null;
    if (!cursor) {
      return rows;
    }
  }
  throw new Error(
    `OpenRouter batch results for ${externalBatchId} exceeded ${MAX_RESULT_PAGES} pages`
  );
}
