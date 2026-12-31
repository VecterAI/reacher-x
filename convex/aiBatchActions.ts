"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { internalAction } from "./lib/functionBuilders";
import { FAST_MODEL } from "./lib/ai";
import {
  buildOpenRouterBatchPayload,
  buildStructuredChatCompletionBody,
  chunkBatchItemsByBudget,
  DEFAULT_OPENROUTER_BATCH_MAX_ESTIMATE_USD,
  estimateBatchRequestCostUsd,
  extractBatchItemContentAndUsage,
  isTerminalBatchStatus,
  type OpenRouterBatchResultRow,
} from "./lib/aiBatchCore";
import {
  getOpenRouterBatch,
  getOpenRouterBatchResults,
  OpenRouterBatchApiError,
  submitOpenRouterBatch,
} from "./lib/aiBatchClient";
import {
  buildEnrichmentDistillationPrompt,
  buildQualificationBatchDistillationPrompt,
  getDistilledMemoryJsonSchema,
  parseDistilledMemoryOutput,
} from "./lib/learningCore";
import {
  finalizeQualificationFromModelObject,
  parseQualificationModelOutput,
  type QualificationCoreParams,
} from "./lib/qualificationCore";
import { MEMORY_EVALUATOR_PROMPT_VERSION } from "./lib/memoryEvaluatorCore";
import { evaluateWorkspaceMemoryCompliance } from "./lib/workspaceMemoryCompliance";
import { isRecord } from "./lib/typeGuards";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS = 5;
const TERMINAL_ITEM_STATUSES = new Set([
  "completed",
  "failed",
  "fallback_sync",
]);

function isMemoryWorkload(workloadKind: Doc<"aiBatchItems">["workloadKind"]) {
  return (
    workloadKind === "memory_qualification_batch" ||
    workloadKind === "memory_enrichment"
  );
}

class MemoryFinalizeAfterApplyError extends Error {
  constructor(cause: unknown) {
    super(
      cause instanceof Error
        ? `Memory plan applied but finalization failed: ${cause.message}`
        : "Memory plan applied but finalization failed"
    );
    this.name = "MemoryFinalizeAfterApplyError";
  }
}

function getMaxEstimateUsd(): number {
  const raw = process.env.OPENROUTER_BATCH_MAX_ESTIMATE_USD?.trim();
  if (!raw) return DEFAULT_OPENROUTER_BATCH_MAX_ESTIMATE_USD;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_OPENROUTER_BATCH_MAX_ESTIMATE_USD;
}

function getBatchCallbackUrl(): string | undefined {
  const explicit = process.env.OPENROUTER_BATCH_CALLBACK_URL?.trim();
  if (explicit) return explicit;
  const webhookSecret = process.env.OPENROUTER_BATCH_WEBHOOK_SECRET?.trim();
  const siteUrl = process.env.CONVEX_SITE_URL?.trim();
  if (!webhookSecret || !siteUrl) return undefined;
  return `${siteUrl.replace(/\/$/, "")}/openrouter/batch-webhook`;
}

/**
 * Prepares a steady-state qualification batch or enrichment memory event and
 * queues it for the next OpenRouter Batch API submission.
 */
export const enqueueMemoryDistillationBatchInternal = internalAction({
  args: {
    runId: v.id("memoryEvaluatorRuns"),
    eventId: v.id("memoryWorkflowEvents"),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    workspaceId: v.id("workspaces"),
    workloadKind: v.union(
      v.literal("memory_qualification_batch"),
      v.literal("memory_enrichment")
    ),
  },
  returns: v.object({
    queued: v.boolean(),
    ignored: v.optional(v.boolean()),
    itemId: v.optional(v.id("aiBatchItems")),
    error: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    queued: boolean;
    ignored?: boolean;
    itemId?: Id<"aiBatchItems">;
    error?: string;
  }> => {
    const model = FAST_MODEL;
    const jsonSchema = getDistilledMemoryJsonSchema();

    if (args.workloadKind === "memory_qualification_batch") {
      const eventIds =
        args.batchEventIds && args.batchEventIds.length > 0
          ? args.batchEventIds
          : [args.eventId];
      const prepared = await ctx.runAction(
        internal.evaluator.prepareQualificationBatchMemoryDistillationInternal,
        { eventIds }
      );
      if (prepared.status === "ignored") {
        await ctx.runMutation(
          internal.evaluator.finalizeMemoryEvaluatorRunInternal,
          {
            runId: args.runId,
            eventId: args.eventId,
            batchEventIds: args.batchEventIds,
            status: "ignored",
            promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
            model,
            summary: prepared.summary,
            ignoredReason: prepared.ignoredReason,
            retrievalStats: prepared.retrievalStats,
            promotedMemoryIds: [],
            suggestionIds: [],
            promotedMemoryCount: 0,
            suggestedMemoryCount: 0,
            queryPerformanceUpdateCount: 0,
          }
        );
        return { queued: false, ignored: true };
      }

      const { system, prompt } = buildQualificationBatchDistillationPrompt(
        prepared.promptArgs
      );
      const requestBody = buildStructuredChatCompletionBody({
        system,
        prompt,
        jsonSchema,
        temperature: 0.2,
        maxTokens: 2048,
      });
      const estimatedCostUsd = estimateBatchRequestCostUsd({
        model,
        messages: requestBody.messages,
        maxTokens: requestBody.max_tokens,
      });
      const customId = `mem-qual-batch:${String(args.runId)}`;
      const enqueued = await ctx.runMutation(
        internal.aiBatch.enqueueAiBatchItemInternal,
        {
          workspaceId: args.workspaceId,
          userId: prepared.userId,
          workloadKind: "memory_qualification_batch",
          agentName: "Memory Evaluator",
          model,
          endpoint: "/v1/chat/completions",
          customId,
          requestBody,
          contextMeta: {
            runId: String(args.runId),
            eventId: String(args.eventId),
            batchEventIds: (args.batchEventIds ?? [args.eventId]).map(String),
            source: "qualification",
            relatedQueries: prepared.relatedQueries,
            queryPerformanceUpdates: prepared.queryPerformanceUpdates,
            retrievalStats: prepared.retrievalStats,
            validEventCount: prepared.promptArgs.totalChecked,
          },
          estimatedCostUsd,
        }
      );
      return { queued: true, itemId: enqueued.itemId };
    }

    const prepared = await ctx.runAction(
      internal.evaluator.prepareEnrichmentMemoryDistillationInternal,
      { eventId: args.eventId }
    );
    if (prepared.status === "ignored") {
      await ctx.runMutation(
        internal.evaluator.finalizeMemoryEvaluatorRunInternal,
        {
          runId: args.runId,
          eventId: args.eventId,
          status: "ignored",
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          model,
          summary: prepared.summary,
          ignoredReason: prepared.ignoredReason,
          retrievalStats: prepared.retrievalStats,
          promotedMemoryIds: [],
          suggestionIds: [],
          promotedMemoryCount: 0,
          suggestedMemoryCount: 0,
          queryPerformanceUpdateCount: 0,
        }
      );
      return { queued: false, ignored: true };
    }

    const { system, prompt } = buildEnrichmentDistillationPrompt(
      prepared.promptArgs
    );
    const requestBody = buildStructuredChatCompletionBody({
      system,
      prompt,
      jsonSchema,
      temperature: 0.2,
      maxTokens: 2048,
    });
    const estimatedCostUsd = estimateBatchRequestCostUsd({
      model,
      messages: requestBody.messages,
      maxTokens: requestBody.max_tokens,
    });
    const customId = `mem-enrich:${String(args.runId)}`;
    const enqueued = await ctx.runMutation(
      internal.aiBatch.enqueueAiBatchItemInternal,
      {
        workspaceId: args.workspaceId,
        userId: prepared.userId,
        workloadKind: "memory_enrichment",
        agentName: "Memory Evaluator",
        model,
        endpoint: "/v1/chat/completions",
        customId,
        requestBody,
        contextMeta: {
          runId: String(args.runId),
          eventId: String(args.eventId),
          prospectId: prepared.prospectId,
          source: "enrichment",
          relatedQueries: prepared.relatedQueries,
          queryPerformanceUpdates: [],
          retrievalStats: prepared.retrievalStats,
        },
        estimatedCostUsd,
      }
    );
    return { queued: true, itemId: enqueued.itemId };
  },
});

export const flushQueuedAiBatchItemsCron = internalAction({
  args: {},
  handler: async (
    ctx
  ): Promise<{
    submittedBatches: number;
    submittedItems: number;
    creditPaused: boolean;
  }> => {
    const queuedItems: Doc<"aiBatchItems">[] = await ctx.runMutation(
      internal.aiBatch.claimQueuedAiBatchItemsForSubmitInternal,
      {}
    );
    if (queuedItems.length === 0) {
      return { submittedBatches: 0, submittedItems: 0, creditPaused: false };
    }

    const groups = new Map<string, Doc<"aiBatchItems">[]>();
    for (const item of queuedItems) {
      const key = `${item.model}::${item.endpoint}`;
      const existing = groups.get(key);
      if (existing) {
        existing.push(item);
      } else {
        groups.set(key, [item]);
      }
    }

    const maxEstimatedCostUsd = getMaxEstimateUsd();
    const callbackUrl = getBatchCallbackUrl();
    let submittedBatches = 0;
    let submittedItems = 0;
    let creditPaused = false;
    let overBudgetFallbackCount = 0;
    const remainingToRelease: Id<"aiBatchItems">[] = [];

    for (const groupItems of groups.values()) {
      const { chunks, skippedOverBudget } = chunkBatchItemsByBudget({
        items: groupItems,
        maxEstimatedCostUsd,
      });

      for (const skipped of skippedOverBudget) {
        const reason = `Estimated cost $${skipped.estimatedCostUsd} exceeds per-batch cap $${maxEstimatedCostUsd}`;
        if (isMemoryWorkload(skipped.workloadKind)) {
          const allowFallback =
            overBudgetFallbackCount < MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS;
          if (allowFallback) overBudgetFallbackCount += 1;
          await triggerMemorySyncFallback(ctx, skipped, reason, allowFallback);
        } else {
          await ctx.runMutation(
            internal.aiBatch.recordAiBatchItemOutcomeInternal,
            {
              itemId: skipped._id,
              status: "failed",
              error: reason,
            }
          );
        }
      }

      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
        const chunk = chunks[chunkIndex];
        if (creditPaused) {
          remainingToRelease.push(...chunk.map((item) => item._id));
          continue;
        }
        const model = chunk[0].model;
        const endpoint = chunk[0].endpoint;
        const estimatedCostUsd = chunk.reduce(
          (sum, item) => sum + item.estimatedCostUsd,
          0
        );
        const payload = buildOpenRouterBatchPayload({
          endpoint,
          model,
          callbackUrl,
          requests: chunk.map((item) => ({
            custom_id: item.customId,
            body: isRecord(item.requestBody) ? item.requestBody : {},
          })),
        });

        try {
          const created = await submitOpenRouterBatch(payload);
          await ctx.runMutation(
            internal.aiBatch.markAiBatchJobSubmittedInternal,
            {
              externalBatchId: created.id,
              model,
              endpoint,
              status: created.status,
              itemIds: chunk.map((item) => item._id),
              estimatedCostUsd,
            }
          );
          submittedBatches += 1;
          submittedItems += chunk.length;
        } catch (error) {
          if (error instanceof OpenRouterBatchApiError) {
            await ctx.runMutation(
              internal.aiBatch.releaseAiBatchItemsFromSubmitInternal,
              {
                itemIds: chunk.map((item) => item._id),
              }
            );
            if (error.isInsufficientCredits) {
              console.warn(
                "[AIBatch] OpenRouter returned 402; leaving remaining items queued",
                {
                  model,
                  chunkSize: chunk.length,
                  estimatedCostUsd,
                }
              );
              creditPaused = true;
              continue;
            }
            console.error("[AIBatch] Failed to submit batch chunk", {
              model,
              chunkSize: chunk.length,
              status: error.status,
              error: error.message,
            });
            continue;
          }
          // Network/timeout/parse failure: OpenRouter may have accepted the batch.
          // Do not re-queue or run sync fallback automatically to avoid double spend.
          const message =
            error instanceof Error
              ? `Batch submit outcome unknown (${error.message}); check OpenRouter dashboard before retrying`
              : "Batch submit outcome unknown; check OpenRouter dashboard before retrying";
          console.error("[AIBatch] Ambiguous batch submit failure", {
            model,
            chunkSize: chunk.length,
            error: message,
          });
          for (const item of chunk) {
            if (isMemoryWorkload(item.workloadKind)) {
              await triggerMemorySyncFallback(ctx, item, message, false);
            } else {
              await ctx.runMutation(
                internal.aiBatch.recordAiBatchItemOutcomeInternal,
                {
                  itemId: item._id,
                  status: "failed",
                  error: message,
                }
              );
            }
          }
        }
      }
    }

    if (remainingToRelease.length > 0) {
      await ctx.runMutation(
        internal.aiBatch.releaseAiBatchItemsFromSubmitInternal,
        {
          itemIds: remainingToRelease,
        }
      );
    }

    return { submittedBatches, submittedItems, creditPaused };
  },
});

async function triggerMemorySyncFallback(
  ctx: ActionCtx,
  item: Doc<"aiBatchItems">,
  reason: string,
  allowSyncFallback: boolean
): Promise<void> {
  const meta = isRecord(item.contextMeta) ? item.contextMeta : {};
  const runId =
    typeof meta.runId === "string"
      ? (meta.runId as Id<"memoryEvaluatorRuns">)
      : undefined;
  const eventId =
    typeof meta.eventId === "string"
      ? (meta.eventId as Id<"memoryWorkflowEvents">)
      : undefined;
  const batchEventIds = Array.isArray(meta.batchEventIds)
    ? meta.batchEventIds.filter(
        (value): value is Id<"memoryWorkflowEvents"> =>
          typeof value === "string"
      )
    : undefined;

  if (!eventId || !runId) {
    return;
  }

  if (allowSyncFallback) {
    await ctx.runMutation(internal.aiBatch.recordAiBatchItemOutcomeInternal, {
      itemId: item._id,
      status: "fallback_sync",
      error: reason,
    });
    await ctx.runAction(
      internal.workflows.memory.processMemoryWorkflowEventSyncFallbackInternal,
      {
        runId,
        eventId,
        batchEventIds,
      }
    );
    return;
  }

  await ctx.runMutation(internal.aiBatch.recordAiBatchItemOutcomeInternal, {
    itemId: item._id,
    status: "failed",
    error: reason,
  });
  await ctx.runMutation(internal.evaluator.finalizeMemoryEvaluatorRunInternal, {
    runId,
    eventId,
    batchEventIds,
    status: "failed",
    error: reason,
  });
}

async function applyCompletedMemoryBatchItem(
  ctx: ActionCtx,
  item: Doc<"aiBatchItems">,
  rawText: string,
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheReadTokens?: number;
    cost?: number;
  },
  modelSelected: string | undefined,
  providerSelected: string | undefined
): Promise<void> {
  const meta = isRecord(item.contextMeta) ? item.contextMeta : {};
  const runId =
    typeof meta.runId === "string"
      ? (meta.runId as Id<"memoryEvaluatorRuns">)
      : undefined;
  const eventId =
    typeof meta.eventId === "string"
      ? (meta.eventId as Id<"memoryWorkflowEvents">)
      : undefined;
  const batchEventIds = Array.isArray(meta.batchEventIds)
    ? meta.batchEventIds.filter(
        (value): value is Id<"memoryWorkflowEvents"> =>
          typeof value === "string"
      )
    : undefined;
  const source: "qualification" | "enrichment" =
    meta.source === "enrichment" ? "enrichment" : "qualification";
  const isBatch =
    source === "qualification" &&
    batchEventIds !== undefined &&
    batchEventIds.length > 1;
  const relatedQueries = Array.isArray(meta.relatedQueries)
    ? meta.relatedQueries.filter((v): v is string => typeof v === "string")
    : [];
  const queryPerformanceUpdates = Array.isArray(meta.queryPerformanceUpdates)
    ? (meta.queryPerformanceUpdates as Array<{
        queryId: string;
        canonicalValue: string;
        canonicalHash: string;
        activatedQueryCandidateId?: string;
        qualifiedCountDelta?: number;
        replyCountDelta?: number;
        convertedCountDelta?: number;
        lastUsedAt?: number;
      }>)
    : [];
  const retrievalStats = isRecord(meta.retrievalStats)
    ? {
        relevantMemories:
          typeof meta.retrievalStats.relevantMemories === "number"
            ? meta.retrievalStats.relevantMemories
            : 0,
        semanticMatches:
          typeof meta.retrievalStats.semanticMatches === "number"
            ? meta.retrievalStats.semanticMatches
            : 0,
        matchedQueries:
          typeof meta.retrievalStats.matchedQueries === "number"
            ? meta.retrievalStats.matchedQueries
            : 0,
      }
    : { relevantMemories: 0, semanticMatches: 0, matchedQueries: 0 };

  if (!runId || !eventId || !item.workspaceId) {
    throw new Error(
      "Memory batch item is missing run/event/workspace metadata"
    );
  }

  const drafts = parseDistilledMemoryOutput(rawText);
  const summary = isBatch
    ? `Qualification batch evaluator (batch API) distilled ${drafts.length} reusable lesson(s) from ${String(meta.validEventCount ?? batchEventIds.length)} prospect(s).`
    : `Memory evaluator (batch API) distilled ${drafts.length} reusable lesson(s).`;
  const applied = await ctx.runMutation(
    internal.evaluator.applyMemoryEvaluationPlanInternal,
    {
      runId,
      eventId,
      workspaceId: item.workspaceId,
      promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
      model: modelSelected ?? item.model,
      summary,
      drafts: drafts.map((draft) => ({
        source,
        category: draft.category,
        title: draft.title,
        summary: draft.summary,
        confidence: draft.confidence,
        impactScore: draft.impactScore ?? 0.5,
        prospectId:
          !isBatch && typeof meta.prospectId === "string"
            ? meta.prospectId
            : undefined,
        signals: draft.signals ?? [],
        evidence: draft.evidence ?? [],
        relatedQueries: draft.relatedQueries ?? relatedQueries,
        narrative: draft.narrative ?? draft.summary,
      })),
      queryPerformanceUpdates,
      retrievalStats,
      telemetryRequest: {
        batchItemId: String(item._id),
        customId: item.customId,
        batchSize: isBatch ? batchEventIds.length : 1,
      },
      telemetryResponse: {
        draftCount: drafts.length,
        titles: drafts.map((draft) => draft.title),
      },
      telemetryProviderMetadata: {
        openrouter: {
          batch: true,
          provider: providerSelected,
          usage,
        },
      },
      telemetryUsage: usage,
      isBatch,
      batchEventIds: isBatch ? batchEventIds : undefined,
    }
  );

  try {
    await ctx.runMutation(
      internal.evaluator.finalizeMemoryEvaluatorRunInternal,
      {
        runId,
        eventId,
        batchEventIds: isBatch ? batchEventIds : undefined,
        status: applied.skipped ? "ignored" : "completed",
        ignoredReason: applied.skipped
          ? "Source prospect(s) were removed during batch evaluation."
          : undefined,
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        model: modelSelected ?? item.model,
        summary,
        promotedMemoryIds: applied.promotedMemoryIds,
        suggestionIds: applied.suggestionIds,
        promotedMemoryCount: applied.promotedMemoryCount,
        suggestedMemoryCount: applied.suggestedMemoryCount,
        queryPerformanceUpdateCount: applied.queryPerformanceUpdateCount,
        retrievalStats,
      }
    );
  } catch (error) {
    throw new MemoryFinalizeAfterApplyError(error);
  }
}

async function syncAndIngestBatchJob(
  ctx: ActionCtx,
  job: Doc<"aiBatchJobs">,
  webhookEventId?: string
): Promise<{ status: string; ingestedItems: number; failedItems: number }> {
  if (
    webhookEventId &&
    job.lastWebhookEventId &&
    job.lastWebhookEventId === webhookEventId
  ) {
    return { status: "duplicate_webhook", ingestedItems: 0, failedItems: 0 };
  }
  if (job.ingestionStatus === "ingested") {
    return { status: "already_ingested", ingestedItems: 0, failedItems: 0 };
  }
  const remote = await getOpenRouterBatch(job.externalBatchId);
  const isTerminal = isTerminalBatchStatus(remote.status);
  const claim = await ctx.runMutation(
    internal.aiBatch.claimAiBatchJobForIngestionInternal,
    {
      jobId: job._id,
      remoteStatus: remote.status,
      isTerminal,
      webhookEventId,
      actualCostUsd: remote.usage?.cost,
    }
  );

  if (!claim.claimed) {
    return { status: claim.reason, ingestedItems: 0, failedItems: 0 };
  }

  const items: Doc<"aiBatchItems">[] = await ctx.runQuery(
    internal.aiBatch.listAiBatchItemsByJobIdInternal,
    { batchJobId: job._id }
  );

  // OpenRouter can return successful, billable results even for expired or
  // cancelled batches, so read available rows before failing missing items.
  let rows: OpenRouterBatchResultRow[] = [];
  if (Array.isArray(remote.results)) {
    rows = remote.results;
  } else {
    try {
      rows = await getOpenRouterBatchResults(job.externalBatchId);
    } catch (error) {
      if (remote.status === "completed") {
        throw error;
      }
      console.warn("[AIBatch] No retrievable results for non-completed batch", {
        externalBatchId: job.externalBatchId,
        status: remote.status,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const rowByCustomId = new Map<string, OpenRouterBatchResultRow>();
  for (const row of rows) {
    rowByCustomId.set(row.custom_id, row);
  }

  const completedCount = rows.filter((row) => !row.error).length;
  const allocatedBatchCost =
    remote.usage?.cost !== undefined && completedCount > 0
      ? remote.usage.cost / completedCount
      : undefined;

  const fallbackErrorMessage =
    remote.status === "completed"
      ? "Batch completed without a result entry for this item"
      : typeof remote.error === "string"
        ? remote.error
        : (remote.error?.message ?? `Batch ended with status ${remote.status}`);

  let ingestedItems = 0;
  let failedItems = 0;
  let syncFallbackCount = 0;

  for (const item of items) {
    // Skip items already finalized by an earlier ingestion attempt (e.g.
    // after reclaiming a stale `ingesting` claim).
    if (TERMINAL_ITEM_STATUSES.has(item.status)) {
      continue;
    }
    const row = rowByCustomId.get(item.customId);
    const isMemory = isMemoryWorkload(item.workloadKind);

    if (!row) {
      if (isMemory) {
        const allowFallback =
          syncFallbackCount < MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS;
        if (allowFallback) syncFallbackCount += 1;
        await triggerMemorySyncFallback(
          ctx,
          item,
          fallbackErrorMessage,
          allowFallback
        );
      } else {
        await ctx.runMutation(
          internal.aiBatch.recordAiBatchItemOutcomeInternal,
          {
            itemId: item._id,
            status: "failed",
            error: fallbackErrorMessage,
          }
        );
      }
      failedItems += 1;
      continue;
    }

    const extracted = extractBatchItemContentAndUsage(row);
    if (!extracted.ok) {
      if (isMemory) {
        const allowFallback =
          syncFallbackCount < MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS;
        if (allowFallback) syncFallbackCount += 1;
        await triggerMemorySyncFallback(
          ctx,
          item,
          extracted.error,
          allowFallback
        );
      } else {
        await ctx.runMutation(
          internal.aiBatch.recordAiBatchItemOutcomeInternal,
          {
            itemId: item._id,
            status: "failed",
            error: extracted.error,
            recordTelemetry: true,
          }
        );
      }
      failedItems += 1;
      continue;
    }

    const resolvedCost = extracted.usage.cost ?? allocatedBatchCost;
    const usageWithCost = {
      ...extracted.usage,
      ...(resolvedCost !== undefined ? { cost: resolvedCost } : {}),
    };

    try {
      let contextMetaPatch: Record<string, unknown> | undefined;
      if (isMemory) {
        await applyCompletedMemoryBatchItem(
          ctx,
          item,
          extracted.text,
          usageWithCost,
          extracted.model,
          extracted.provider
        );
      } else if (item.workloadKind === "qualification_replay_eval") {
        const parsed = parseQualificationModelOutput(extracted.text);
        const meta = isRecord(item.contextMeta) ? item.contextMeta : {};
        const replayInput = isRecord(meta.replayInput)
          ? meta.replayInput
          : null;
        const candidates = Array.isArray(meta.candidates)
          ? (meta.candidates as Parameters<
              typeof finalizeQualificationFromModelObject
            >[0]["candidates"])
          : [];
        if (replayInput) {
          const complianceInstructions = Array.isArray(
            replayInput.complianceInstructions
          )
            ? replayInput.complianceInstructions.filter(
                (line): line is string =>
                  typeof line === "string" && line.trim().length > 0
              )
            : [];
          if (complianceInstructions.length > 0) {
            const compliance = await evaluateWorkspaceMemoryCompliance({
              instructions: complianceInstructions,
              taskContext:
                typeof meta.complianceTaskContext === "string"
                  ? meta.complianceTaskContext
                  : "",
              candidate: JSON.stringify(parsed),
            });
            if (!compliance.compliant) {
              throw new Error(
                `Replay output violated workspace compliance instructions: ${compliance.violations.join("; ")}`
              );
            }
          }
          const evaluationNow =
            typeof meta.evaluationNow === "number"
              ? meta.evaluationNow
              : typeof replayInput.now === "number"
                ? replayInput.now
                : getCurrentUTCTimestamp();
          const scored = finalizeQualificationFromModelObject({
            params: replayInput as unknown as QualificationCoreParams,
            candidates,
            object: parsed,
            now: evaluationNow,
          });
          contextMetaPatch = {
            result: {
              caseId: meta.caseId,
              qualified: scored.qualified,
              score: scored.score,
              reasoning: scored.reasoning,
            },
          };
        }
      }

      await ctx.runMutation(internal.aiBatch.recordAiBatchItemOutcomeInternal, {
        itemId: item._id,
        status: "completed",
        modelSelected: extracted.model,
        providerSelected: extracted.provider,
        actualCostUsd: resolvedCost,
        usage: usageWithCost,
        resultText: extracted.text,
        contextMetaPatch,
        recordTelemetry: !isMemory,
      });
      ingestedItems += 1;
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Failed to ingest batch item";
      if (error instanceof MemoryFinalizeAfterApplyError) {
        // The memory plan already committed; never re-run sync fallback.
        await ctx.runMutation(
          internal.aiBatch.recordAiBatchItemOutcomeInternal,
          {
            itemId: item._id,
            status: "failed",
            actualCostUsd: resolvedCost,
            usage: usageWithCost,
            resultText: extracted.text,
            error: msg,
          }
        );
      } else if (isMemory) {
        const allowFallback =
          syncFallbackCount < MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS;
        if (allowFallback) syncFallbackCount += 1;
        await triggerMemorySyncFallback(ctx, item, msg, allowFallback);
      } else {
        await ctx.runMutation(
          internal.aiBatch.recordAiBatchItemOutcomeInternal,
          {
            itemId: item._id,
            status: "failed",
            actualCostUsd: resolvedCost,
            usage: usageWithCost,
            resultText: extracted.text,
            error: msg,
            recordTelemetry: true,
          }
        );
      }
      failedItems += 1;
    }
  }

  await ctx.runMutation(internal.aiBatch.finalizeAiBatchJobIngestionInternal, {
    jobId: job._id,
    status: remote.status,
    ingestionStatus: remote.status === "completed" ? "ingested" : "failed",
    actualCostUsd: remote.usage?.cost,
    error: remote.status === "completed" ? undefined : fallbackErrorMessage,
  });
  return {
    status: remote.status === "completed" ? "ingested" : remote.status,
    ingestedItems,
    failedItems,
  };
}

export const pollPendingAiBatchJobsCron = internalAction({
  args: {},
  handler: async (
    ctx
  ): Promise<{
    polledJobs: number;
    ingestedItems: number;
    failedItems: number;
  }> => {
    const jobs: Doc<"aiBatchJobs">[] = await ctx.runQuery(
      internal.aiBatch.listPendingAiBatchJobsInternal,
      {}
    );
    if (jobs.length === 0) {
      return { polledJobs: 0, ingestedItems: 0, failedItems: 0 };
    }
    let ingestedItems = 0;
    let failedItems = 0;
    for (const job of jobs) {
      try {
        const result = await syncAndIngestBatchJob(ctx, job);
        ingestedItems += result.ingestedItems;
        failedItems += result.failedItems;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (
          error instanceof OpenRouterBatchApiError &&
          (error.status === 404 || error.status === 410)
        ) {
          console.error(
            "[AIBatch] Batch permanently unavailable; finalizing as failed",
            {
              externalBatchId: job.externalBatchId,
              status: error.status,
              error: message,
            }
          );
          const items: Doc<"aiBatchItems">[] = await ctx.runQuery(
            internal.aiBatch.listAiBatchItemsByJobIdInternal,
            { batchJobId: job._id }
          );
          let syncFallbackCount = 0;
          for (const item of items) {
            if (TERMINAL_ITEM_STATUSES.has(item.status)) continue;
            if (isMemoryWorkload(item.workloadKind)) {
              const allowFallback =
                syncFallbackCount < MAX_MEMORY_BATCH_SYNC_FALLBACK_ITEMS;
              if (allowFallback) syncFallbackCount += 1;
              await triggerMemorySyncFallback(
                ctx,
                item,
                message,
                allowFallback
              );
            } else {
              await ctx.runMutation(
                internal.aiBatch.recordAiBatchItemOutcomeInternal,
                {
                  itemId: item._id,
                  status: "failed",
                  error: message,
                }
              );
            }
            failedItems += 1;
          }
          await ctx.runMutation(
            internal.aiBatch.finalizeAiBatchJobIngestionInternal,
            {
              jobId: job._id,
              status: error.status === 410 ? "expired" : "failed",
              ingestionStatus: "failed",
              error: message,
            }
          );
          continue;
        }
        await ctx.runMutation(
          internal.aiBatch.touchAiBatchJobPollErrorInternal,
          {
            jobId: job._id,
            error: message,
          }
        );
        console.error("[AIBatch] Failed to poll batch job", {
          externalBatchId: job.externalBatchId,
          error: message,
        });
      }
    }
    return { polledJobs: jobs.length, ingestedItems, failedItems };
  },
});

export const handleBatchTerminalWebhookInternal = internalAction({
  args: {
    externalBatchId: v.string(),
    webhookEventId: v.optional(v.string()),
    eventType: v.string(),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    status: string;
    ingestedItems: number;
    failedItems: number;
  }> => {
    const job: Doc<"aiBatchJobs"> | null = await ctx.runQuery(
      internal.aiBatch.getAiBatchJobByExternalIdInternal,
      { externalBatchId: args.externalBatchId }
    );
    if (!job) {
      return { status: "unknown_batch", ingestedItems: 0, failedItems: 0 };
    }
    return await syncAndIngestBatchJob(ctx, job, args.webhookEventId);
  },
});
