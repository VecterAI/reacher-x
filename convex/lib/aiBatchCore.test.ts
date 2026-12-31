import { describe, expect, test } from "vitest";
import {
  buildOpenRouterBatchPayload,
  buildReplayBatchCustomId,
  buildReplayBatchCustomIdPrefix,
  buildStructuredChatCompletionBody,
  chunkBatchItemsByBudget,
  DEFAULT_WORKSPACE_BATCH_WARMUP_HOURS,
  estimateBatchRequestCostUsd,
  extractBatchItemContentAndUsage,
  resolveWorkspaceAiExecutionLane,
  verifyOpenRouterBatchWebhookSignature,
} from "./aiBatchCore";

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-31T12:00:00.000Z");

const steadyWorkspace = {
  _creationTime: NOW - 48 * HOUR_MS,
  name: "Acme Workspace",
  setupCompletedAt: NOW - (DEFAULT_WORKSPACE_BATCH_WARMUP_HOURS + 1) * HOUR_MS,
  prospectingBootstrapCompletedAt: NOW - 12 * HOUR_MS,
};

async function signOpenRouterBody(
  rawBody: string,
  secret: string,
  timestampSeconds: number
) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`${timestampSeconds},${rawBody}`)
    )
  );
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestampSeconds},v1=${hex}`;
}

describe("resolveWorkspaceAiExecutionLane", () => {
  test("keeps interactive, warmup, incomplete-bootstrap, benchmark, non-discounted, and disabled workloads synchronous", () => {
    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "interactive",
        model: "openai/gpt-6-luna-pro",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "interactive_workload" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "style",
        model: "openai/gpt-6-luna-pro",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "interactive_workload" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "openai/gpt-oss-120b",
        workspace: {
          ...steadyWorkspace,
          setupCompletedAt: NOW - 2 * HOUR_MS,
        },
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "workspace_warmup_window" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "openai/gpt-oss-120b",
        workspace: {
          ...steadyWorkspace,
          prospectingBootstrapCompletedAt: undefined,
        },
        now: NOW,
      })
    ).toEqual({
      lane: "urgent_sync",
      reason: "workspace_bootstrap_incomplete",
    });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "openai/gpt-oss-120b",
        workspace: { ...steadyWorkspace, name: "Benchmark Screen Studio" },
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "benchmark_live_workspace" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "z-ai/glm-5.3-flash",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "model_not_batch_discounted" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "qwen/qwen3.8-flash",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "urgent_sync", reason: "model_not_batch_discounted" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "openai/gpt-oss-120b",
        workspace: steadyWorkspace,
        now: NOW,
        env: { OPENROUTER_BATCH_ENABLED: "false" },
      })
    ).toEqual({ lane: "urgent_sync", reason: "batch_disabled" });
  });

  test("routes steady-state background workloads and offline replay evals to batch on discounted models", () => {
    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_qualification_batch",
        model: "openai/gpt-oss-120b",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "background_batch", reason: "steady_state_background" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "memory_enrichment",
        model: "openai/gpt-6-luna-pro",
        workspace: steadyWorkspace,
        now: NOW,
      })
    ).toEqual({ lane: "background_batch", reason: "steady_state_background" });

    expect(
      resolveWorkspaceAiExecutionLane({
        workloadKind: "qualification_replay_eval",
        model: "openai/gpt-6-luna-pro",
        workspace: null,
        now: NOW,
      })
    ).toEqual({ lane: "background_batch", reason: "offline_replay_eval" });
  });
});

describe("OpenRouter batch payload, budgeting, and result parsing", () => {
  test("places metadata keys before requests and strips :batch suffix", () => {
    const payload = buildOpenRouterBatchPayload({
      endpoint: "/v1/chat/completions",
      model: "openai/gpt-6-luna-pro:batch",
      callbackUrl: "https://example.convex.site/openrouter/batch-webhook",
      requests: [{ custom_id: "item-1", body: { messages: [] } }],
    });
    expect(payload.model).toBe("openai/gpt-6-luna-pro");
    expect(Object.keys(payload)).toEqual([
      "endpoint",
      "model",
      "callback_url",
      "completion_window",
      "requests",
    ]);
  });

  test("encodes replay custom IDs without delimiter collisions", () => {
    const idA = buildReplayBatchCustomId("a", "b:c");
    const idB = buildReplayBatchCustomId("a:b", "c");
    expect(idA).not.toBe(idB);
    expect(idA.startsWith(buildReplayBatchCustomIdPrefix("a"))).toBe(true);
    expect(idB.startsWith(buildReplayBatchCustomIdPrefix("a"))).toBe(false);
    expect(idB.startsWith(buildReplayBatchCustomIdPrefix("a:b"))).toBe(true);
  });

  test("chunks items by max count and estimated cost cap", () => {
    const body = buildStructuredChatCompletionBody({
      system: "Rules",
      prompt: "Item",
      jsonSchema: "{}",
      maxTokens: 1024,
    });
    const est = estimateBatchRequestCostUsd({
      model: "openai/gpt-6-luna-pro",
      messages: body.messages,
      maxTokens: 1024,
    });
    expect(est).toBeGreaterThan(0);

    const { chunks, skippedOverBudget } = chunkBatchItemsByBudget({
      items: [
        { id: 1, estimatedCostUsd: 0.6 },
        { id: 2, estimatedCostUsd: 0.6 },
        { id: 3, estimatedCostUsd: 0.6 },
        { id: 4, estimatedCostUsd: 5.0 },
      ],
      maxItems: 10,
      maxEstimatedCostUsd: 1.0,
    });
    expect(chunks.map((c) => c.map((i) => i.id))).toEqual([[1], [2], [3]]);
    expect(skippedOverBudget.map((i) => i.id)).toEqual([4]);
  });

  test("extracts inline success content/usage and per-item errors", () => {
    expect(
      extractBatchItemContentAndUsage({
        custom_id: "ok-1",
        response: {
          status_code: 200,
          body: {
            model: "openai/gpt-oss-120b",
            provider: "OpenAI",
            choices: [{ message: { content: '{"memories":[]}' } }],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 200,
              total_tokens: 1200,
              cost: "0.000053",
              prompt_tokens_details: { cached_tokens: 400 },
            },
          },
        },
      })
    ).toEqual({
      ok: true,
      customId: "ok-1",
      text: '{"memories":[]}',
      model: "openai/gpt-oss-120b",
      provider: "OpenAI",
      usage: {
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        cacheReadTokens: 400,
        cost: 0.000053,
      },
    });

    expect(
      extractBatchItemContentAndUsage({
        custom_id: "err-1",
        error: { code: 500, message: "Upstream failure" },
      })
    ).toEqual({
      ok: false,
      customId: "err-1",
      error: "Upstream failure",
    });
  });
});

describe("verifyOpenRouterBatchWebhookSignature", () => {
  test("accepts valid signature and rejects tampered body, wrong secret, missing header, and expired timestamp", async () => {
    const secret = "whsec_test_secret";
    const rawBody = JSON.stringify({
      id: "evt_1",
      type: "batch.completed",
      data: { id: "batch_1" },
    });
    const ts = Math.floor(NOW / 1000);
    const header = await signOpenRouterBody(rawBody, secret, ts);

    expect(
      await verifyOpenRouterBatchWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret,
        nowMs: NOW,
      })
    ).toEqual({ valid: true, timestamp: ts });

    expect(
      await verifyOpenRouterBatchWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: header,
        secret,
        nowMs: NOW,
      })
    ).toEqual({ valid: false, reason: "signature_mismatch" });

    expect(
      await verifyOpenRouterBatchWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret: "wrong_secret",
        nowMs: NOW,
      })
    ).toEqual({ valid: false, reason: "signature_mismatch" });

    expect(
      await verifyOpenRouterBatchWebhookSignature({
        rawBody,
        signatureHeader: null,
        secret,
        nowMs: NOW,
      })
    ).toEqual({ valid: false, reason: "missing_signature_header" });

    const staleHeader = await signOpenRouterBody(rawBody, secret, ts - 301);
    expect(
      await verifyOpenRouterBatchWebhookSignature({
        rawBody,
        signatureHeader: staleHeader,
        secret,
        nowMs: NOW,
      })
    ).toEqual({ valid: false, reason: "timestamp_out_of_window" });
  });
});
