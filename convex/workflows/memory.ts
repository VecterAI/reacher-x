import { v } from "convex/values";
import { vOnCompleteArgs, type WorkId } from "@convex-dev/workpool";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { internalAction, internalMutation } from "../lib/functionBuilders";
import { memoryEvaluationPool } from "../lib/memoryEvaluationPool";
import { retryOccMutation } from "../lib/prospectPersistenceHelpers";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import { TENANT_JOB_PRIORITY } from "../lib/tenantSchedulerCore";
import { enqueueTenantJobWithRetry } from "../lib/tenantSchedulerEnqueue";
import { completeTenantJob } from "../lib/tenantSchedulerHelpers";
import {
  isMemoryEvaluationLegacyWorkStale,
  isPriorityMemoryEvaluationEvent,
  MEMORY_EVALUATION_BATCH_SCAN_LIMIT,
  MEMORY_EVALUATION_PRIORITY_SCAN_LIMIT,
  selectMemoryEvaluationWork,
  type MemoryEvaluationWorkSelection,
} from "../lib/memoryEvaluationQueueCore";
import { ensureMemoryEvaluationFlushScheduled } from "../lib/memoryCore";
import { isWorkspaceAutomationActive } from "../lib/workspaceSystem";
import { FAST_MODEL } from "../lib/ai";
import { resolveWorkspaceAiExecutionLane } from "../lib/aiBatchCore";

type MemoryEvaluationEnqueueReason =
  | "missing_event"
  | "no_pending"
  | "buffered"
  | "queued"
  | "running"
  | "workspace_paused";

type MemoryEvaluationEnqueueResult =
  | { enqueued: true; workId: string }
  | { enqueued: false; reason: MemoryEvaluationEnqueueReason };

type MemoryEvaluationProcessResult =
  | {
      status: "completed" | "ignored";
      runId: Id<"memoryEvaluatorRuns">;
    }
  | {
      status: "failed";
      runId: Id<"memoryEvaluatorRuns">;
      error: string;
    }
  | {
      status: "skipped";
      reason: string;
      error?: string;
    };

type MemoryEvaluationQueueRunResult =
  | MemoryEvaluationProcessResult
  | { status: "idle" };

async function getWorkspaceQueueRow(
  ctx: Pick<MutationCtx, "db">,
  workspaceId: Id<"workspaces">
) {
  return await ctx.db
    .query("memoryEvaluationWorkspaceQueues")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId))
    .first();
}

async function getNextPendingMemoryEvaluationWork(
  ctx: Pick<MutationCtx, "db">,
  args: {
    workspaceId: Id<"workspaces">;
    workspace: Doc<"workspaces">;
    now: number;
    forceFlush?: boolean;
    forceFlushBefore?: number;
  }
): Promise<MemoryEvaluationWorkSelection<Doc<"memoryWorkflowEvents">>> {
  const recentStyleEvents = await ctx.db
    .query("memoryWorkflowEvents")
    .withIndex("by_workspace_event_type_occurred_at", (q) =>
      q
        .eq("workspaceId", args.workspaceId)
        .eq("eventType", "style_content_backfill_completed")
    )
    .order("desc")
    .take(MEMORY_EVALUATION_PRIORITY_SCAN_LIMIT);
  const priorityRepairEvent =
    recentStyleEvents.find(isPriorityMemoryEvaluationEvent) ?? null;

  const pendingEvents = await ctx.db
    .query("memoryWorkflowEvents")
    .withIndex("by_workspace_status_occurred_at", (q) =>
      q.eq("workspaceId", args.workspaceId).eq("status", "pending")
    )
    .take(MEMORY_EVALUATION_BATCH_SCAN_LIMIT);

  return selectMemoryEvaluationWork({
    pendingEvents,
    priorityRepairEvent,
    workspace: args.workspace,
    now: args.now,
    forceFlush: args.forceFlush,
    forceFlushBefore: args.forceFlushBefore,
  });
}

function getQueueActiveEventIds(
  queue: Doc<"memoryEvaluationWorkspaceQueues">
): Id<"memoryWorkflowEvents">[] {
  if (queue.activeEventIds && queue.activeEventIds.length > 0) {
    return queue.activeEventIds;
  }
  return queue.activeEventId ? [queue.activeEventId] : [];
}

async function getMemoryEvaluationQueueWorkState(
  ctx: Pick<MutationCtx, "db">,
  queue: Doc<"memoryEvaluationWorkspaceQueues">,
  now: number
): Promise<"active" | "stale" | "unattached"> {
  if (!queue.workId) {
    return queue.status === "running" ? "stale" : "unattached";
  }

  if (queue.status === "idle") {
    return "stale";
  }

  const tenantJobId = ctx.db.normalizeId("tenantJobs", queue.workId);
  if (tenantJobId) {
    const tenantJob = await ctx.db.get("tenantJobs", tenantJobId);
    return tenantJob?.status === "queued" || tenantJob?.status === "running"
      ? "active"
      : "stale";
  }

  return isMemoryEvaluationLegacyWorkStale({
    queueUpdatedAt: queue.updatedAt,
    now,
  })
    ? "stale"
    : "active";
}

async function recoverStaleMemoryEvaluationQueue(
  ctx: MutationCtx,
  queue: Doc<"memoryEvaluationWorkspaceQueues">,
  now: number,
  enqueueToken: number
) {
  if (queue.workId && !ctx.db.normalizeId("tenantJobs", queue.workId)) {
    try {
      await memoryEvaluationPool.cancel(ctx, queue.workId as WorkId);
    } catch (error) {
      console.warn(
        "[MemoryEvaluationQueue] Stale pool work cancellation failed",
        {
          workspaceId: String(queue.workspaceId),
          workId: queue.workId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }

  const activeEventIds = getQueueActiveEventIds(queue);
  for (const activeEventId of activeEventIds) {
    const event = await ctx.db.get("memoryWorkflowEvents", activeEventId);
    if (
      event?.status === "processing" &&
      event.evaluatorWorkflowId === queue.workId
    ) {
      await ctx.db.patch("memoryWorkflowEvents", event._id, {
        status: "pending",
        evaluatorWorkflowId: undefined,
        processedAt: undefined,
        error: "Recovered after stale memory evaluation queue work",
      });

      const evaluatorRun = await ctx.db
        .query("memoryEvaluatorRuns")
        .withIndex("by_event", (q) => q.eq("eventId", event._id))
        .first();
      if (
        evaluatorRun?.status === "running" &&
        evaluatorRun.workflowId === queue.workId
      ) {
        await ctx.db.patch("memoryEvaluatorRuns", evaluatorRun._id, {
          status: "failed",
          error: "Recovered after stale memory evaluation queue work",
          updatedAt: now,
        });
      }
    }
  }

  console.warn("[MemoryEvaluationQueue] Recovered stale queue work", {
    workspaceId: String(queue.workspaceId),
    queueStatus: queue.status,
    workId: queue.workId,
    activeEventId: queue.activeEventId
      ? String(queue.activeEventId)
      : undefined,
    activeEventCount: activeEventIds.length,
    queueUpdatedAt: queue.updatedAt,
  });

  await ctx.db.patch("memoryEvaluationWorkspaceQueues", queue._id, {
    status: "queued",
    workId: undefined,
    activeEventId: undefined,
    activeEventIds: undefined,
    lastError: "Recovered stale memory evaluation queue work",
    lastEnqueuedAt: enqueueToken,
    updatedAt: now,
  });
}

async function cancelMemoryEvaluationQueueWork(
  ctx: MutationCtx,
  queue: Doc<"memoryEvaluationWorkspaceQueues">
): Promise<boolean> {
  if (!queue.workId) {
    return true;
  }
  const tenantJobId = ctx.db.normalizeId("tenantJobs", queue.workId);
  if (tenantJobId) {
    try {
      await ctx.runMutation(
        internal.tenantScheduler.cancelJobByExternalIdInternal,
        {
          workId: String(tenantJobId),
        }
      );
      return true;
    } catch (error) {
      console.warn(
        "[MemoryEvaluationQueue] Failed to cancel paused tenant job; keeping queue ownership",
        {
          workspaceId: String(queue.workspaceId),
          workId: queue.workId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
      return false;
    }
  }
  try {
    await memoryEvaluationPool.cancel(ctx, queue.workId as WorkId);
    return true;
  } catch (error) {
    console.warn(
      "[MemoryEvaluationQueue] Failed to cancel paused pool work; keeping queue ownership",
      {
        workspaceId: String(queue.workspaceId),
        workId: queue.workId,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    return false;
  }
}

async function enqueueWorkspaceMemoryEvaluation(
  ctx: ActionCtx,
  workspaceId: Id<"workspaces">,
  options?: { forceFlush?: boolean }
): Promise<MemoryEvaluationEnqueueResult> {
  const prepared: {
    shouldEnqueue: boolean;
    reason: MemoryEvaluationEnqueueReason;
    eventId: Id<"memoryWorkflowEvents"> | null;
    enqueueToken: number | null;
  } = await ctx.runMutation(
    internal.workflows.memory.prepareMemoryEvaluationQueueEnqueueInternal,
    {
      workspaceId,
      forceFlush: options?.forceFlush,
    }
  );
  if (!prepared.shouldEnqueue) {
    return {
      enqueued: false as const,
      reason: prepared.reason,
    };
  }
  if (!prepared.eventId || prepared.enqueueToken === null) {
    return { enqueued: false as const, reason: "missing_event" as const };
  }

  const workspace = await ctx.runQuery(internal.workspaces.getById, {
    workspaceId,
  });
  if (!workspace) {
    return { enqueued: false as const, reason: "missing_event" as const };
  }

  const tenantRoute = await enqueueTenantJobWithRetry(ctx, {
    workspaceId,
    userId: workspace.userId,
    class: "background",
    priority: TENANT_JOB_PRIORITY.background,
    idempotencyKey: `memory-evaluation:${String(workspaceId)}:${String(prepared.eventId)}:${String(prepared.enqueueToken)}`,
    payload: {
      kind: "memory_evaluation",
      workspaceId,
      enqueueToken: prepared.enqueueToken,
    },
  });
  if (tenantRoute.route === "enforced") {
    const schedulerWorkId = String(tenantRoute.jobId);
    const attachment: { attached: boolean } = await ctx.runMutation(
      internal.workflows.memory.setMemoryEvaluationQueueWorkIdInternal,
      {
        workspaceId,
        workId: schedulerWorkId,
        enqueueToken: prepared.enqueueToken,
      }
    );
    if (!attachment.attached) {
      await ctx.runMutation(
        internal.tenantScheduler.cancelJobByExternalIdInternal,
        { workId: schedulerWorkId }
      );
      return { enqueued: false as const, reason: "queued" as const };
    }
    return { enqueued: true as const, workId: schedulerWorkId };
  }

  const workId: string = await memoryEvaluationPool.enqueueAction(
    ctx,
    internal.workflows.memory.runQueuedWorkspaceMemoryEvaluationInternal,
    {
      workspaceId,
      enqueueToken: prepared.enqueueToken,
    },
    {
      onComplete:
        internal.workflows.memory
          .handleMemoryEvaluationQueueWorkCompletionInternal,
      context: { workspaceId },
    }
  );

  const attachment: { attached: boolean } = await ctx.runMutation(
    internal.workflows.memory.setMemoryEvaluationQueueWorkIdInternal,
    {
      workspaceId,
      workId: String(workId),
      enqueueToken: prepared.enqueueToken,
    }
  );

  if (!attachment.attached) {
    await memoryEvaluationPool.cancel(ctx, workId as WorkId);
    return { enqueued: false as const, reason: "queued" as const };
  }

  return {
    enqueued: true as const,
    workId: String(workId),
  };
}

async function runMemoryEvaluationPlanAndApply(
  ctx: ActionCtx,
  args: {
    runId: Id<"memoryEvaluatorRuns">;
    eventId: Id<"memoryWorkflowEvents">;
    claimedEventIds?: Id<"memoryWorkflowEvents">[];
  }
): Promise<MemoryEvaluationProcessResult> {
  const { runId, eventId, claimedEventIds } = args;
  try {
    const plan = claimedEventIds
      ? await ctx.runAction(
          internal.evaluator
            .buildQualificationBatchMemoryEvaluationPlanInternal,
          {
            eventIds: claimedEventIds,
          }
        )
      : await ctx.runAction(
          internal.evaluator.buildMemoryEvaluationPlanInternal,
          {
            eventId,
          }
        );

    if (plan.status === "ignored") {
      await ctx.runMutation(
        internal.evaluator.finalizeMemoryEvaluatorRunInternal,
        {
          runId,
          eventId,
          batchEventIds: claimedEventIds,
          status: "ignored",
          promptVersion: plan.promptVersion,
          model: plan.model,
          summary: plan.summary,
          ignoredReason: plan.ignoredReason,
          retrievalStats: plan.retrievalStats,
          promotedMemoryIds: [],
          suggestionIds: [],
          promotedMemoryCount: 0,
          suggestedMemoryCount: 0,
          queryPerformanceUpdateCount: 0,
        }
      );

      return {
        status: "ignored" as const,
        runId,
      };
    }

    if (!plan.workspaceId) {
      throw new Error("Memory evaluation plan is missing workspace context");
    }

    const applied = await retryOccMutation(() =>
      ctx.runMutation(internal.evaluator.applyMemoryEvaluationPlanInternal, {
        runId,
        eventId,
        workspaceId: plan.workspaceId as Id<"workspaces">,
        promptVersion: plan.promptVersion,
        model: plan.model,
        summary: plan.summary,
        drafts: plan.drafts,
        queryPerformanceUpdates: plan.queryPerformanceUpdates,
        retrievalStats: plan.retrievalStats,
        telemetryRequest: plan.telemetry?.request,
        telemetryResponse: plan.telemetry?.response,
        telemetryProviderMetadata: plan.telemetry?.providerMetadata,
        telemetryUsage: plan.telemetry?.usage,
        isBatch: Boolean(claimedEventIds),
        batchEventIds: claimedEventIds,
        styleMetadata: plan.styleMetadata,
      })
    );

    if (!applied.alreadyApplied) {
      await retryOccMutation(() =>
        ctx.runMutation(internal.evaluator.finalizeMemoryEvaluatorRunInternal, {
          runId,
          eventId,
          batchEventIds: claimedEventIds,
          status: applied.finalStatus,
          ignoredReason:
            applied.finalStatus === "ignored"
              ? "Source prospect was removed during evaluation."
              : undefined,
          promptVersion: plan.promptVersion,
          model: plan.model,
          summary: plan.summary,
          promotedMemoryIds: applied.promotedMemoryIds,
          suggestionIds: applied.suggestionIds,
          promotedMemoryCount: applied.promotedMemoryCount,
          suggestedMemoryCount: applied.suggestedMemoryCount,
          queryPerformanceUpdateCount: applied.queryPerformanceUpdateCount,
          retrievalStats: plan.retrievalStats,
        })
      );
    }

    return {
      status: applied.finalStatus,
      runId,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown memory evaluator error";

    await ctx.runMutation(
      internal.evaluator.finalizeMemoryEvaluatorRunInternal,
      {
        runId,
        eventId,
        batchEventIds: claimedEventIds,
        status: "failed",
        error: message,
      }
    );

    return {
      status: "failed" as const,
      runId,
      error: message,
    };
  }
}

export const processMemoryWorkflowEventSyncFallbackInternal = internalAction({
  args: {
    runId: v.id("memoryEvaluatorRuns"),
    eventId: v.id("memoryWorkflowEvents"),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
  },
  handler: async (ctx, args): Promise<MemoryEvaluationProcessResult> => {
    const claimedEventIds =
      args.batchEventIds && args.batchEventIds.length > 1
        ? args.batchEventIds
        : undefined;
    const event = await ctx.runQuery(
      internal.evaluator.getMemoryWorkflowEventByIdInternal,
      { eventId: args.eventId }
    );
    if (!event) {
      return { status: "ignored" as const, runId: args.runId };
    }
    const workspace = await ctx.runQuery(internal.workspaces.getById, {
      workspaceId: event.workspaceId,
    });
    if (!workspace) {
      await ctx.runMutation(
        internal.evaluator.finalizeMemoryEvaluatorRunInternal,
        {
          runId: args.runId,
          eventId: args.eventId,
          batchEventIds: claimedEventIds,
          status: "ignored",
          ignoredReason: "Workspace no longer exists during batch fallback.",
        }
      );
      return { status: "ignored" as const, runId: args.runId };
    }
    if (!isWorkspaceAutomationActive(workspace)) {
      await ctx.runMutation(
        internal.evaluator.deferMemoryBatchFallbackEventsInternal,
        {
          runId: args.runId,
          eventId: args.eventId,
          batchEventIds: claimedEventIds,
          reason:
            "Workspace automation is paused; deferred batch fallback events back to pending.",
        }
      );
      return { status: "ignored" as const, runId: args.runId };
    }
    return await runMemoryEvaluationPlanAndApply(ctx, {
      runId: args.runId,
      eventId: args.eventId,
      claimedEventIds,
    });
  },
});

async function processMemoryWorkflowEvent(
  ctx: ActionCtx,
  args: {
    eventId: Id<"memoryWorkflowEvents">;
    batchEventIds?: Id<"memoryWorkflowEvents">[];
    workId: string;
    workspace?: Doc<"workspaces">;
  }
): Promise<MemoryEvaluationProcessResult> {
  const isBatchRequest = Boolean(
    args.batchEventIds && args.batchEventIds.length > 1
  );
  const claim:
    | { status: "missing" | "terminal" | "failed" }
    | { status: "already_processing"; workflowId?: string }
    | {
        status: "claimed";
        runId?: Id<"memoryEvaluatorRuns">;
        claimedEventIds?: Id<"memoryWorkflowEvents">[];
      } = await ctx.runMutation(
    internal.evaluator.claimMemoryWorkflowEventForEvaluationInternal,
    {
      eventId: args.eventId,
      batchEventIds: isBatchRequest ? args.batchEventIds : undefined,
      workflowId: args.workId,
    }
  );

  if (claim.status !== "claimed" || !claim.runId) {
    return {
      status: "skipped" as const,
      reason: claim.status,
      error:
        claim.status === "failed"
          ? "Memory workflow event is already marked failed."
          : undefined,
    };
  }

  const runId = claim.runId as Id<"memoryEvaluatorRuns">;
  const claimedEventIds =
    isBatchRequest && claim.claimedEventIds && claim.claimedEventIds.length > 1
      ? claim.claimedEventIds
      : undefined;

  if (args.workspace) {
    const primaryEvent = await ctx.runQuery(
      internal.evaluator.getMemoryWorkflowEventByIdInternal,
      { eventId: args.eventId }
    );
    const workloadKind =
      claimedEventIds && primaryEvent?.eventType === "qualification_completed"
        ? "memory_qualification_batch"
        : primaryEvent?.eventType === "enrichment_completed"
          ? "memory_enrichment"
          : null;
    if (workloadKind) {
      const route = resolveWorkspaceAiExecutionLane({
        workloadKind,
        model: FAST_MODEL,
        workspace: args.workspace,
        now: getCurrentUTCTimestamp(),
        env: process.env,
      });
      if (route.lane === "background_batch") {
        try {
          const enqueued = await ctx.runAction(
            internal.aiBatchActions.enqueueMemoryDistillationBatchInternal,
            {
              runId,
              eventId: args.eventId,
              batchEventIds: claimedEventIds,
              workspaceId: args.workspace._id,
              workloadKind,
            }
          );
          if (enqueued.ignored) {
            return { status: "ignored" as const, runId };
          }
          if (enqueued.queued) {
            return { status: "completed" as const, runId };
          }
        } catch (error) {
          console.warn(
            "[MemoryEvaluationQueue] Batch enqueue failed; falling back to sync",
            {
              workspaceId: String(args.workspace._id),
              workloadKind,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }
    }
  }

  return await runMemoryEvaluationPlanAndApply(ctx, {
    runId,
    eventId: args.eventId,
    claimedEventIds,
  });
}

export const prepareMemoryEvaluationQueueEnqueueInternal = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    forceFlush: v.optional(v.boolean()),
  },
  returns: v.object({
    shouldEnqueue: v.boolean(),
    reason: v.union(
      v.literal("no_pending"),
      v.literal("buffered"),
      v.literal("queued"),
      v.literal("running"),
      v.literal("workspace_paused")
    ),
    eventId: v.union(v.id("memoryWorkflowEvents"), v.null()),
    enqueueToken: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, { workspaceId, forceFlush }) => {
    const now = getCurrentUTCTimestamp();

    // Memory evaluation distills learning with LLM calls, so it must never
    // run on a workspace whose discovery pipeline is not running. Pending
    // events are left untouched and a waiting queue row is released back to
    // idle; the backlog drains on the next enqueue after the workspace
    // resumes. A running queue row is left alone: its work is already
    // dispatched, and releasing it here could let a second evaluation run
    // concurrently with the in-flight one.
    const workspace = await ctx.db.get("workspaces", workspaceId);
    if (!workspace || !isWorkspaceAutomationActive(workspace)) {
      const queue = await getWorkspaceQueueRow(ctx, workspaceId);
      if (queue && queue.status === "queued") {
        const released = await cancelMemoryEvaluationQueueWork(ctx, queue);
        if (released) {
          await ctx.db.patch(queue._id, {
            status: "idle",
            workId: undefined,
            activeEventId: undefined,
            activeEventIds: undefined,
            lastError: undefined,
            updatedAt: now,
            lastFinishedAt: now,
          });
        }
      }
      return {
        shouldEnqueue: false as const,
        reason: "workspace_paused" as const,
        eventId: null,
        enqueueToken: null,
      };
    }

    const queue = await getWorkspaceQueueRow(ctx, workspaceId);
    const queueWorkState = queue
      ? await getMemoryEvaluationQueueWorkState(ctx, queue, now)
      : "unattached";
    const recoveredEnqueueToken =
      queue && queueWorkState === "stale"
        ? Math.max(now, (queue.lastEnqueuedAt ?? 0) + 1)
        : null;

    if (queue && recoveredEnqueueToken !== null) {
      await recoverStaleMemoryEvaluationQueue(
        ctx,
        queue,
        now,
        recoveredEnqueueToken
      );
    }

    const effectiveForceFlushBefore = forceFlush
      ? now
      : queue?.forceFlushRequestedAt;
    const selection = await getNextPendingMemoryEvaluationWork(ctx, {
      workspaceId,
      workspace,
      now,
      forceFlushBefore: effectiveForceFlushBefore,
    });
    const nextPendingEvent =
      selection.kind === "single"
        ? selection.event
        : selection.kind === "batch"
          ? selection.primaryEvent
          : null;

    if (
      queue &&
      queueWorkState === "active" &&
      (queue.status === "queued" || queue.status === "running")
    ) {
      if (forceFlush) {
        await ctx.db.patch(queue._id, {
          forceFlushRequestedAt: now,
          updatedAt: now,
        });
      }
      return {
        shouldEnqueue: false as const,
        reason: queue.status,
        eventId: queue.activeEventId ?? nextPendingEvent?._id ?? null,
        enqueueToken: queue.lastEnqueuedAt ?? null,
      };
    }

    if (selection.kind === "none") {
      if (
        queue &&
        (queue.status !== "idle" ||
          queue.nextFlushAt !== undefined ||
          queue.forceFlushRequestedAt !== undefined)
      ) {
        await ctx.db.patch(queue._id, {
          status: "idle",
          workId: undefined,
          activeEventId: undefined,
          activeEventIds: undefined,
          nextFlushAt: undefined,
          forceFlushRequestedAt: undefined,
          updatedAt: now,
          lastFinishedAt: now,
        });
      }

      return {
        shouldEnqueue: false as const,
        reason: "no_pending" as const,
        eventId: null,
        enqueueToken: null,
      };
    }

    if (selection.kind === "buffered") {
      if (
        queue &&
        (queue.status !== "idle" || queue.forceFlushRequestedAt !== undefined)
      ) {
        await ctx.db.patch(queue._id, {
          status: "idle",
          workId: undefined,
          activeEventId: undefined,
          activeEventIds: undefined,
          forceFlushRequestedAt: undefined,
          updatedAt: now,
          lastFinishedAt: now,
        });
      }
      await ensureMemoryEvaluationFlushScheduled(ctx, {
        workspaceId,
        flushAt: selection.flushAt,
        now,
      });
      return {
        shouldEnqueue: false as const,
        reason: "buffered" as const,
        eventId: null,
        enqueueToken: null,
      };
    }

    if (queue && (queue.status === "queued" || queueWorkState === "stale")) {
      const enqueueToken =
        recoveredEnqueueToken ??
        (queue.lastEnqueuedAt === undefined ? now : queue.lastEnqueuedAt);
      if (queue.lastEnqueuedAt !== enqueueToken || forceFlush) {
        await ctx.db.patch(queue._id, {
          lastEnqueuedAt: enqueueToken,
          ...(forceFlush ? { forceFlushRequestedAt: now } : {}),
          updatedAt: now,
        });
      }
      return {
        shouldEnqueue: true as const,
        reason: "queued" as const,
        eventId: nextPendingEvent!._id,
        enqueueToken,
      };
    }

    if (queue) {
      await ctx.db.patch(queue._id, {
        status: "queued",
        activeEventId: undefined,
        activeEventIds: undefined,
        nextFlushAt: undefined,
        forceFlushRequestedAt: forceFlush ? now : queue.forceFlushRequestedAt,
        lastError: undefined,
        lastEnqueuedAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("memoryEvaluationWorkspaceQueues", {
        workspaceId,
        status: "queued",
        workId: undefined,
        activeEventId: undefined,
        activeEventIds: undefined,
        nextFlushAt: undefined,
        forceFlushRequestedAt: forceFlush ? now : undefined,
        lastError: undefined,
        lastEnqueuedAt: now,
        lastStartedAt: undefined,
        lastFinishedAt: undefined,
        updatedAt: now,
      });
    }

    return {
      shouldEnqueue: true as const,
      reason: "queued" as const,
      eventId: nextPendingEvent!._id,
      enqueueToken: now,
    };
  },
});

export const setMemoryEvaluationQueueWorkIdInternal = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    workId: v.string(),
    enqueueToken: v.optional(v.number()),
  },
  returns: v.object({ attached: v.boolean() }),
  handler: async (ctx, { workspaceId, workId, enqueueToken }) => {
    const queue = await getWorkspaceQueueRow(ctx, workspaceId);
    const now = getCurrentUTCTimestamp();

    if (!queue) {
      return { attached: false };
    }

    if (
      (queue.status !== "queued" && queue.status !== "running") ||
      (enqueueToken !== undefined && queue.lastEnqueuedAt !== enqueueToken) ||
      (queue.workId !== undefined && queue.workId !== workId)
    ) {
      return { attached: false };
    }

    if (queue.status === "queued") {
      await ctx.db.patch(queue._id, {
        workId,
        updatedAt: now,
      });
    }
    return { attached: true };
  },
});

export const beginMemoryEvaluationQueueWorkInternal = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    enqueueToken: v.optional(v.number()),
    workId: v.optional(v.string()),
  },
  returns: v.object({
    eventId: v.union(v.id("memoryWorkflowEvents"), v.null()),
    workId: v.union(v.string(), v.null()),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
  }),
  handler: async (
    ctx,
    { workspaceId, enqueueToken, workId: expectedWorkId }
  ) => {
    // Rechecked here (not only in the calling action) because the workspace
    // can pause between the action's query and this mutation: claiming a
    // pending event for a workspace whose automation is inactive would let
    // the evaluation spend LLM calls on it. Leave the event pending so the
    // backlog drains after the workspace resumes.
    const workspace = await ctx.db.get("workspaces", workspaceId);
    if (!workspace || !isWorkspaceAutomationActive(workspace)) {
      return {
        eventId: null,
        workId: null,
      };
    }

    const queue = await getWorkspaceQueueRow(ctx, workspaceId);
    if (
      !queue ||
      (enqueueToken !== undefined && queue.lastEnqueuedAt !== enqueueToken)
    ) {
      return {
        eventId: null,
        workId: null,
      };
    }

    const now = getCurrentUTCTimestamp();

    if (queue.status === "running" && queue.activeEventId && queue.workId) {
      return {
        eventId: queue.activeEventId,
        workId: queue.workId,
        ...(queue.activeEventIds && queue.activeEventIds.length > 1
          ? { batchEventIds: queue.activeEventIds }
          : {}),
      };
    }

    const selection = await getNextPendingMemoryEvaluationWork(ctx, {
      workspaceId,
      workspace,
      now,
      forceFlushBefore: queue.forceFlushRequestedAt,
    });

    if (selection.kind === "none" || selection.kind === "buffered") {
      await ctx.db.patch(queue._id, {
        status: "idle",
        workId: undefined,
        activeEventId: undefined,
        activeEventIds: undefined,
        forceFlushRequestedAt: undefined,
        updatedAt: now,
        lastFinishedAt: now,
      });
      if (selection.kind === "buffered") {
        await ensureMemoryEvaluationFlushScheduled(ctx, {
          workspaceId,
          flushAt: selection.flushAt,
          now,
        });
      }

      return {
        eventId: null,
        workId: null,
      };
    }

    const primaryEvent =
      selection.kind === "single" ? selection.event : selection.primaryEvent;
    const batchEventIds =
      selection.kind === "batch" && selection.events.length > 1
        ? selection.events.map((event) => event._id)
        : undefined;

    const workId =
      queue.workId ??
      expectedWorkId ??
      `memory-eval:${workspaceId}:${primaryEvent._id}`;

    if (isPriorityMemoryEvaluationEvent(primaryEvent)) {
      console.warn("[MemoryEvaluationQueue] Prioritizing repair event", {
        workspaceId: String(workspaceId),
        eventId: String(primaryEvent._id),
        eventType: primaryEvent.eventType,
      });
    }

    await ctx.db.patch(queue._id, {
      status: "running",
      workId,
      activeEventId: primaryEvent._id,
      activeEventIds: batchEventIds ?? [primaryEvent._id],
      nextFlushAt: undefined,
      updatedAt: now,
      lastStartedAt: now,
    });

    return {
      eventId: primaryEvent._id,
      workId,
      ...(batchEventIds ? { batchEventIds } : {}),
    };
  },
});

export const completeMemoryEvaluationQueueWorkInternal = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    workId: v.string(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { workspaceId, workId, error }) => {
    const queue = await getWorkspaceQueueRow(ctx, workspaceId);
    if (!queue || queue.workId !== workId) {
      return {
        cleared: false as const,
        hasMorePending: false,
      };
    }

    const now = getCurrentUTCTimestamp();
    const workspace = await ctx.db.get("workspaces", workspaceId);
    const nextSelection = workspace
      ? await getNextPendingMemoryEvaluationWork(ctx, {
          workspaceId,
          workspace,
          now,
          forceFlushBefore: queue.forceFlushRequestedAt,
        })
      : ({ kind: "none" } as const);
    const hasMorePending =
      nextSelection.kind === "single" || nextSelection.kind === "batch";

    await ctx.db.patch(queue._id, {
      status: "idle",
      workId: undefined,
      activeEventId: undefined,
      activeEventIds: undefined,
      forceFlushRequestedAt: hasMorePending
        ? queue.forceFlushRequestedAt
        : undefined,
      nextFlushAt:
        nextSelection.kind === "none" ? undefined : queue.nextFlushAt,
      lastError: error,
      updatedAt: now,
      lastFinishedAt: now,
    });

    if (nextSelection.kind === "buffered") {
      await ensureMemoryEvaluationFlushScheduled(ctx, {
        workspaceId,
        flushAt: nextSelection.flushAt,
        now,
      });
    }

    return {
      cleared: true as const,
      hasMorePending,
    };
  },
});

export const handleMemoryEvaluationQueueWorkCompletionInternal =
  internalMutation({
    args: vOnCompleteArgs(
      v.object({
        workspaceId: v.id("workspaces"),
        tenantJobId: v.optional(v.id("tenantJobs")),
      })
    ),
    handler: async (ctx, args) => {
      const workspaceId = args.context.workspaceId;
      const expectedWorkId = args.context.tenantJobId
        ? String(args.context.tenantJobId)
        : args.workId;
      if (args.context.tenantJobId) {
        await completeTenantJob(ctx, {
          jobId: args.context.tenantJobId,
          status:
            args.result.kind === "success"
              ? "succeeded"
              : args.result.kind === "canceled"
                ? "cancelled"
                : "failed",
          errorMessage:
            args.result.kind === "failed" ? args.result.error : undefined,
        });
      }
      const queue = await getWorkspaceQueueRow(ctx, workspaceId);
      if (!queue || queue.workId !== expectedWorkId) {
        return { recovered: false as const };
      }

      const now = getCurrentUTCTimestamp();

      if (args.result.kind !== "success") {
        const activeEventIds = getQueueActiveEventIds(queue);
        for (const activeEventId of activeEventIds) {
          const event = await ctx.db.get(activeEventId);
          if (
            event &&
            event.status === "processing" &&
            event.evaluatorWorkflowId === expectedWorkId
          ) {
            await ctx.db.patch(event._id, {
              status: "pending",
              evaluatorWorkflowId: undefined,
              processedAt: undefined,
              error:
                args.result.kind === "failed" ? args.result.error : "Canceled",
            });
          }

          const existingRun = await ctx.db
            .query("memoryEvaluatorRuns")
            .withIndex("by_event", (q) => q.eq("eventId", activeEventId))
            .first();
          if (existingRun && existingRun.workflowId === expectedWorkId) {
            await ctx.db.patch(existingRun._id, {
              status: "failed",
              error:
                args.result.kind === "failed" ? args.result.error : "Canceled",
              updatedAt: now,
            });
          }
        }
      }

      const workspace = await ctx.db.get("workspaces", workspaceId);
      const nextSelection = workspace
        ? await getNextPendingMemoryEvaluationWork(ctx, {
            workspaceId,
            workspace,
            now,
            forceFlushBefore: queue.forceFlushRequestedAt,
          })
        : ({ kind: "none" } as const);
      const hasMorePending =
        nextSelection.kind === "single" || nextSelection.kind === "batch";

      await ctx.db.patch(queue._id, {
        status: "idle",
        workId: undefined,
        activeEventId: undefined,
        activeEventIds: undefined,
        forceFlushRequestedAt: hasMorePending
          ? queue.forceFlushRequestedAt
          : undefined,
        nextFlushAt:
          nextSelection.kind === "none" ? undefined : queue.nextFlushAt,
        lastError:
          args.result.kind === "failed" ? args.result.error : queue.lastError,
        updatedAt: now,
        lastFinishedAt: now,
      });

      if (hasMorePending) {
        await ctx.scheduler.runAfter(
          0,
          internal.workflows.memory.enqueueWorkspaceMemoryEvaluationInternal,
          {
            workspaceId,
          }
        );
      } else if (nextSelection.kind === "buffered") {
        await ensureMemoryEvaluationFlushScheduled(ctx, {
          workspaceId,
          flushAt: nextSelection.flushAt,
          now,
        });
      }

      return { recovered: true as const };
    },
  });

export const runQueuedWorkspaceMemoryEvaluationInternal = internalAction({
  args: {
    workspaceId: v.id("workspaces"),
    enqueueToken: v.optional(v.number()),
    workId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { workspaceId, enqueueToken, workId }
  ): Promise<MemoryEvaluationQueueRunResult> => {
    // The workspace may have paused or stopped after this work was
    // dispatched. Never spend evaluation LLM calls on it: leave the event
    // pending so the backlog drains after the workspace resumes.
    const workspace = await ctx.runQuery(internal.workspaces.getById, {
      workspaceId,
    });
    if (!workspace || !isWorkspaceAutomationActive(workspace)) {
      return {
        status: "idle" as const,
      };
    }

    const queueWork = await ctx.runMutation(
      internal.workflows.memory.beginMemoryEvaluationQueueWorkInternal,
      {
        workspaceId,
        enqueueToken,
        workId,
      }
    );

    if (!queueWork.eventId || !queueWork.workId) {
      return {
        status: "idle" as const,
      };
    }

    const result = await processMemoryWorkflowEvent(ctx, {
      eventId: queueWork.eventId,
      batchEventIds: queueWork.batchEventIds,
      workId: queueWork.workId,
      workspace,
    });

    const completion = await ctx.runMutation(
      internal.workflows.memory.completeMemoryEvaluationQueueWorkInternal,
      {
        workspaceId,
        workId: queueWork.workId,
        error: "error" in result ? result.error : undefined,
      }
    );

    if (completion.hasMorePending) {
      await enqueueWorkspaceMemoryEvaluation(ctx, workspaceId);
    }

    return result;
  },
});

export const enqueueWorkspaceMemoryEvaluationInternal = internalAction({
  args: {
    workspaceId: v.id("workspaces"),
    forceFlush: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { workspaceId, forceFlush }
  ): Promise<MemoryEvaluationEnqueueResult> => {
    return await enqueueWorkspaceMemoryEvaluation(ctx, workspaceId, {
      forceFlush,
    });
  },
});

export const startMemoryEvaluationWorkflowInternal = internalAction({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
  },
  handler: async (ctx, { eventId }): Promise<MemoryEvaluationEnqueueResult> => {
    const event = (await ctx.runQuery(
      internal.evaluator.getMemoryWorkflowEventByIdInternal,
      {
        eventId,
      }
    )) as Doc<"memoryWorkflowEvents"> | null;

    if (!event) {
      return {
        enqueued: false as const,
        reason: "missing_event" as const,
      };
    }

    return await enqueueWorkspaceMemoryEvaluation(ctx, event.workspaceId);
  },
});
