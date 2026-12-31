import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./lib/functionBuilders";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import {
  buildReplayBatchCustomIdPrefix,
  isTerminalBatchStatus,
} from "./lib/aiBatchCore";
import {
  aiBatchIngestionStatusValidator,
  aiBatchItemStatusValidator,
  aiBatchJobStatusValidator,
  aiBatchWorkloadKindValidator,
} from "./validators";

const MAX_QUEUED_ITEMS_SCAN = 200;
const MAX_PENDING_JOBS_SCAN = 25;
const ERROR_MAX_LENGTH = 500;
export const INGESTION_CLAIM_STALE_MS = 10 * 60 * 1000;
export const SUBMISSION_CLAIM_STALE_MS = 15 * 60 * 1000;
const TERMINAL_ITEM_STATUSES = new Set([
  "completed",
  "failed",
  "fallback_sync",
]);

function generateClaimToken(now: number): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 12);
  return `${now}-${random}`;
}

export const enqueueAiBatchItemInternal = internalMutation({
  args: {
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.optional(v.string()),
    workloadKind: aiBatchWorkloadKindValidator,
    agentName: v.string(),
    model: v.string(),
    endpoint: v.literal("/v1/chat/completions"),
    customId: v.string(),
    requestBody: v.any(),
    contextMeta: v.any(),
    estimatedCostUsd: v.number(),
    allowRetryFailed: v.optional(v.boolean()),
  },
  returns: v.object({
    itemId: v.id("aiBatchItems"),
    created: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    const existing = await ctx.db
      .query("aiBatchItems")
      .withIndex("by_custom_id", (q) => q.eq("customId", args.customId))
      .first();
    if (existing) {
      if (args.allowRetryFailed && existing.status === "failed") {
        await ctx.db.patch("aiBatchItems", existing._id, {
          status: "queued",
          batchJobId: undefined,
          requestBody: args.requestBody,
          contextMeta: args.contextMeta,
          estimatedCostUsd: args.estimatedCostUsd,
          actualCostUsd: undefined,
          usage: undefined,
          resultText: undefined,
          error: undefined,
          updatedAt: now,
        });
        return { itemId: existing._id, created: true };
      }
      return { itemId: existing._id, created: false };
    }
    const itemId = await ctx.db.insert("aiBatchItems", {
      workspaceId: args.workspaceId,
      userId: args.userId,
      workloadKind: args.workloadKind,
      agentName: args.agentName,
      model: args.model,
      endpoint: args.endpoint,
      customId: args.customId,
      status: "queued",
      batchJobId: undefined,
      requestBody: args.requestBody,
      contextMeta: args.contextMeta,
      estimatedCostUsd: args.estimatedCostUsd,
      actualCostUsd: undefined,
      usage: undefined,
      resultText: undefined,
      error: undefined,
      createdAt: now,
      updatedAt: now,
    });
    return { itemId, created: true };
  },
});

export const listQueuedAiBatchItemsInternal = internalQuery({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(
      MAX_QUEUED_ITEMS_SCAN,
      Math.max(1, args.limit ?? MAX_QUEUED_ITEMS_SCAN)
    );
    return await ctx.db
      .query("aiBatchItems")
      .withIndex("by_status_model_created_at", (q) => q.eq("status", "queued"))
      .take(limit);
  },
});

/**
 * Atomically claims a specific chunk of queued batch items into `submitting`
 * so overlapping cron and replay-triggered flushes never submit the same item
 * twice, and later chunks stay queued if an earlier chunk hits 402/401.
 */
export const claimAiBatchChunkForSubmitInternal = internalMutation({
  args: {
    itemIds: v.array(v.id("aiBatchItems")),
  },
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    const claimed = [];
    for (const itemId of args.itemIds) {
      const item = await ctx.db.get("aiBatchItems", itemId);
      if (!item || item.status !== "queued") continue;
      await ctx.db.patch("aiBatchItems", item._id, {
        status: "submitting",
        updatedAt: now,
      });
      claimed.push({ ...item, status: "submitting" as const, updatedAt: now });
    }
    return claimed;
  },
});

/**
 * Lists items abandoned in `submitting` longer than SUBMISSION_CLAIM_STALE_MS
 * so the poller can close them without risking a duplicate paid submission.
 */
export const listStaleSubmittingAiBatchItemsInternal = internalQuery({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(
      MAX_PENDING_JOBS_SCAN,
      Math.max(1, args.limit ?? MAX_PENDING_JOBS_SCAN)
    );
    const staleBefore = getCurrentUTCTimestamp() - SUBMISSION_CLAIM_STALE_MS;
    return await ctx.db
      .query("aiBatchItems")
      .withIndex("by_status_updated_at", (q) =>
        q.eq("status", "submitting").lte("updatedAt", staleBefore)
      )
      .take(limit);
  },
});

/**
 * Reverts `submitting` items back to `queued` after an explicit HTTP rejection
 * (such as 402, 429, or 5xx) where OpenRouter definitely did not accept the batch.
 */
export const releaseAiBatchItemsFromSubmitInternal = internalMutation({
  args: {
    itemIds: v.array(v.id("aiBatchItems")),
  },
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    for (const itemId of args.itemIds) {
      const item = await ctx.db.get("aiBatchItems", itemId);
      if (!item || item.status !== "submitting") continue;
      await ctx.db.patch("aiBatchItems", itemId, {
        status: "queued",
        updatedAt: now,
      });
    }
  },
});

export const markAiBatchJobSubmittedInternal = internalMutation({
  args: {
    externalBatchId: v.string(),
    model: v.string(),
    endpoint: v.literal("/v1/chat/completions"),
    status: aiBatchJobStatusValidator,
    itemIds: v.array(v.id("aiBatchItems")),
    estimatedCostUsd: v.number(),
  },
  returns: v.id("aiBatchJobs"),
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    const existing = await ctx.db
      .query("aiBatchJobs")
      .withIndex("by_external_batch_id", (q) =>
        q.eq("externalBatchId", args.externalBatchId)
      )
      .first();
    const jobId =
      existing?._id ??
      (await ctx.db.insert("aiBatchJobs", {
        externalBatchId: args.externalBatchId,
        model: args.model,
        endpoint: args.endpoint,
        status: args.status,
        ingestionStatus: "pending",
        itemCount: args.itemIds.length,
        estimatedCostUsd: args.estimatedCostUsd,
        actualCostUsd: undefined,
        lastWebhookEventId: undefined,
        error: undefined,
        submittedAt: now,
        completedAt: undefined,
        lastPolledAt: now,
        updatedAt: now,
      }));

    for (const itemId of args.itemIds) {
      const item = await ctx.db.get("aiBatchItems", itemId);
      if (!item || (item.status !== "queued" && item.status !== "submitting")) {
        continue;
      }
      await ctx.db.patch("aiBatchItems", itemId, {
        status: "submitted",
        batchJobId: jobId,
        updatedAt: now,
      });
    }
    return jobId;
  },
});

export const listPendingAiBatchJobsInternal = internalQuery({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(
      MAX_PENDING_JOBS_SCAN,
      Math.max(1, args.limit ?? MAX_PENDING_JOBS_SCAN)
    );
    const staleBefore = getCurrentUTCTimestamp() - INGESTION_CLAIM_STALE_MS;
    const [pending, staleIngesting] = await Promise.all([
      ctx.db
        .query("aiBatchJobs")
        .withIndex("by_ingestion_status_updated_at", (q) =>
          q.eq("ingestionStatus", "pending")
        )
        .take(limit),
      ctx.db
        .query("aiBatchJobs")
        .withIndex("by_ingestion_status_updated_at", (q) =>
          q.eq("ingestionStatus", "ingesting").lte("updatedAt", staleBefore)
        )
        .take(limit),
    ]);
    return [...pending, ...staleIngesting]
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(0, limit);
  },
});

/**
 * Bumps `updatedAt` after a transient poll error so a flaky job moves to the
 * back of the polling window instead of starving newer jobs.
 */
export const touchAiBatchJobPollErrorInternal = internalMutation({
  args: {
    jobId: v.id("aiBatchJobs"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get("aiBatchJobs", args.jobId);
    if (!job || job.ingestionStatus === "ingested") return;
    const now = getCurrentUTCTimestamp();
    await ctx.db.patch("aiBatchJobs", args.jobId, {
      error: args.error.slice(0, ERROR_MAX_LENGTH),
      lastPolledAt: now,
      updatedAt: now,
    });
  },
});

export const getAiBatchJobByExternalIdInternal = internalQuery({
  args: {
    externalBatchId: v.string(),
  },
  handler: async (ctx, { externalBatchId }) => {
    return await ctx.db
      .query("aiBatchJobs")
      .withIndex("by_external_batch_id", (q) =>
        q.eq("externalBatchId", externalBatchId)
      )
      .first();
  },
});

export const listAiBatchItemsByJobIdInternal = internalQuery({
  args: {
    batchJobId: v.id("aiBatchJobs"),
  },
  handler: async (ctx, { batchJobId }) => {
    return await ctx.db
      .query("aiBatchItems")
      .withIndex("by_batch_job_id", (q) => q.eq("batchJobId", batchJobId))
      .collect();
  },
});

export const claimAiBatchJobForIngestionInternal = internalMutation({
  args: {
    jobId: v.id("aiBatchJobs"),
    remoteStatus: aiBatchJobStatusValidator,
    isTerminal: v.boolean(),
    webhookEventId: v.optional(v.string()),
    actualCostUsd: v.optional(v.number()),
  },
  returns: v.object({
    claimed: v.boolean(),
    reason: v.union(
      v.literal("claimed"),
      v.literal("missing"),
      v.literal("in_progress"),
      v.literal("duplicate_webhook"),
      v.literal("already_claimed")
    ),
    claimToken: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const job = await ctx.db.get("aiBatchJobs", args.jobId);
    if (!job) {
      return { claimed: false, reason: "missing" as const };
    }
    if (
      args.webhookEventId &&
      job.lastWebhookEventId &&
      job.lastWebhookEventId === args.webhookEventId
    ) {
      return { claimed: false, reason: "duplicate_webhook" as const };
    }
    const now = getCurrentUTCTimestamp();
    if (!args.isTerminal) {
      // Never let an older nonterminal poll overwrite a terminal or claimed row.
      if (
        job.ingestionStatus !== "pending" ||
        isTerminalBatchStatus(job.status)
      ) {
        return { claimed: false, reason: "already_claimed" as const };
      }
      await ctx.db.patch("aiBatchJobs", job._id, {
        status: args.remoteStatus,
        lastPolledAt: now,
        updatedAt: now,
      });
      return { claimed: false, reason: "in_progress" as const };
    }
    const isStaleIngesting =
      job.ingestionStatus === "ingesting" &&
      now - job.updatedAt >= INGESTION_CLAIM_STALE_MS;
    if (job.ingestionStatus !== "pending" && !isStaleIngesting) {
      return { claimed: false, reason: "already_claimed" as const };
    }
    const claimToken = generateClaimToken(now);
    await ctx.db.patch("aiBatchJobs", job._id, {
      status: args.remoteStatus,
      ingestionStatus: "ingesting",
      ingestionClaimToken: claimToken,
      ...(args.webhookEventId
        ? { lastWebhookEventId: args.webhookEventId }
        : {}),
      ...(args.actualCostUsd !== undefined
        ? { actualCostUsd: args.actualCostUsd }
        : {}),
      lastPolledAt: now,
      updatedAt: now,
    });
    return { claimed: true, reason: "claimed" as const, claimToken };
  },
});

export const recordAiBatchItemOutcomeInternal = internalMutation({
  args: {
    itemId: v.id("aiBatchItems"),
    status: aiBatchItemStatusValidator,
    claimToken: v.optional(v.string()),
    modelSelected: v.optional(v.string()),
    providerSelected: v.optional(v.string()),
    actualCostUsd: v.optional(v.number()),
    usage: v.optional(v.any()),
    resultText: v.optional(v.string()),
    contextMetaPatch: v.optional(v.any()),
    error: v.optional(v.string()),
    recordTelemetry: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get("aiBatchItems", args.itemId);
    if (!item) {
      return { updated: false };
    }
    // Skip duplicate writes after another worker already finalized the item.
    if (TERMINAL_ITEM_STATUSES.has(item.status)) {
      return { updated: false };
    }
    if (args.claimToken && item.batchJobId) {
      const job = await ctx.db.get("aiBatchJobs", item.batchJobId);
      if (!job || job.ingestionClaimToken !== args.claimToken) {
        return { updated: false };
      }
    }
    const now = getCurrentUTCTimestamp();
    const nextContextMeta =
      args.contextMetaPatch &&
      typeof item.contextMeta === "object" &&
      item.contextMeta !== null &&
      typeof args.contextMetaPatch === "object" &&
      args.contextMetaPatch !== null
        ? { ...item.contextMeta, ...args.contextMetaPatch }
        : (args.contextMetaPatch ?? item.contextMeta);
    await ctx.db.patch("aiBatchItems", args.itemId, {
      status: args.status,
      actualCostUsd: args.actualCostUsd,
      usage: args.usage,
      resultText: args.resultText,
      contextMeta: nextContextMeta,
      error: args.error?.slice(0, ERROR_MAX_LENGTH),
      updatedAt: now,
    });

    if (args.recordTelemetry) {
      const usageRecord =
        typeof args.usage === "object" && args.usage !== null
          ? (args.usage as Record<string, unknown>)
          : {};
      const cost =
        args.actualCostUsd ??
        (typeof usageRecord.cost === "number" ? usageRecord.cost : undefined);
      await ctx.runMutation(internal.agentTelemetry.insertUsageEvent, {
        agentName: item.agentName,
        workspaceId: item.workspaceId,
        userId: item.userId,
        model: args.modelSelected ?? item.model,
        provider: args.providerSelected ?? "openrouter",
        usage: {
          ...usageRecord,
          ...(cost !== undefined ? { cost } : {}),
        },
        providerMetadata:
          cost !== undefined
            ? { openrouter: { batch: true, usage: { cost } } }
            : { openrouter: { batch: true } },
        errorMessage: args.error?.slice(0, 300),
      });
    }

    return { updated: true };
  },
});

export const finalizeAiBatchJobIngestionInternal = internalMutation({
  args: {
    jobId: v.id("aiBatchJobs"),
    status: aiBatchJobStatusValidator,
    ingestionStatus: aiBatchIngestionStatusValidator,
    claimToken: v.optional(v.string()),
    actualCostUsd: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get("aiBatchJobs", args.jobId);
    if (!job) return;
    if (args.claimToken && job.ingestionClaimToken !== args.claimToken) {
      return;
    }
    const now = getCurrentUTCTimestamp();
    await ctx.db.patch("aiBatchJobs", args.jobId, {
      status: args.status,
      ingestionStatus: args.ingestionStatus,
      ingestionClaimToken: undefined,
      ...(args.actualCostUsd !== undefined
        ? { actualCostUsd: args.actualCostUsd }
        : {}),
      error: args.error?.slice(0, ERROR_MAX_LENGTH),
      completedAt: now,
      updatedAt: now,
    });
  },
});

export const listAiBatchItemsByReplayIdInternal = internalQuery({
  args: {
    replayId: v.string(),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const prefix = buildReplayBatchCustomIdPrefix(args.replayId);
    const numItems = Math.min(500, Math.max(1, args.limit ?? 200));
    const page = await ctx.db
      .query("aiBatchItems")
      .withIndex("by_custom_id", (q) =>
        q.gte("customId", prefix).lt("customId", `${prefix}\uffff`)
      )
      .paginate({ numItems, cursor: args.cursor ?? null });
    return {
      items: page.page.map((row) => ({
        itemId: row._id,
        customId: row.customId,
        status: row.status,
        model: row.model,
        estimatedCostUsd: row.estimatedCostUsd,
        actualCostUsd: row.actualCostUsd,
        usage: row.usage,
        contextMeta: row.contextMeta,
        error: row.error,
      })),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});
