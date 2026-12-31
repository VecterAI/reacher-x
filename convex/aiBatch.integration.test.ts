/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { MEMORY_EVALUATOR_PROMPT_VERSION } from "./lib/memoryEvaluatorCore";

const modules = import.meta.glob("./**/*.ts");

async function seedWorkspace(t: ReturnType<typeof convexTest>, suffix: string) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: `ai-batch-${suffix}`,
      email: `${suffix}@ai-batch.test`,
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: `Batch ${suffix}`,
      description: "Find software educators recording demos",
      isDefault: true,
      prospectingWorkflowStatus: "running",
      updatedAt: 1,
    });
    return { userId, workspaceId };
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("OpenRouter batch API lifecycle", () => {
  test("enqueues, submits, ingests webhook idempotently, and records usage cost", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("OPENROUTER_BATCH_WEBHOOK_SECRET", "whsec_test");
    vi.stubEnv("CONVEX_SITE_URL", "https://demo.convex.site");

    const t = convexTest(schema, modules);
    const { userId, workspaceId } = await seedWorkspace(t, "lifecycle");

    const { eventIds, runId } = await t.run(async (ctx) => {
      const eventA = await ctx.db.insert("memoryWorkflowEvents", {
        workspaceId,
        eventType: "qualification_completed",
        status: "processing",
        sourceType: "prospect",
        sourceId: "p-a",
        eventKey: "batch-ev-a",
        occurredAt: 1,
      });
      const eventB = await ctx.db.insert("memoryWorkflowEvents", {
        workspaceId,
        eventType: "qualification_completed",
        status: "processing",
        sourceType: "prospect",
        sourceId: "p-b",
        eventKey: "batch-ev-b",
        occurredAt: 2,
      });
      const createdRunId = await ctx.db.insert("memoryEvaluatorRuns", {
        workspaceId,
        eventId: eventA,
        eventKey: "batch-ev-a",
        eventType: "qualification_completed",
        sourceType: "prospect",
        sourceId: "p-a",
        status: "running",
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        promotedMemoryCount: 0,
        suggestedMemoryCount: 0,
        queryPerformanceUpdateCount: 0,
        updatedAt: 1,
      });
      return { eventIds: [eventA, eventB], runId: createdRunId };
    });

    const enqueued = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workspaceId,
        userId: String(userId),
        workloadKind: "memory_qualification_batch",
        agentName: "Memory Evaluator",
        model: "openai/gpt-oss-120b",
        endpoint: "/v1/chat/completions",
        customId: `mem-qual-batch:${String(runId)}`,
        requestBody: { messages: [{ role: "user", content: "Batch prompt" }] },
        contextMeta: {
          runId: String(runId),
          eventId: String(eventIds[0]),
          batchEventIds: eventIds.map(String),
          source: "qualification",
          relatedQueries: ["screen recording"],
          queryPerformanceUpdates: [],
          retrievalStats: {
            relevantMemories: 0,
            semanticMatches: 0,
            matchedQueries: 0,
          },
          validEventCount: 2,
        },
        estimatedCostUsd: 0.001,
      }
    );
    expect(enqueued.created).toBe(true);

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "batch_abc", status: "validating" }),
          { status: 202 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "batch_abc",
            status: "completed",
            usage: { cost: 0.0004 },
            results: [
              {
                custom_id: `mem-qual-batch:${String(runId)}`,
                response: {
                  status_code: 200,
                  body: {
                    model: "openai/gpt-oss-120b",
                    provider: "OpenAI",
                    choices: [
                      {
                        message: {
                          content: JSON.stringify({ memories: [] }),
                        },
                      },
                    ],
                    usage: {
                      prompt_tokens: 1500,
                      completion_tokens: 200,
                      total_tokens: 1700,
                      cost: 0.0004,
                    },
                  },
                },
              },
            ],
          }),
          { status: 200 }
        )
      );

    const flushed = await t.action(
      internal.aiBatchActions.flushQueuedAiBatchItemsCron,
      {}
    );
    expect(flushed).toEqual({
      submittedBatches: 1,
      submittedItems: 1,
      creditPaused: false,
    });

    const webhookResult = await t.action(
      internal.aiBatchActions.handleBatchTerminalWebhookInternal,
      {
        externalBatchId: "batch_abc",
        webhookEventId: "batch_abc-completed",
        eventType: "batch.completed",
      }
    );
    expect(webhookResult).toEqual({
      status: "ingested",
      ingestedItems: 1,
      failedItems: 0,
    });

    // Duplicate webhook delivery must be ignored without re-fetching or duplicating.
    const dupResult = await t.action(
      internal.aiBatchActions.handleBatchTerminalWebhookInternal,
      {
        externalBatchId: "batch_abc",
        webhookEventId: "batch_abc-completed",
        eventType: "batch.completed",
      }
    );
    expect(dupResult.ingestedItems).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const state = await t.run(async (ctx) => ({
      item: await ctx.db.get("aiBatchItems", enqueued.itemId),
      run: await ctx.db.get("memoryEvaluatorRuns", runId),
      events: await Promise.all(
        eventIds.map((id) => ctx.db.get("memoryWorkflowEvents", id))
      ),
      usageEvents: await ctx.db.query("agentUsageEvents").collect(),
    }));
    expect(state.item?.status).toBe("completed");
    expect(state.item?.actualCostUsd).toBe(0.0004);
    expect(state.run?.status).toBe("completed");
    expect(state.events.every((e) => e?.status === "processed")).toBe(true);
    expect(state.usageEvents).toHaveLength(1);
  });

  test("402 insufficient credits leaves items queued without crashing", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const { workspaceId } = await seedWorkspace(t, "credits");

    const enqueued = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workspaceId,
        workloadKind: "memory_enrichment",
        agentName: "Memory Evaluator",
        model: "openai/gpt-oss-120b",
        endpoint: "/v1/chat/completions",
        customId: "credits-item-1",
        requestBody: { messages: [] },
        contextMeta: {},
        estimatedCostUsd: 0.01,
      }
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Insufficient credits" }), {
        status: 402,
      })
    );

    const flushed = await t.action(
      internal.aiBatchActions.flushQueuedAiBatchItemsCron,
      {}
    );
    expect(flushed).toEqual({
      submittedBatches: 0,
      submittedItems: 0,
      creditPaused: true,
    });

    const item = await t.run((ctx) =>
      ctx.db.get("aiBatchItems", enqueued.itemId)
    );
    expect(item?.status).toBe("queued");
  });

  test("workspace deletion cascades aiBatchItems rows", async () => {
    const t = convexTest(schema, modules);
    const { userId, workspaceId } = await seedWorkspace(t, "delete-cascade");
    const { itemId } = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workspaceId,
        workloadKind: "memory_enrichment",
        agentName: "Memory Evaluator",
        model: "openai/gpt-oss-120b",
        endpoint: "/v1/chat/completions",
        customId: "delete-item-1",
        requestBody: { messages: [] },
        contextMeta: {},
        estimatedCostUsd: 0.001,
      }
    );

    await t.mutation(
      internal.lib.deleteWorkspaceCore.sweepWorkspaceRowsInternal,
      { workspaceId, userId }
    );

    const remaining = await t.run((ctx) => ctx.db.get("aiBatchItems", itemId));
    expect(remaining).toBeNull();
  });

  test("failed remote batch marks non-memory items failed and finalizes job", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const t = convexTest(schema, modules);

    const { itemId } = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:r1:c1",
        requestBody: { messages: [] },
        contextMeta: { replayId: "r1", caseId: "c1" },
        estimatedCostUsd: 0.002,
      }
    );

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "batch_fail_1", status: "validating" }),
          { status: 202 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "batch_fail_1",
            status: "failed",
            error: { message: "Provider batch error" },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [], next_cursor: null }), {
          status: 200,
        })
      );

    await t.action(internal.aiBatchActions.flushQueuedAiBatchItemsCron, {});
    const pollResult = await t.action(
      internal.aiBatchActions.pollPendingAiBatchJobsCron,
      {}
    );
    expect(pollResult).toEqual({
      polledJobs: 1,
      ingestedItems: 0,
      failedItems: 1,
    });

    const state = await t.run(async (ctx) => ({
      item: await ctx.db.get("aiBatchItems", itemId),
      job: await ctx.db
        .query("aiBatchJobs")
        .withIndex("by_external_batch_id", (q) =>
          q.eq("externalBatchId", "batch_fail_1")
        )
        .unique(),
    }));
    expect(state.item?.status).toBe("failed");
    expect(state.item?.error).toContain("Provider batch error");
    expect(state.job?.status).toBe("failed");
    expect(state.job?.ingestionStatus).toBe("failed");
  });

  test("ingests completed rows from expired batches and finalizes permanent 410 polls", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const t = convexTest(schema, modules);

    const { itemDone, itemMissing } = await t.run(async (ctx) => {
      const done = await ctx.db.insert("aiBatchItems", {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:exp:c1",
        status: "queued",
        requestBody: { messages: [] },
        contextMeta: { replayId: "exp", caseId: "c1" },
        estimatedCostUsd: 0.001,
        createdAt: 1,
        updatedAt: 1,
      });
      const missing = await ctx.db.insert("aiBatchItems", {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:exp:c2",
        status: "queued",
        requestBody: { messages: [] },
        contextMeta: { replayId: "exp", caseId: "c2" },
        estimatedCostUsd: 0.001,
        createdAt: 2,
        updatedAt: 2,
      });
      return { itemDone: done, itemMissing: missing };
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "batch_exp_1", status: "validating" }),
          { status: 202 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "batch_exp_1",
            status: "expired",
            usage: { cost: 0.0005 },
            results: [
              {
                custom_id: "replay:exp:c1",
                response: {
                  status_code: 200,
                  body: {
                    model: "openai/gpt-6-luna-pro",
                    choices: [
                      {
                        message: {
                          content: JSON.stringify({
                            goalAssessment: {
                              objective: "Find educators",
                              rationale: "No contradiction",
                              verdict: "compatible",
                              candidateId: "",
                              conflictingQuote: "",
                            },
                            criterionResults: [],
                            reasoning: "ok",
                            isLikelyBot: false,
                            botFlags: [],
                            evidenceDecisions: [],
                          }),
                        },
                      },
                    ],
                    usage: {
                      prompt_tokens: 10,
                      completion_tokens: 5,
                      total_tokens: 15,
                      cost: 0.0005,
                    },
                  },
                },
              },
            ],
          }),
          { status: 200 }
        )
      );

    await t.action(internal.aiBatchActions.flushQueuedAiBatchItemsCron, {});
    const expiredPoll = await t.action(
      internal.aiBatchActions.pollPendingAiBatchJobsCron,
      {}
    );
    expect(expiredPoll).toEqual({
      polledJobs: 1,
      ingestedItems: 1,
      failedItems: 1,
    });

    const expiredState = await t.run(async (ctx) => ({
      done: await ctx.db.get("aiBatchItems", itemDone),
      missing: await ctx.db.get("aiBatchItems", itemMissing),
      job: await ctx.db
        .query("aiBatchJobs")
        .withIndex("by_external_batch_id", (q) =>
          q.eq("externalBatchId", "batch_exp_1")
        )
        .unique(),
    }));
    expect(expiredState.done?.status).toBe("completed");
    expect(expiredState.missing?.status).toBe("failed");
    expect(expiredState.job?.status).toBe("expired");
    expect(expiredState.job?.ingestionStatus).toBe("failed");

    // Seed a permanently expired (410) job and verify poll clears it.
    const goneJobId = await t.run(async (ctx) => {
      return await ctx.db.insert("aiBatchJobs", {
        externalBatchId: "batch_gone_410",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        status: "in_progress",
        ingestionStatus: "pending",
        itemCount: 0,
        estimatedCostUsd: 0.001,
        submittedAt: 1,
        updatedAt: 1,
      });
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "expired" }), { status: 410 })
    );
    await t.action(internal.aiBatchActions.pollPendingAiBatchJobsCron, {});
    const goneJob = await t.run((ctx) => ctx.db.get("aiBatchJobs", goneJobId));
    expect(goneJob?.status).toBe("expired");
    expect(goneJob?.ingestionStatus).toBe("failed");
  });

  test("reclaims stale ingesting jobs with claim fencing and prevents double submission claims", async () => {
    const t = convexTest(schema, modules);
    const staleAt = Date.now() - 20 * 60 * 1000;

    const { itemId, jobId, jobItemId, staleSubmittingId } = await t.run(
      async (ctx) => {
        const id = await ctx.db.insert("aiBatchItems", {
          workloadKind: "qualification_replay_eval",
          agentName: "Benchmark Replay Batch",
          model: "openai/gpt-6-luna-pro",
          endpoint: "/v1/chat/completions",
          customId: "replay:claim:c1",
          status: "queued",
          requestBody: { messages: [] },
          contextMeta: {},
          estimatedCostUsd: 0.001,
          createdAt: 1,
          updatedAt: 1,
        });
        const staleSub = await ctx.db.insert("aiBatchItems", {
          workloadKind: "qualification_replay_eval",
          agentName: "Benchmark Replay Batch",
          model: "openai/gpt-6-luna-pro",
          endpoint: "/v1/chat/completions",
          customId: "replay:claim:stale",
          status: "submitting",
          requestBody: { messages: [] },
          contextMeta: {},
          estimatedCostUsd: 0.001,
          createdAt: 1,
          updatedAt: staleAt,
        });
        // Seed 25 newer pending jobs to prove stale ingesting is not starved.
        for (let i = 0; i < 25; i += 1) {
          await ctx.db.insert("aiBatchJobs", {
            externalBatchId: `batch_pending_${i}`,
            model: "openai/gpt-6-luna-pro",
            endpoint: "/v1/chat/completions",
            status: "in_progress",
            ingestionStatus: "pending",
            itemCount: 0,
            estimatedCostUsd: 0.001,
            submittedAt: 1,
            updatedAt: Date.now(),
          });
        }
        const jId = await ctx.db.insert("aiBatchJobs", {
          externalBatchId: "batch_stale_1",
          model: "openai/gpt-6-luna-pro",
          endpoint: "/v1/chat/completions",
          status: "completed",
          ingestionStatus: "ingesting",
          ingestionClaimToken: "old-token",
          itemCount: 1,
          estimatedCostUsd: 0.001,
          submittedAt: 1,
          updatedAt: staleAt,
        });
        const jItemId = await ctx.db.insert("aiBatchItems", {
          workloadKind: "qualification_replay_eval",
          agentName: "Benchmark Replay Batch",
          model: "openai/gpt-6-luna-pro",
          endpoint: "/v1/chat/completions",
          customId: "replay:claim:job-item",
          status: "submitted",
          batchJobId: jId,
          requestBody: { messages: [] },
          contextMeta: {},
          estimatedCostUsd: 0.001,
          createdAt: 1,
          updatedAt: staleAt,
        });
        return {
          itemId: id,
          jobId: jId,
          jobItemId: jItemId,
          staleSubmittingId: staleSub,
        };
      }
    );

    const firstClaim = await t.mutation(
      internal.aiBatch.claimAiBatchChunkForSubmitInternal,
      { itemIds: [itemId] }
    );
    const secondClaim = await t.mutation(
      internal.aiBatch.claimAiBatchChunkForSubmitInternal,
      { itemIds: [itemId] }
    );
    expect(firstClaim.map((row) => row._id)).toEqual([itemId]);
    expect(secondClaim).toEqual([]);

    const staleSubmitting = await t.query(
      internal.aiBatch.listStaleSubmittingAiBatchItemsInternal,
      {}
    );
    expect(staleSubmitting.map((row) => row._id)).toContain(staleSubmittingId);

    const pendingJobs = await t.query(
      internal.aiBatch.listPendingAiBatchJobsInternal,
      {}
    );
    expect(pendingJobs.map((job) => job._id)).toContain(jobId);

    const reclaimed = await t.mutation(
      internal.aiBatch.claimAiBatchJobForIngestionInternal,
      {
        jobId,
        remoteStatus: "completed",
        isTerminal: true,
      }
    );
    expect(reclaimed.claimed).toBe(true);
    expect(reclaimed.claimToken).toBeTruthy();

    // Old worker token cannot write outcome or duplicate telemetry.
    const staleWrite = await t.mutation(
      internal.aiBatch.recordAiBatchItemOutcomeInternal,
      {
        itemId: jobItemId,
        status: "completed",
        claimToken: "old-token",
        recordTelemetry: true,
      }
    );
    expect(staleWrite).toEqual({ updated: false });

    const freshWrite = await t.mutation(
      internal.aiBatch.recordAiBatchItemOutcomeInternal,
      {
        itemId: jobItemId,
        status: "completed",
        claimToken: reclaimed.claimToken,
        recordTelemetry: true,
      }
    );
    expect(freshWrite).toEqual({ updated: true });

    // Non-terminal poll must not overwrite terminal status.
    const stalePoll = await t.mutation(
      internal.aiBatch.claimAiBatchJobForIngestionInternal,
      {
        jobId,
        remoteStatus: "in_progress",
        isTerminal: false,
      }
    );
    expect(stalePoll.claimed).toBe(false);
    const jobAfter = await t.run((ctx) => ctx.db.get("aiBatchJobs", jobId));
    expect(jobAfter?.status).toBe("completed");
  });

  test("fails permanent 400 submit and retries failed enqueue cleanly", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const t = convexTest(schema, modules);

    const { itemId } = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:perm400:c1",
        requestBody: { messages: [] },
        contextMeta: { replayId: "perm400", caseId: "c1" },
        estimatedCostUsd: 0.001,
      }
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "bad payload" }), { status: 400 })
    );
    await t.action(internal.aiBatchActions.flushQueuedAiBatchItemsCron, {});

    const failedItem = await t.run((ctx) => ctx.db.get("aiBatchItems", itemId));
    expect(failedItem?.status).toBe("failed");
    expect(failedItem?.error).toContain("HTTP 400");

    // Manual retry with allowRetryFailed resets the item back to queued.
    const retried = await t.mutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:perm400:c1",
        requestBody: { messages: [{ role: "user", content: "retry" }] },
        contextMeta: { replayId: "perm400", caseId: "c1" },
        estimatedCostUsd: 0.001,
        allowRetryFailed: true,
      }
    );
    expect(retried).toEqual({ itemId, created: true });
    const queuedAgain = await t.run((ctx) =>
      ctx.db.get("aiBatchItems", itemId)
    );
    expect(queuedAgain?.status).toBe("queued");
  });

  test("preserves pending job on transient 429 for expired batch results", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const t = convexTest(schema, modules);

    const { jobId, itemId } = await t.run(async (ctx) => {
      const jId = await ctx.db.insert("aiBatchJobs", {
        externalBatchId: "batch_exp_429",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        status: "in_progress",
        ingestionStatus: "pending",
        itemCount: 1,
        estimatedCostUsd: 0.001,
        submittedAt: 1,
        updatedAt: 1,
      });
      const iId = await ctx.db.insert("aiBatchItems", {
        workloadKind: "qualification_replay_eval",
        agentName: "Benchmark Replay Batch",
        model: "openai/gpt-6-luna-pro",
        endpoint: "/v1/chat/completions",
        customId: "replay:exp429:c1",
        status: "submitted",
        batchJobId: jId,
        requestBody: { messages: [] },
        contextMeta: {},
        estimatedCostUsd: 0.001,
        createdAt: 1,
        updatedAt: 1,
      });
      return { jobId: jId, itemId: iId };
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "batch_exp_429", status: "expired" }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "rate limited" }), { status: 429 })
      );

    await t.action(internal.aiBatchActions.pollPendingAiBatchJobsCron, {});
    const state = await t.run(async (ctx) => ({
      job: await ctx.db.get("aiBatchJobs", jobId),
      item: await ctx.db.get("aiBatchItems", itemId),
    }));
    expect(state.item?.status).toBe("submitted");
    expect(state.job?.ingestionStatus).not.toBe("failed");
    expect(state.job?.error).toContain("429");
  });

  test("defers sync fallback when workspace is paused and makes plan apply idempotent", async () => {
    const t = convexTest(schema, modules);
    const { workspaceId } = await seedWorkspace(t, "paused-idemp");
    await t.run(async (ctx) => {
      await ctx.db.patch("workspaces", workspaceId, {
        prospectingWorkflowStatus: "paused",
      });
    });

    const { eventId, runId, keywordId } = await t.run(async (ctx) => {
      const evId = await ctx.db.insert("memoryWorkflowEvents", {
        workspaceId,
        eventType: "qualification_completed",
        status: "processing",
        sourceType: "prospect",
        sourceId: "p-1",
        eventKey: "paused-ev-1",
        occurredAt: 1,
      });
      const rId = await ctx.db.insert("memoryEvaluatorRuns", {
        workspaceId,
        eventId: evId,
        eventKey: "paused-ev-1",
        eventType: "qualification_completed",
        sourceType: "prospect",
        sourceId: "p-1",
        status: "running",
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        promotedMemoryCount: 0,
        suggestedMemoryCount: 0,
        queryPerformanceUpdateCount: 0,
        updatedAt: 1,
      });
      const kwId = await ctx.db.insert("keywords", {
        workspaceId,
        value: "screen recording",
        type: "social_query",
        status: "active",
      });
      return { eventId: evId, runId: rId, keywordId: kwId };
    });

    const fallback = await t.action(
      internal.workflows.memory.processMemoryWorkflowEventSyncFallbackInternal,
      { runId, eventId }
    );
    expect(fallback.status).toBe("ignored");
    const deferredEvent = await t.run((ctx) =>
      ctx.db.get("memoryWorkflowEvents", eventId)
    );
    expect(deferredEvent?.status).toBe("pending");

    // Apply twice on same runId: counter increments once and outcome stays completed.
    const applyArgs = {
      runId,
      eventId,
      workspaceId,
      promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
      drafts: [],
      queryPerformanceUpdates: [
        {
          queryId: String(keywordId),
          canonicalValue: "screen recording",
          canonicalHash: "hash-screen-recording",
          qualifiedCountDelta: 1,
          lastUsedAt: 10,
        },
      ],
      retrievalStats: {
        relevantMemories: 0,
        semanticMatches: 0,
        matchedQueries: 1,
      },
      finalizeRun: true,
    };
    const first = await t.mutation(
      internal.evaluator.applyMemoryEvaluationPlanInternal,
      applyArgs
    );
    const second = await t.mutation(
      internal.evaluator.applyMemoryEvaluationPlanInternal,
      applyArgs
    );
    expect(first.alreadyApplied).toBe(false);
    expect(first.finalStatus).toBe("completed");
    expect(second.alreadyApplied).toBe(true);
    expect(second.finalStatus).toBe("completed");

    const perfRows = await t.run((ctx) =>
      ctx.db
        .query("queryPerformance")
        .withIndex("by_workspace_query_id", (q) =>
          q.eq("workspaceId", workspaceId).eq("queryId", keywordId)
        )
        .collect()
    );
    expect(perfRows).toHaveLength(1);
    expect(perfRows[0].qualifiedCount).toBe(1);
  });
});
