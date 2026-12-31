import { isCurrentTargetingLearning } from "./lib/learningTargetingHelpers";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { logger } from "../shared/lib/logger";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./lib/functionBuilders";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import {
  categoryToNamespace,
  promoteAgentMemory,
  type WorkspaceMemoryCategory,
  type WorkspaceMemorySource,
} from "./lib/agentMemoryCore";
import {
  buildMemorySuggestionIdentityHash,
  MEMORY_EVALUATOR_PROMPT_VERSION,
  shouldAutoPromoteMemory,
} from "./lib/memoryEvaluatorCore";
import {
  buildKeywordCanonicalRecord,
  createStableHash,
} from "./lib/memoryHelpers";
import {
  distillEnrichmentLearningDetailed,
  distillOutreachLearningDetailed,
  distillQualificationBatchLearningDetailed,
  distillQualificationLearningDetailed,
} from "./lib/learningCore";
import { upsertQueryPerformanceRecord } from "./lib/memoryCore";
import { indexWorkspaceMemoryDocument } from "./lib/ragIndexing";
import {
  sanitizeProviderMetadataForConvex,
  sanitizeTelemetryPayload,
  sanitizeUsageSnapshotForConvex,
} from "./lib/agentMetadata";

const evaluatorLogger = logger.withScope("Evaluator");
import {
  getStyleMemoryCategory,
  isActiveStyleSource,
  isStyleMemoryCategory,
} from "./lib/styleSourceCore";
import { getNestedRecord, getStringProperty, isRecord } from "./lib/typeGuards";
import { requireOwnedWorkspace, requireUser } from "./lib/accessHelpers";
import {
  memoryEvaluatorRunStatusValidator,
  memorySuggestionStatusValidator,
  workspaceMemoryCategoryValidator,
  workspaceMemorySourceValidator,
} from "./validators";
import { isUsableQualificationVerification } from "./lib/qualificationEvidenceCore";
import type { WorkspaceUseCaseKey } from "../shared/lib/workspaceUseCases";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

const memoryDraftValidator = v.object({
  source: workspaceMemorySourceValidator,
  category: workspaceMemoryCategoryValidator,
  title: v.string(),
  summary: v.string(),
  confidence: v.number(),
  impactScore: v.number(),
  prospectId: v.optional(v.string()),
  planId: v.optional(v.string()),
  taskId: v.optional(v.string()),
  threadId: v.optional(v.string()),
  signals: v.array(v.string()),
  evidence: v.array(v.string()),
  relatedQueries: v.array(v.string()),
  narrative: v.string(),
});

const queryPerformanceUpdateValidator = v.object({
  queryId: v.string(),
  canonicalValue: v.string(),
  canonicalHash: v.string(),
  activatedQueryCandidateId: v.optional(v.string()),
  qualifiedCountDelta: v.optional(v.number()),
  replyCountDelta: v.optional(v.number()),
  convertedCountDelta: v.optional(v.number()),
  lastUsedAt: v.optional(v.number()),
});

const retrievalStatsValidator = v.object({
  relevantMemories: v.number(),
  semanticMatches: v.number(),
  matchedQueries: v.number(),
});

type MemoryEvaluationPlan = {
  status: "apply" | "ignored";
  ignoredReason?: string;
  summary?: string;
  promptVersion: string;
  model?: string;
  workspaceId?: string;
  drafts: Array<{
    source: WorkspaceMemorySource;
    category: WorkspaceMemoryCategory;
    title: string;
    summary: string;
    confidence: number;
    impactScore: number;
    prospectId?: string;
    planId?: string;
    taskId?: string;
    threadId?: string;
    signals: string[];
    evidence: string[];
    relatedQueries: string[];
    narrative: string;
  }>;
  queryPerformanceUpdates: Array<{
    queryId: string;
    canonicalValue: string;
    canonicalHash: string;
    activatedQueryCandidateId?: string;
    qualifiedCountDelta?: number;
    replyCountDelta?: number;
    convertedCountDelta?: number;
    lastUsedAt?: number;
  }>;
  retrievalStats: {
    relevantMemories: number;
    semanticMatches: number;
    matchedQueries: number;
  };
  styleMetadata?: {
    platform: "twitter" | "linkedin";
    sourceVersion: number;
    sourceExternalUserId: string;
    sampleCount: number;
    editDiffCount: number;
  };
  telemetry?: {
    request?: unknown;
    response?: unknown;
    providerMetadata?: unknown;
    usage?: unknown;
    model?: string;
  };
};

function toListLimit(limit?: number): number {
  const normalized =
    typeof limit === "number" ? Math.floor(limit) : DEFAULT_LIST_LIMIT;
  return Math.min(MAX_LIST_LIMIT, Math.max(1, normalized));
}

function coerceStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is string => typeof item === "string");
}

function extractVerifiedQualificationEvidenceHighlights(
  prospect: Doc<"prospects">
): string[] {
  return (prospect.qualificationSources ?? [])
    .flatMap((source) => {
      const quote = source.supportingQuote.trim();
      return quote ? [quote] : [];
    })
    .slice(0, 5);
}

function extractPainPoints(prospect: Doc<"prospects">): string[] {
  if (!Array.isArray(prospect.painPoints)) {
    return [];
  }

  return prospect.painPoints
    .map((item) =>
      isRecord(item) ? getStringProperty(item, "pain") : undefined
    )
    .filter(
      (item): item is string => typeof item === "string" && item.length > 0
    );
}

function extractTaskResponseText(
  task: Doc<"outreachTasks"> | null
): string | undefined {
  if (!task || !isRecord(task.resultData)) {
    return undefined;
  }

  return getStringProperty(task.resultData, "responseText");
}

function extractTaskFailureReason(
  task: Doc<"outreachTasks"> | null
): string | undefined {
  if (!task) {
    return undefined;
  }

  const resultData = isRecord(task.resultData) ? task.resultData : undefined;
  const error = getNestedRecord(resultData, "error");
  return (
    task.errorMessage ||
    getStringProperty(resultData, "errorMessage") ||
    getStringProperty(resultData, "errorClassification") ||
    getStringProperty(error, "message") ||
    undefined
  );
}

function extractTaskContent(
  task: Doc<"outreachTasks"> | null
): string | undefined {
  if (!task) {
    return undefined;
  }

  if (task.content?.trim()) {
    return task.content.trim();
  }

  if (!isRecord(task.resultData)) {
    return undefined;
  }

  return (
    getStringProperty(task.resultData, "postedText") ||
    getStringProperty(task.resultData, "text") ||
    undefined
  );
}

async function resolveSuggestionThreadId(
  db: Parameters<typeof promoteAgentMemory>[0],
  suggestion: Doc<"memorySuggestions">
): Promise<string | undefined> {
  if (!suggestion.planId) {
    return undefined;
  }

  const plan = await db.get(suggestion.planId);
  return plan?.threadId;
}

async function resolveMatchedQueryPerformanceUpdates(
  ctx: ActionCtx,
  args: {
    workspaceId: Id<"workspaces">;
    matchedKeywords: string[];
    qualifiedCountDelta?: number;
    replyCountDelta?: number;
    convertedCountDelta?: number;
    lastUsedAt?: number;
  }
): Promise<MemoryEvaluationPlan["queryPerformanceUpdates"]> {
  const updates: MemoryEvaluationPlan["queryPerformanceUpdates"] = [];
  const seenQueryIds = new Set<string>();

  for (const matchedKeyword of args.matchedKeywords) {
    const canonical = buildKeywordCanonicalRecord({
      type: "social_query",
      value: matchedKeyword,
    });
    const keyword = await ctx.runQuery(
      internal.keywords.getKeywordByCanonicalHashInternal,
      {
        workspaceId: args.workspaceId,
        canonicalHash: canonical.canonicalHash,
      }
    );

    if (!keyword || keyword.type !== "social_query") {
      continue;
    }
    if (seenQueryIds.has(String(keyword._id))) {
      continue;
    }
    seenQueryIds.add(String(keyword._id));

    updates.push({
      queryId: String(keyword._id),
      canonicalValue: canonical.canonicalValue,
      canonicalHash: canonical.canonicalHash,
      activatedQueryCandidateId: keyword.activatedQueryCandidateId
        ? String(keyword.activatedQueryCandidateId)
        : undefined,
      qualifiedCountDelta: args.qualifiedCountDelta,
      replyCountDelta: args.replyCountDelta,
      convertedCountDelta: args.convertedCountDelta,
      lastUsedAt: args.lastUsedAt,
    });
  }

  return updates;
}

function buildTelemetryPayload(args: {
  event: Doc<"memoryWorkflowEvents">;
  model?: string;
  request?: unknown;
  response?: unknown;
  providerMetadata?: unknown;
  usage?: unknown;
}) {
  return {
    model: args.model,
    request: {
      eventId: String(args.event._id),
      eventKey: args.event.eventKey,
      eventType: args.event.eventType,
      sourceType: args.event.sourceType,
      sourceId: args.event.sourceId,
      payload: args.event.payload,
      distillation: args.request,
    },
    response: args.response,
    providerMetadata: args.providerMetadata,
    usage: args.usage,
  };
}

export const getMemoryWorkflowEventByIdInternal = internalQuery({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
  },
  handler: async (ctx, { eventId }) => {
    return await ctx.db.get(eventId);
  },
});

export const getLatestPlanForProspectInternal = internalQuery({
  args: {
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, { prospectId }) => {
    const plans = await ctx.db
      .query("outreachPlans")
      .withIndex("by_prospect", (q) => q.eq("prospectId", prospectId))
      .collect();

    return plans.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
  },
});

export const claimMemoryWorkflowEventForEvaluationInternal = internalMutation({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    workflowId: v.string(),
  },
  handler: async (ctx, { eventId, batchEventIds, workflowId }) => {
    const event = await ctx.db.get(eventId);
    if (!event) {
      return { status: "missing" as const };
    }

    if (event.status === "processed" || event.status === "ignored") {
      return { status: "terminal" as const };
    }

    if (
      event.status === "processing" &&
      event.evaluatorWorkflowId &&
      event.evaluatorWorkflowId !== workflowId
    ) {
      return {
        status: "already_processing" as const,
        workflowId: event.evaluatorWorkflowId,
      };
    }

    if (event.status === "failed") {
      return { status: "failed" as const };
    }

    const existingRun = await ctx.db
      .query("memoryEvaluatorRuns")
      .withIndex("by_event", (q) => q.eq("eventId", eventId))
      .first();
    const now = getCurrentUTCTimestamp();

    let runId = existingRun?._id;
    if (existingRun) {
      await ctx.db.patch(existingRun._id, {
        workflowId,
        status: "running",
        startedAt: existingRun.startedAt ?? now,
        planAppliedAt: undefined,
        completedAt: undefined,
        ignoredReason: undefined,
        error: undefined,
        updatedAt: now,
      });
    } else {
      const workspace = await ctx.db.get(event.workspaceId);
      if (!workspace) {
        throw new Error("Workspace not found for memory evaluator run");
      }
      runId = await ctx.db.insert("memoryEvaluatorRuns", {
        workspaceId: event.workspaceId,
        eventId,
        eventKey: event.eventKey,
        eventType: event.eventType,
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        workflowId,
        status: "running",
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        model: undefined,
        summary: undefined,
        ignoredReason: undefined,
        error: undefined,
        promotedMemoryIds: [],
        suggestionIds: [],
        promotedMemoryCount: 0,
        suggestedMemoryCount: 0,
        queryPerformanceUpdateCount: 0,
        retrievalStats: undefined,
        startedAt: now,
        completedAt: undefined,
        updatedAt: now,
      });
    }

    await ctx.db.patch(eventId, {
      status: "processing",
      processedAt: undefined,
      evaluatorWorkflowId: workflowId,
      error: undefined,
    });

    const claimedEventIds: Id<"memoryWorkflowEvents">[] = [eventId];
    if (batchEventIds && batchEventIds.length > 0) {
      const seen = new Set<string>([String(eventId)]);
      for (const candidateId of batchEventIds) {
        if (seen.has(String(candidateId))) {
          continue;
        }
        seen.add(String(candidateId));
        const candidate = await ctx.db.get(candidateId);
        if (!candidate || candidate.workspaceId !== event.workspaceId) {
          continue;
        }
        const canClaim =
          candidate.status === "pending" ||
          (candidate.status === "processing" &&
            candidate.evaluatorWorkflowId === workflowId);
        if (!canClaim) {
          continue;
        }
        await ctx.db.patch(candidateId, {
          status: "processing",
          processedAt: undefined,
          evaluatorWorkflowId: workflowId,
          error: undefined,
        });
        claimedEventIds.push(candidateId);
      }
    }

    return { status: "claimed" as const, runId, claimedEventIds };
  },
});

export const finalizeMemoryEvaluatorRunInternal = internalMutation({
  args: {
    runId: v.id("memoryEvaluatorRuns"),
    eventId: v.id("memoryWorkflowEvents"),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    status: memoryEvaluatorRunStatusValidator,
    promptVersion: v.optional(v.string()),
    model: v.optional(v.string()),
    summary: v.optional(v.string()),
    ignoredReason: v.optional(v.string()),
    error: v.optional(v.string()),
    promotedMemoryIds: v.optional(v.array(v.string())),
    suggestionIds: v.optional(v.array(v.string())),
    promotedMemoryCount: v.optional(v.number()),
    suggestedMemoryCount: v.optional(v.number()),
    queryPerformanceUpdateCount: v.optional(v.number()),
    retrievalStats: v.optional(retrievalStatsValidator),
  },
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    await ctx.db.patch(args.runId, {
      status: args.status,
      promptVersion: args.promptVersion,
      model: args.model,
      summary: args.summary,
      ignoredReason: args.ignoredReason,
      error: args.error,
      promotedMemoryIds: args.promotedMemoryIds,
      suggestionIds: args.suggestionIds,
      promotedMemoryCount: args.promotedMemoryCount ?? 0,
      suggestedMemoryCount: args.suggestedMemoryCount ?? 0,
      queryPerformanceUpdateCount: args.queryPerformanceUpdateCount ?? 0,
      retrievalStats: args.retrievalStats,
      completedAt: args.status === "failed" ? undefined : now,
      updatedAt: now,
    });

    const eventStatus =
      args.status === "completed"
        ? "processed"
        : args.status === "ignored"
          ? "ignored"
          : "failed";
    const eventIdsToFinalize = new Set<Id<"memoryWorkflowEvents">>([
      args.eventId,
      ...(args.batchEventIds ?? []),
    ]);
    for (const targetEventId of eventIdsToFinalize) {
      const targetEvent = await ctx.db.get(targetEventId);
      if (!targetEvent) {
        continue;
      }
      await ctx.db.patch(targetEventId, {
        status: eventStatus,
        processedAt: eventStatus === "failed" ? undefined : now,
        error: args.error,
      });
    }
  },
});

export const deferMemoryBatchFallbackEventsInternal = internalMutation({
  args: {
    runId: v.id("memoryEvaluatorRuns"),
    eventId: v.id("memoryWorkflowEvents"),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    await ctx.db.patch(args.runId, {
      status: "failed",
      error: args.reason,
      completedAt: undefined,
      updatedAt: now,
    });
    const eventIds = new Set<Id<"memoryWorkflowEvents">>([
      args.eventId,
      ...(args.batchEventIds ?? []),
    ]);
    for (const targetEventId of eventIds) {
      const targetEvent = await ctx.db.get(targetEventId);
      if (!targetEvent) continue;
      await ctx.db.patch(targetEventId, {
        status: "pending",
        processedAt: undefined,
        evaluatorWorkflowId: undefined,
        error: undefined,
      });
    }
  },
});

export const resetMemoryWorkflowEventInternal = internalMutation({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
  },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (!event) {
      return { reset: false };
    }

    await ctx.db.patch(eventId, {
      status: "pending",
      processedAt: undefined,
      evaluatorWorkflowId: undefined,
      error: undefined,
    });
    return { reset: true };
  },
});

export const listMemoryWorkflowEventsForWorkspaceInternal = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { workspaceId, limit }) => {
    return await ctx.db
      .query("memoryWorkflowEvents")
      .withIndex("by_workspace_occurred_at", (q) =>
        q.eq("workspaceId", workspaceId)
      )
      .order("desc")
      .take(toListLimit(limit));
  },
});

export const buildMemoryEvaluationPlanInternal = internalAction({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
  },
  handler: async (ctx, { eventId }): Promise<MemoryEvaluationPlan> => {
    const event = await ctx.runQuery(
      internal.evaluator.getMemoryWorkflowEventByIdInternal,
      {
        eventId,
      }
    );

    if (!event) {
      return {
        status: "ignored",
        ignoredReason: "missing_event",
        summary: "Memory evaluator event no longer exists.",
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        drafts: [],
        queryPerformanceUpdates: [],
        retrievalStats: {
          relevantMemories: 0,
          semanticMatches: 0,
          matchedQueries: 0,
        },
      };
    }

    if (
      event.eventType === "style_backfill_completed" ||
      event.eventType === "style_content_backfill_completed" ||
      event.eventType === "style_content_batch_ready" ||
      event.eventType === "style_edit_diff_captured"
    ) {
      return await ctx.runAction(
        internal.styleAnalysisActions.buildStyleAnalysisPlan,
        {
          eventId: event._id,
        }
      );
    }

    if (!event.prospectId) {
      return {
        status: "ignored",
        ignoredReason: "no_prospect_context",
        summary: `Event ${event.eventType} has no prospect context for learning.`,
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        drafts: [],
        queryPerformanceUpdates: [],
        retrievalStats: {
          relevantMemories: 0,
          semanticMatches: 0,
          matchedQueries: 0,
        },
      };
    }

    const prospect = await ctx.runQuery(
      internal.prospects.getProspectInternal,
      {
        prospectId: event.prospectId,
      }
    );
    const workspace = prospect
      ? await ctx.runQuery(internal.workspaces.getById, {
          workspaceId: prospect.workspaceId,
        })
      : null;

    if (
      !prospect ||
      !workspace ||
      !isCurrentTargetingLearning(event, workspace)
    ) {
      return {
        status: "ignored",
        ignoredReason: "missing_workspace_or_prospect",
        summary: `Event ${event.eventType} is missing workspace or prospect state.`,
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        drafts: [],
        queryPerformanceUpdates: [],
        retrievalStats: {
          relevantMemories: 0,
          semanticMatches: 0,
          matchedQueries: 0,
        },
      };
    }

    const hasValidatedQualificationEvidence = isUsableQualificationVerification(
      prospect.qualificationVerification
    );
    const matchedKeywords = hasValidatedQualificationEvidence
      ? coerceStringArray(prospect.qualificationVerification?.discoveryQueries)
      : [];

    switch (event.eventType) {
      case "qualification_completed": {
        if (!hasValidatedQualificationEvidence) {
          return {
            status: "ignored",
            ignoredReason: "qualification_evidence_not_validated",
            summary:
              "Qualification learning was skipped because no persisted source completed validation.",
            promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
            drafts: [],
            queryPerformanceUpdates: [],
            retrievalStats: {
              relevantMemories: 0,
              semanticMatches: 0,
              matchedQueries: 0,
            },
          };
        }
        const verifiedEvidenceHighlights =
          extractVerifiedQualificationEvidenceHighlights(prospect);
        const learningContext = await ctx.runAction(
          internal.memory.getQualificationLearningContextInternal,
          {
            workspaceId: String(workspace._id),
            userId: String(workspace.userId),
            prospectId: String(prospect._id),
            title: prospect.title,
            briefIntro: prospect.briefIntro,
            matchedKeywords,
            evidenceHighlights: verifiedEvidenceHighlights,
          }
        );
        const distillation = await distillQualificationLearningDetailed({
          workspaceName: workspace.name,
          workspaceDescription: workspace.description,
          useCaseKey: workspace.useCaseKey,
          prospectName:
            prospect.displayName || prospect.title || "Unknown prospect",
          prospectTitle: prospect.title,
          matchedKeywords,
          score:
            typeof event.payload?.score === "number"
              ? event.payload.score
              : (prospect.qualificationScore ?? 0),
          qualified:
            (isRecord(event.payload) && event.payload.qualified === true) ||
            prospect.qualificationStatus === "qualified",
          reasoning:
            (isRecord(event.payload)
              ? getStringProperty(event.payload, "reasoning")
              : undefined) ||
            prospect.matchReason ||
            "No reasoning recorded",
          evidenceHighlights: verifiedEvidenceHighlights,
          priorMemoryContext: learningContext.relevantMemories,
          similarQualifiedCases: learningContext.similarQualifiedCases,
          similarDisqualifiedCases: learningContext.similarDisqualifiedCases,
        });
        const queryPerformanceUpdates =
          await resolveMatchedQueryPerformanceUpdates(ctx, {
            workspaceId: workspace._id,
            matchedKeywords,
            qualifiedCountDelta:
              prospect.qualificationStatus === "qualified" ? 1 : undefined,
            lastUsedAt: getCurrentUTCTimestamp(),
          });

        return {
          status: "apply",
          summary: `Qualification evaluator distilled ${distillation.drafts.length} reusable lesson(s).`,
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          model: distillation.telemetry.model,
          workspaceId: String(workspace._id),
          drafts: distillation.drafts.map((draft) => ({
            source: "qualification",
            category: draft.category,
            title: draft.title,
            summary: draft.summary,
            confidence: draft.confidence,
            impactScore: draft.impactScore ?? 0.5,
            prospectId: String(prospect._id),
            signals: draft.signals ?? [],
            evidence: draft.evidence ?? [],
            relatedQueries: draft.relatedQueries ?? matchedKeywords,
            narrative: draft.narrative ?? draft.summary,
          })),
          queryPerformanceUpdates,
          retrievalStats: {
            relevantMemories: learningContext.relevantMemories.length,
            semanticMatches:
              learningContext.similarQualifiedCases.length +
              learningContext.similarDisqualifiedCases.length,
            matchedQueries: queryPerformanceUpdates.length,
          },
          telemetry: buildTelemetryPayload({
            event,
            model: distillation.telemetry.model,
            request: distillation.telemetry.request,
            response: distillation.telemetry.response,
            providerMetadata: distillation.telemetry.providerMetadata,
            usage: distillation.telemetry.usage,
          }),
        };
      }

      case "enrichment_completed": {
        const relatedMemoryContext = await ctx.runQuery(
          internal.memory.findRelevantBuiltInAgentMemoriesInternal,
          {
            userId: String(workspace.userId),
            workspaceId: String(workspace._id),
            query: [
              prospect.title || "",
              prospect.briefIntro || "",
              prospect.finance?.displayValue || "",
              ...extractPainPoints(prospect),
            ]
              .filter((value) => value.length > 0)
              .join(" "),
            limit: 5,
          }
        );
        const distillation = await distillEnrichmentLearningDetailed({
          workspaceName: workspace.name,
          workspaceDescription: workspace.description,
          useCaseKey: workspace.useCaseKey,
          prospectName:
            prospect.displayName || prospect.title || "Unknown prospect",
          prospectTitle: prospect.title,
          prospectType: prospect.prospectType,
          briefIntro: prospect.briefIntro,
          financeSummary: prospect.finance?.displayValue,
          painPoints: extractPainPoints(prospect),
          relatedMemoryContext: relatedMemoryContext.map(
            (memory: { promptLine: string }) => memory.promptLine
          ),
        });

        return {
          status: "apply",
          summary: `Enrichment evaluator distilled ${distillation.drafts.length} reusable lesson(s).`,
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          model: distillation.telemetry.model,
          workspaceId: String(workspace._id),
          drafts: distillation.drafts.map((draft) => ({
            source: "enrichment",
            category: draft.category,
            title: draft.title,
            summary: draft.summary,
            confidence: draft.confidence,
            impactScore: draft.impactScore ?? 0.5,
            prospectId: String(prospect._id),
            signals: draft.signals ?? [],
            evidence: draft.evidence ?? [],
            relatedQueries: draft.relatedQueries ?? matchedKeywords,
            narrative: draft.narrative ?? draft.summary,
          })),
          queryPerformanceUpdates: [],
          retrievalStats: {
            relevantMemories: relatedMemoryContext.length,
            semanticMatches: 0,
            matchedQueries: matchedKeywords.length,
          },
          telemetry: buildTelemetryPayload({
            event,
            model: distillation.telemetry.model,
            request: distillation.telemetry.request,
            response: distillation.telemetry.response,
            providerMetadata: distillation.telemetry.providerMetadata,
            usage: distillation.telemetry.usage,
          }),
        };
      }

      case "prospect_responded":
      case "prospect_converted":
      case "outreach_plan_abandoned":
      case "outreach_task_completed":
      case "outreach_task_failed":
      case "prospect_archived": {
        if (event.eventType === "prospect_archived") {
          const previousStatus = isRecord(event.payload)
            ? getStringProperty(event.payload, "previousStatus")
            : undefined;
          if (
            previousStatus !== "contacted" &&
            previousStatus !== "in_progress" &&
            previousStatus !== "converted"
          ) {
            return {
              status: "ignored",
              ignoredReason: "archive_without_outreach_context",
              summary:
                "Archived prospect did not have prior outreach context, so no outreach learning was promoted.",
              promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
              drafts: [],
              queryPerformanceUpdates: [],
              retrievalStats: {
                relevantMemories: 0,
                semanticMatches: 0,
                matchedQueries: matchedKeywords.length,
              },
            };
          }
        }

        const outreachContext = await ctx.runAction(
          internal.memory.getOutreachLearningContextInternal,
          {
            workspaceId: String(workspace._id),
            userId: String(workspace.userId),
            platform: prospect.platform,
            title: prospect.title,
            briefIntro: prospect.briefIntro,
            painPoints: extractPainPoints(prospect),
            matchedKeywords,
            finance: prospect.finance?.displayValue,
          }
        );
        const plan = event.planId
          ? await ctx.runQuery(internal.outreach.getPlanInternal, {
              planId: event.planId,
            })
          : null;
        const fallbackPlan =
          !plan && event.prospectId
            ? await ctx.runQuery(
                internal.evaluator.getLatestPlanForProspectInternal,
                {
                  prospectId: event.prospectId,
                }
              )
            : null;
        const planDoc = plan?.plan ?? fallbackPlan;
        const task = event.taskId
          ? await ctx.runQuery(internal.outreach.getTaskInternal, {
              taskId: event.taskId,
            })
          : null;
        const outcome =
          event.eventType === "prospect_converted"
            ? "converted"
            : event.eventType === "prospect_responded"
              ? "responded"
              : event.eventType === "outreach_plan_abandoned"
                ? "plan_abandoned"
                : event.eventType === "outreach_task_completed"
                  ? "task_completed"
                  : event.eventType === "outreach_task_failed"
                    ? "task_failed"
                    : "archived";
        const distillation = await distillOutreachLearningDetailed({
          workspaceName: workspace.name,
          workspaceDescription: workspace.description,
          useCaseKey: workspace.useCaseKey,
          prospectName:
            prospect.displayName || prospect.title || "Unknown prospect",
          prospectTitle: prospect.title,
          briefIntro: prospect.briefIntro,
          financeSummary: prospect.finance?.displayValue,
          painPoints: extractPainPoints(prospect),
          matchedKeywords,
          outcome,
          planRationale: planDoc?.strategy.rationale,
          planTone: planDoc?.strategy.tone,
          taskType: task?.type,
          taskContent: extractTaskContent(task),
          responseText: extractTaskResponseText(task),
          failureReason: extractTaskFailureReason(task),
          relevantMemories: outreachContext.relevantMemories,
          winningPatterns: outreachContext.winningPatterns,
          objections: outreachContext.objections,
          similarCases: outreachContext.similarCases,
        });
        const queryPerformanceUpdates =
          await resolveMatchedQueryPerformanceUpdates(ctx, {
            workspaceId: workspace._id,
            matchedKeywords,
            replyCountDelta:
              event.eventType === "prospect_responded" ? 1 : undefined,
            convertedCountDelta:
              event.eventType === "prospect_converted" ? 1 : undefined,
            lastUsedAt: getCurrentUTCTimestamp(),
          });

        return {
          status: "apply",
          summary: `Outreach evaluator distilled ${distillation.drafts.length} reusable lesson(s).`,
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          model: distillation.telemetry.model,
          workspaceId: String(workspace._id),
          drafts: distillation.drafts.map((draft) => ({
            source: "outreach",
            category: draft.category,
            title: draft.title,
            summary: draft.summary,
            confidence: draft.confidence,
            impactScore: draft.impactScore ?? 0.5,
            prospectId: String(prospect._id),
            planId: planDoc ? String(planDoc._id) : undefined,
            taskId: task ? String(task._id) : undefined,
            threadId: planDoc?.threadId,
            signals: draft.signals ?? [],
            evidence: draft.evidence ?? [],
            relatedQueries: draft.relatedQueries ?? matchedKeywords,
            narrative: draft.narrative ?? draft.summary,
          })),
          queryPerformanceUpdates,
          retrievalStats: {
            relevantMemories: outreachContext.relevantMemories.length,
            semanticMatches:
              outreachContext.winningPatterns.length +
              outreachContext.objections.length +
              outreachContext.similarCases.length,
            matchedQueries: queryPerformanceUpdates.length,
          },
          telemetry: buildTelemetryPayload({
            event,
            model: distillation.telemetry.model,
            request: distillation.telemetry.request,
            response: distillation.telemetry.response,
            providerMetadata: distillation.telemetry.providerMetadata,
            usage: distillation.telemetry.usage,
          }),
        };
      }

      case "outreach_plan_approved":
      case "outreach_task_approved":
        return {
          status: "ignored",
          ignoredReason: "audit_only_event",
          summary: `Event ${event.eventType} is retained for auditability and downstream UX, but it is not promoted until stronger outcome evidence exists.`,
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          drafts: [],
          queryPerformanceUpdates: [],
          retrievalStats: {
            relevantMemories: 0,
            semanticMatches: 0,
            matchedQueries: matchedKeywords.length,
          },
        };

      default:
        return {
          status: "ignored",
          ignoredReason: "unsupported_event_type",
          summary: `Event ${event.eventType} is not handled by the memory evaluator.`,
          promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
          drafts: [],
          queryPerformanceUpdates: [],
          retrievalStats: {
            relevantMemories: 0,
            semanticMatches: 0,
            matchedQueries: matchedKeywords.length,
          },
        };
    }
  },
});

export const buildQualificationBatchMemoryEvaluationPlanInternal =
  internalAction({
    args: {
      eventIds: v.array(v.id("memoryWorkflowEvents")),
    },
    handler: async (ctx, { eventIds }): Promise<MemoryEvaluationPlan> => {
      const emptyPlan = (
        ignoredReason: string,
        summary: string
      ): MemoryEvaluationPlan => ({
        status: "ignored",
        ignoredReason,
        summary,
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        drafts: [],
        queryPerformanceUpdates: [],
        retrievalStats: {
          relevantMemories: 0,
          semanticMatches: 0,
          matchedQueries: 0,
        },
      });

      if (eventIds.length === 0) {
        return emptyPlan(
          "empty_batch",
          "Qualification batch contained no events."
        );
      }

      const events = (
        await Promise.all(
          eventIds.map((eventId) =>
            ctx.runQuery(
              internal.evaluator.getMemoryWorkflowEventByIdInternal,
              { eventId }
            )
          )
        )
      ).filter(
        (
          event: Doc<"memoryWorkflowEvents"> | null
        ): event is Doc<"memoryWorkflowEvents"> =>
          event !== null && event.eventType === "qualification_completed"
      );

      if (events.length === 0) {
        return emptyPlan(
          "missing_events",
          "Qualification batch events no longer exist."
        );
      }

      const workspace = await ctx.runQuery(internal.workspaces.getById, {
        workspaceId: events[0].workspaceId,
      });
      if (!workspace) {
        return emptyPlan(
          "missing_workspace",
          "Workspace no longer exists for qualification batch."
        );
      }

      const validEntries: Array<{
        event: Doc<"memoryWorkflowEvents">;
        prospect: Doc<"prospects">;
        matchedKeywords: string[];
        score: number;
        qualified: boolean;
        reasoning: string;
        evidenceHighlights: string[];
      }> = [];

      for (const event of events) {
        if (event.workspaceId !== workspace._id || !event.prospectId) {
          continue;
        }
        if (!isCurrentTargetingLearning(event, workspace)) {
          continue;
        }
        const prospect = await ctx.runQuery(
          internal.prospects.getProspectInternal,
          { prospectId: event.prospectId }
        );
        if (!prospect || prospect.workspaceId !== workspace._id) {
          continue;
        }
        if (
          !isUsableQualificationVerification(prospect.qualificationVerification)
        ) {
          continue;
        }
        const matchedKeywords = coerceStringArray(
          prospect.qualificationVerification?.discoveryQueries
        );
        // Use the prospect's current status so prospects demoted by an audit
        // during the batch buffer window are never credited as qualified.
        const qualified = prospect.qualificationStatus === "qualified";
        const score =
          isRecord(event.payload) && typeof event.payload.score === "number"
            ? event.payload.score
            : (prospect.qualificationScore ?? 0);
        const reasoning =
          (isRecord(event.payload)
            ? getStringProperty(event.payload, "reasoning")
            : undefined) ||
          prospect.matchReason ||
          "No reasoning recorded";
        validEntries.push({
          event,
          prospect,
          matchedKeywords,
          score,
          qualified,
          reasoning,
          evidenceHighlights:
            extractVerifiedQualificationEvidenceHighlights(prospect),
        });
      }

      if (validEntries.length === 0) {
        return emptyPlan(
          "no_valid_qualification_events_in_batch",
          `Skipped batch of ${events.length} qualification event(s) because none had current targeting and validated evidence.`
        );
      }

      if (validEntries.length === 1) {
        return await ctx.runAction(
          internal.evaluator.buildMemoryEvaluationPlanInternal,
          { eventId: validEntries[0].event._id }
        );
      }

      const keywordStats = new Map<
        string,
        { keyword: string; total: number; qualified: number }
      >();
      let qualifiedCount = 0;
      let scoreSum = 0;
      const qualifiedSamples: Array<{
        title?: string;
        score: number;
        matchedKeywords: string[];
        reasoning: string;
        evidenceHighlights?: string[];
      }> = [];
      const disqualifiedSamples: Array<{
        title?: string;
        score: number;
        matchedKeywords: string[];
        reasoning: string;
      }> = [];

      for (const entry of validEntries) {
        scoreSum += entry.score;
        if (entry.qualified) {
          qualifiedCount += 1;
          qualifiedSamples.push({
            title: entry.prospect.title,
            score: entry.score,
            matchedKeywords: entry.matchedKeywords,
            reasoning: entry.reasoning,
            evidenceHighlights: entry.evidenceHighlights,
          });
        } else {
          disqualifiedSamples.push({
            title: entry.prospect.title,
            score: entry.score,
            matchedKeywords: entry.matchedKeywords,
            reasoning: entry.reasoning,
          });
        }

        const seenCanonicalHashesForProspect = new Set<string>();
        for (const rawKeyword of entry.matchedKeywords) {
          const normalized = rawKeyword.trim();
          if (!normalized) continue;
          const canonicalHash = buildKeywordCanonicalRecord({
            type: "social_query",
            value: normalized,
          }).canonicalHash;
          if (seenCanonicalHashesForProspect.has(canonicalHash)) continue;
          seenCanonicalHashesForProspect.add(canonicalHash);
          const existing = keywordStats.get(canonicalHash) ?? {
            keyword: normalized,
            total: 0,
            qualified: 0,
          };
          existing.total += 1;
          if (entry.qualified) {
            existing.qualified += 1;
          }
          keywordStats.set(canonicalHash, existing);
        }
      }

      const topMatchedKeywords = [...keywordStats.values()].sort(
        (left, right) =>
          right.qualified - left.qualified || right.total - left.total
      );
      const priorMemoryContext = await ctx.runQuery(
        internal.memory.findRelevantBuiltInAgentMemoriesInternal,
        {
          userId: String(workspace.userId),
          workspaceId: String(workspace._id),
          query: [
            workspace.description,
            ...topMatchedKeywords.slice(0, 8).map((item) => item.keyword),
          ]
            .filter(Boolean)
            .join(" "),
          limit: 6,
        }
      );

      const distillation = await distillQualificationBatchLearningDetailed({
        workspaceName: workspace.name,
        workspaceDescription: workspace.description,
        useCaseKey: workspace.useCaseKey,
        totalChecked: validEntries.length,
        qualifiedCount,
        disqualifiedCount: validEntries.length - qualifiedCount,
        averageScore: scoreSum / validEntries.length,
        topMatchedKeywords,
        qualifiedSamples,
        disqualifiedSamples,
        priorMemoryContext: priorMemoryContext.map(
          (memory: { promptLine: string }) => memory.promptLine
        ),
      });

      const now = getCurrentUTCTimestamp();
      const qualifiedKeywords = topMatchedKeywords
        .filter((item) => item.qualified > 0)
        .map((item) => item.keyword);
      const baseQueryUpdates = await resolveMatchedQueryPerformanceUpdates(
        ctx,
        {
          workspaceId: workspace._id,
          matchedKeywords: qualifiedKeywords,
          lastUsedAt: now,
        }
      );
      const qualifiedCountByCanonicalHash = new Map<string, number>();
      for (const item of topMatchedKeywords) {
        if (item.qualified <= 0) continue;
        const canonical = buildKeywordCanonicalRecord({
          type: "social_query",
          value: item.keyword,
        });
        qualifiedCountByCanonicalHash.set(
          canonical.canonicalHash,
          (qualifiedCountByCanonicalHash.get(canonical.canonicalHash) ?? 0) +
            item.qualified
        );
      }
      const queryPerformanceUpdates = baseQueryUpdates.map((update) => ({
        ...update,
        qualifiedCountDelta:
          qualifiedCountByCanonicalHash.get(update.canonicalHash) ?? undefined,
      }));

      const relatedQueries = topMatchedKeywords
        .slice(0, 5)
        .map((item) => item.keyword);

      return {
        status: "apply",
        summary: `Qualification batch evaluator distilled ${distillation.drafts.length} reusable lesson(s) from ${validEntries.length} prospect(s).`,
        promptVersion: MEMORY_EVALUATOR_PROMPT_VERSION,
        model: distillation.telemetry.model,
        workspaceId: String(workspace._id),
        drafts: distillation.drafts.map((draft) => ({
          source: "qualification",
          category: draft.category,
          title: draft.title,
          summary: draft.summary,
          confidence: draft.confidence,
          impactScore: draft.impactScore ?? 0.5,
          prospectId: undefined,
          signals: draft.signals ?? [],
          evidence: draft.evidence ?? [],
          relatedQueries: draft.relatedQueries ?? relatedQueries,
          narrative: draft.narrative ?? draft.summary,
        })),
        queryPerformanceUpdates,
        retrievalStats: {
          relevantMemories: priorMemoryContext.length,
          semanticMatches: 0,
          matchedQueries: queryPerformanceUpdates.length,
        },
        telemetry: buildTelemetryPayload({
          event: validEntries[0].event,
          model: distillation.telemetry.model,
          request: {
            batchSize: validEntries.length,
            eventIds: validEntries.map((entry) => String(entry.event._id)),
            distillation: distillation.telemetry.request,
          },
          response: distillation.telemetry.response,
          providerMetadata: distillation.telemetry.providerMetadata,
          usage: distillation.telemetry.usage,
        }),
      };
    },
  });

type PreparedQualificationBatchDistillation =
  | {
      status: "ignored";
      ignoredReason: string;
      summary: string;
      retrievalStats: {
        relevantMemories: number;
        semanticMatches: number;
        matchedQueries: number;
      };
    }
  | {
      status: "ready";
      workspaceId: string;
      userId: string;
      primaryEventId: Id<"memoryWorkflowEvents">;
      validEventIds: Id<"memoryWorkflowEvents">[];
      relatedQueries: string[];
      queryPerformanceUpdates: MemoryEvaluationPlan["queryPerformanceUpdates"];
      retrievalStats: {
        relevantMemories: number;
        semanticMatches: number;
        matchedQueries: number;
      };
      promptArgs: {
        workspaceName: string;
        workspaceDescription: string;
        useCaseKey?: WorkspaceUseCaseKey;
        totalChecked: number;
        qualifiedCount: number;
        disqualifiedCount: number;
        averageScore: number;
        topMatchedKeywords: Array<{
          keyword: string;
          total: number;
          qualified: number;
        }>;
        qualifiedSamples: Array<{
          title?: string;
          score: number;
          matchedKeywords: string[];
          reasoning: string;
          evidenceHighlights?: string[];
        }>;
        disqualifiedSamples: Array<{
          title?: string;
          score: number;
          matchedKeywords: string[];
          reasoning: string;
        }>;
        priorMemoryContext: string[];
      };
    };

type PreparedEnrichmentDistillation =
  | {
      status: "ignored";
      ignoredReason: string;
      summary: string;
      retrievalStats: {
        relevantMemories: number;
        semanticMatches: number;
        matchedQueries: number;
      };
    }
  | {
      status: "ready";
      workspaceId: string;
      userId: string;
      prospectId: string;
      relatedQueries: string[];
      retrievalStats: {
        relevantMemories: number;
        semanticMatches: number;
        matchedQueries: number;
      };
      promptArgs: {
        workspaceName: string;
        workspaceDescription: string;
        useCaseKey?: WorkspaceUseCaseKey;
        prospectName: string;
        prospectTitle?: string;
        prospectType?: string;
        briefIntro?: string;
        financeSummary?: string;
        painPoints: string[];
        relatedMemoryContext: string[];
      };
    };

export const prepareQualificationBatchMemoryDistillationInternal =
  internalAction({
    args: {
      eventIds: v.array(v.id("memoryWorkflowEvents")),
    },
    handler: async (
      ctx,
      { eventIds }
    ): Promise<PreparedQualificationBatchDistillation> => {
      const emptyStats = {
        relevantMemories: 0,
        semanticMatches: 0,
        matchedQueries: 0,
      };
      if (eventIds.length === 0) {
        return {
          status: "ignored" as const,
          ignoredReason: "empty_batch",
          summary: "Qualification batch contained no events.",
          retrievalStats: emptyStats,
        };
      }

      const events = (
        await Promise.all(
          eventIds.map((eventId) =>
            ctx.runQuery(
              internal.evaluator.getMemoryWorkflowEventByIdInternal,
              { eventId }
            )
          )
        )
      ).filter(
        (
          event: Doc<"memoryWorkflowEvents"> | null
        ): event is Doc<"memoryWorkflowEvents"> =>
          event !== null && event.eventType === "qualification_completed"
      );
      if (events.length === 0) {
        return {
          status: "ignored" as const,
          ignoredReason: "missing_events",
          summary: "Qualification batch events no longer exist.",
          retrievalStats: emptyStats,
        };
      }

      const workspace = await ctx.runQuery(internal.workspaces.getById, {
        workspaceId: events[0].workspaceId,
      });
      if (!workspace) {
        return {
          status: "ignored" as const,
          ignoredReason: "missing_workspace",
          summary: "Workspace no longer exists for qualification batch.",
          retrievalStats: emptyStats,
        };
      }

      const validEntries: Array<{
        event: Doc<"memoryWorkflowEvents">;
        prospect: Doc<"prospects">;
        matchedKeywords: string[];
        score: number;
        qualified: boolean;
        reasoning: string;
        evidenceHighlights: string[];
      }> = [];

      for (const event of events) {
        if (event.workspaceId !== workspace._id || !event.prospectId) {
          continue;
        }
        if (!isCurrentTargetingLearning(event, workspace)) {
          continue;
        }
        const prospect = await ctx.runQuery(
          internal.prospects.getProspectInternal,
          { prospectId: event.prospectId }
        );
        if (!prospect || prospect.workspaceId !== workspace._id) {
          continue;
        }
        if (
          !isUsableQualificationVerification(prospect.qualificationVerification)
        ) {
          continue;
        }
        const matchedKeywords = coerceStringArray(
          prospect.qualificationVerification?.discoveryQueries
        );
        const qualified = prospect.qualificationStatus === "qualified";
        const score =
          isRecord(event.payload) && typeof event.payload.score === "number"
            ? event.payload.score
            : (prospect.qualificationScore ?? 0);
        const reasoning =
          (isRecord(event.payload)
            ? getStringProperty(event.payload, "reasoning")
            : undefined) ||
          prospect.matchReason ||
          "No reasoning recorded";
        validEntries.push({
          event,
          prospect,
          matchedKeywords,
          score,
          qualified,
          reasoning,
          evidenceHighlights:
            extractVerifiedQualificationEvidenceHighlights(prospect),
        });
      }

      if (validEntries.length === 0) {
        return {
          status: "ignored" as const,
          ignoredReason: "no_valid_qualification_events_in_batch",
          summary: `Skipped batch of ${events.length} qualification event(s) because none had current targeting and validated evidence.`,
          retrievalStats: emptyStats,
        };
      }

      const keywordStats = new Map<
        string,
        { keyword: string; total: number; qualified: number }
      >();
      let qualifiedCount = 0;
      let scoreSum = 0;
      const qualifiedSamples: Array<{
        title?: string;
        score: number;
        matchedKeywords: string[];
        reasoning: string;
        evidenceHighlights?: string[];
      }> = [];
      const disqualifiedSamples: Array<{
        title?: string;
        score: number;
        matchedKeywords: string[];
        reasoning: string;
      }> = [];

      for (const entry of validEntries) {
        scoreSum += entry.score;
        if (entry.qualified) {
          qualifiedCount += 1;
          qualifiedSamples.push({
            title: entry.prospect.title,
            score: entry.score,
            matchedKeywords: entry.matchedKeywords,
            reasoning: entry.reasoning,
            evidenceHighlights: entry.evidenceHighlights,
          });
        } else {
          disqualifiedSamples.push({
            title: entry.prospect.title,
            score: entry.score,
            matchedKeywords: entry.matchedKeywords,
            reasoning: entry.reasoning,
          });
        }

        const seenCanonicalHashesForProspect = new Set<string>();
        for (const rawKeyword of entry.matchedKeywords) {
          const normalized = rawKeyword.trim();
          if (!normalized) continue;
          const canonicalHash = buildKeywordCanonicalRecord({
            type: "social_query",
            value: normalized,
          }).canonicalHash;
          if (seenCanonicalHashesForProspect.has(canonicalHash)) continue;
          seenCanonicalHashesForProspect.add(canonicalHash);
          const existing = keywordStats.get(canonicalHash) ?? {
            keyword: normalized,
            total: 0,
            qualified: 0,
          };
          existing.total += 1;
          if (entry.qualified) {
            existing.qualified += 1;
          }
          keywordStats.set(canonicalHash, existing);
        }
      }

      const topMatchedKeywords = [...keywordStats.values()].sort(
        (left, right) =>
          right.qualified - left.qualified || right.total - left.total
      );
      const priorMemoryContext = await ctx.runQuery(
        internal.memory.findRelevantBuiltInAgentMemoriesInternal,
        {
          userId: String(workspace.userId),
          workspaceId: String(workspace._id),
          query: [
            workspace.description,
            ...topMatchedKeywords.slice(0, 8).map((item) => item.keyword),
          ]
            .filter(Boolean)
            .join(" "),
          limit: 6,
        }
      );

      const now = getCurrentUTCTimestamp();
      const qualifiedKeywords = topMatchedKeywords
        .filter((item) => item.qualified > 0)
        .map((item) => item.keyword);
      const baseQueryUpdates = await resolveMatchedQueryPerformanceUpdates(
        ctx,
        {
          workspaceId: workspace._id,
          matchedKeywords: qualifiedKeywords,
          lastUsedAt: now,
        }
      );
      const qualifiedCountByCanonicalHash = new Map<string, number>();
      for (const item of topMatchedKeywords) {
        if (item.qualified <= 0) continue;
        const canonical = buildKeywordCanonicalRecord({
          type: "social_query",
          value: item.keyword,
        });
        qualifiedCountByCanonicalHash.set(
          canonical.canonicalHash,
          (qualifiedCountByCanonicalHash.get(canonical.canonicalHash) ?? 0) +
            item.qualified
        );
      }
      const queryPerformanceUpdates = baseQueryUpdates.map((update) => ({
        ...update,
        qualifiedCountDelta:
          qualifiedCountByCanonicalHash.get(update.canonicalHash) ?? undefined,
      }));

      return {
        status: "ready" as const,
        workspaceId: String(workspace._id),
        userId: String(workspace.userId),
        primaryEventId: validEntries[0].event._id,
        validEventIds: validEntries.map((entry) => entry.event._id),
        relatedQueries: topMatchedKeywords
          .slice(0, 5)
          .map((item) => item.keyword),
        queryPerformanceUpdates,
        retrievalStats: {
          relevantMemories: priorMemoryContext.length,
          semanticMatches: 0,
          matchedQueries: queryPerformanceUpdates.length,
        },
        promptArgs: {
          workspaceName: workspace.name,
          workspaceDescription: workspace.description,
          useCaseKey: workspace.useCaseKey,
          totalChecked: validEntries.length,
          qualifiedCount,
          disqualifiedCount: validEntries.length - qualifiedCount,
          averageScore: scoreSum / validEntries.length,
          topMatchedKeywords,
          qualifiedSamples,
          disqualifiedSamples,
          priorMemoryContext: priorMemoryContext.map(
            (memory: { promptLine: string }) => memory.promptLine
          ),
        },
      };
    },
  });

export const prepareEnrichmentMemoryDistillationInternal = internalAction({
  args: {
    eventId: v.id("memoryWorkflowEvents"),
  },
  handler: async (
    ctx,
    { eventId }
  ): Promise<PreparedEnrichmentDistillation> => {
    const emptyStats = {
      relevantMemories: 0,
      semanticMatches: 0,
      matchedQueries: 0,
    };
    const event = await ctx.runQuery(
      internal.evaluator.getMemoryWorkflowEventByIdInternal,
      { eventId }
    );
    if (!event || !event.prospectId) {
      return {
        status: "ignored" as const,
        ignoredReason: "missing_event_or_prospect",
        summary: "Enrichment memory event is missing prospect context.",
        retrievalStats: emptyStats,
      };
    }
    const prospect = await ctx.runQuery(
      internal.prospects.getProspectInternal,
      { prospectId: event.prospectId }
    );
    const workspace = prospect
      ? await ctx.runQuery(internal.workspaces.getById, {
          workspaceId: prospect.workspaceId,
        })
      : null;
    if (
      !prospect ||
      !workspace ||
      !isCurrentTargetingLearning(event, workspace)
    ) {
      return {
        status: "ignored" as const,
        ignoredReason: "missing_workspace_or_prospect",
        summary: `Event ${event.eventType} is missing workspace or prospect state.`,
        retrievalStats: emptyStats,
      };
    }
    const matchedKeywords = isUsableQualificationVerification(
      prospect.qualificationVerification
    )
      ? coerceStringArray(prospect.qualificationVerification?.discoveryQueries)
      : [];
    const painPoints = extractPainPoints(prospect);
    const relatedMemoryContext = await ctx.runQuery(
      internal.memory.findRelevantBuiltInAgentMemoriesInternal,
      {
        userId: String(workspace.userId),
        workspaceId: String(workspace._id),
        query: [
          prospect.title || "",
          prospect.briefIntro || "",
          prospect.finance?.displayValue || "",
          ...painPoints,
        ]
          .filter((value) => value.length > 0)
          .join(" "),
        limit: 5,
      }
    );
    return {
      status: "ready" as const,
      workspaceId: String(workspace._id),
      userId: String(workspace.userId),
      prospectId: String(prospect._id),
      relatedQueries: matchedKeywords,
      retrievalStats: {
        relevantMemories: relatedMemoryContext.length,
        semanticMatches: 0,
        matchedQueries: matchedKeywords.length,
      },
      promptArgs: {
        workspaceName: workspace.name,
        workspaceDescription: workspace.description,
        useCaseKey: workspace.useCaseKey,
        prospectName:
          prospect.displayName || prospect.title || "Unknown prospect",
        prospectTitle: prospect.title,
        prospectType: prospect.prospectType,
        briefIntro: prospect.briefIntro,
        financeSummary: prospect.finance?.displayValue,
        painPoints,
        relatedMemoryContext: relatedMemoryContext.map(
          (memory: { promptLine: string }) => memory.promptLine
        ),
      },
    };
  },
});

export const indexPromotedAgentMemoryInternal = internalAction({
  args: {
    workspaceId: v.string(),
    category: workspaceMemoryCategoryValidator,
    source: workspaceMemorySourceValidator,
    memoryId: v.string(),
    memoryText: v.string(),
    title: v.string(),
    importance: v.number(),
    prospectId: v.optional(v.string()),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 0;
    const namespace = categoryToNamespace(
      args.category as WorkspaceMemoryCategory
    );
    const key = [
      "workspace-memory",
      args.workspaceId,
      namespace,
      createStableHash(args.memoryText),
    ].join(":");

    const indexResult = await indexWorkspaceMemoryDocument(ctx, {
      workspaceId: args.workspaceId,
      namespace,
      key,
      title: args.title,
      text: args.memoryText,
      importance: args.importance,
      prospectId: args.prospectId,
      memoryItemId: args.memoryId,
      category: args.category,
      source: args.source,
    });

    if (indexResult.indexed) {
      return { indexed: true };
    }

    const shouldRetry = indexResult.retryable && attempt < 3;
    if (shouldRetry) {
      const delayMs = 1_000 * 2 ** attempt;
      await ctx.scheduler.runAfter(
        delayMs,
        internal.evaluator.indexPromotedAgentMemoryInternal,
        {
          workspaceId: args.workspaceId,
          category: args.category,
          source: args.source,
          memoryId: args.memoryId,
          memoryText: args.memoryText,
          title: args.title,
          importance: args.importance,
          prospectId: args.prospectId,
          attempt: attempt + 1,
        }
      );
      return { indexed: false, retryScheduled: true };
    }

    evaluatorLogger.warn("Failed to index workspace memory", {
      key,
      error: indexResult.error ?? "Unknown error",
      workspaceId: String(args.workspaceId),
      category: args.category,
      source: args.source,
    });
    return {
      indexed: false,
      retryScheduled: false,
      error: indexResult.error,
    };
  },
});

export const applyMemoryEvaluationPlanInternal = internalMutation({
  args: {
    runId: v.id("memoryEvaluatorRuns"),
    eventId: v.id("memoryWorkflowEvents"),
    workspaceId: v.id("workspaces"),
    promptVersion: v.string(),
    model: v.optional(v.string()),
    summary: v.optional(v.string()),
    drafts: v.array(memoryDraftValidator),
    queryPerformanceUpdates: v.array(queryPerformanceUpdateValidator),
    retrievalStats: retrievalStatsValidator,
    telemetryRequest: v.optional(v.any()),
    telemetryResponse: v.optional(v.any()),
    telemetryProviderMetadata: v.optional(v.any()),
    telemetryUsage: v.optional(v.any()),
    isBatch: v.optional(v.boolean()),
    batchEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    finalizeRun: v.optional(v.boolean()),
    ignoredReason: v.optional(v.string()),
    styleMetadata: v.optional(
      v.object({
        platform: v.union(v.literal("twitter"), v.literal("linkedin")),
        sourceVersion: v.number(),
        sourceExternalUserId: v.string(),
        sampleCount: v.number(),
        editDiffCount: v.number(),
      })
    ),
  },
  handler: async (ctx, args) => {
    const now = getCurrentUTCTimestamp();
    const event = await ctx.db.get(args.eventId);
    if (!event) {
      throw new Error("Memory workflow event not found");
    }
    const workspace = await ctx.db.get(args.workspaceId);
    if (!workspace) {
      throw new Error("Workspace not found");
    }

    if (event.workspaceId !== args.workspaceId) {
      throw new Error("Memory evaluation event workspace mismatch");
    }
    // Idempotency guard: if this run already applied or finalized, never
    // reapply memories or query-performance deltas, and preserve its stored
    // outcome instead of turning a completed run into ignored.
    const finalizeEvents = async (
      status: "processed" | "ignored"
    ): Promise<void> => {
      const eventIdsToFinalize = new Set<Id<"memoryWorkflowEvents">>([
        args.eventId,
        ...(args.batchEventIds ?? []),
      ]);
      for (const targetEventId of eventIdsToFinalize) {
        const targetEvent = await ctx.db.get(targetEventId);
        if (!targetEvent) continue;
        await ctx.db.patch(targetEventId, {
          status,
          processedAt: now,
          error: undefined,
        });
      }
    };
    const finalizeAsIgnored = async (reason: string) => {
      if (args.finalizeRun) {
        await ctx.db.patch(args.runId, {
          status: "ignored",
          promptVersion: args.promptVersion,
          model: args.model,
          summary: args.summary,
          ignoredReason: args.ignoredReason ?? reason,
          promotedMemoryIds: [],
          suggestionIds: [],
          promotedMemoryCount: 0,
          suggestedMemoryCount: 0,
          queryPerformanceUpdateCount: 0,
          retrievalStats: args.retrievalStats,
          completedAt: now,
          updatedAt: now,
        });
        await finalizeEvents("ignored");
      }
      return {
        skipped: true,
        alreadyApplied: false,
        finalStatus: "ignored" as const,
        promotedMemoryIds: [] as string[],
        suggestionIds: [] as string[],
        promotedMemoryCount: 0,
        suggestedMemoryCount: 0,
        queryPerformanceUpdateCount: 0,
      };
    };
    const existingRun = await ctx.db.get(args.runId);
    if (
      existingRun &&
      (existingRun.planAppliedAt !== undefined ||
        existingRun.status === "completed" ||
        existingRun.status === "ignored")
    ) {
      const finalStatus =
        existingRun.status === "ignored"
          ? ("ignored" as const)
          : ("completed" as const);
      if (args.finalizeRun && existingRun.status === "running") {
        await ctx.db.patch(args.runId, {
          status: finalStatus,
          promptVersion: existingRun.promptVersion ?? args.promptVersion,
          model: existingRun.model ?? args.model,
          summary: existingRun.summary ?? args.summary,
          retrievalStats: existingRun.retrievalStats ?? args.retrievalStats,
          completedAt: existingRun.completedAt ?? now,
          updatedAt: now,
        });
        await finalizeEvents(
          finalStatus === "ignored" ? "ignored" : "processed"
        );
      }
      return {
        skipped: false,
        alreadyApplied: true,
        finalStatus,
        promotedMemoryIds: existingRun.promotedMemoryIds ?? [],
        suggestionIds: existingRun.suggestionIds ?? [],
        promotedMemoryCount: existingRun.promotedMemoryCount,
        suggestedMemoryCount: existingRun.suggestedMemoryCount,
        queryPerformanceUpdateCount: existingRun.queryPerformanceUpdateCount,
      };
    }
    if (!args.styleMetadata && !isCurrentTargetingLearning(event, workspace)) {
      return await finalizeAsIgnored(
        "Workspace targeting changed before evaluation applied."
      );
    }
    // Single-event application skips if its source prospect was deleted during
    // model evaluation. Multi-prospect batch application skips only if every
    // source prospect in the batch was removed so one deletion does not waste
    // an already-paid batch distillation.
    let batchQualifiedCountByHash: Map<string, number> | null = null;
    if (args.isBatch) {
      const sourceEvents =
        args.batchEventIds && args.batchEventIds.length > 0
          ? (
              await Promise.all(args.batchEventIds.map((id) => ctx.db.get(id)))
            ).filter((row): row is Doc<"memoryWorkflowEvents"> => row !== null)
          : [event];
      const prospectIds = Array.from(
        new Set(
          sourceEvents
            .map((row) => row.prospectId)
            .filter((id): id is Id<"prospects"> => id !== undefined)
        )
      );
      if (prospectIds.length > 0) {
        const existingProspects = await Promise.all(
          prospectIds.map((id) => ctx.db.get(id))
        );
        const validProspects = existingProspects.filter(
          (row): row is Doc<"prospects"> => row !== null
        );
        if (validProspects.length === 0) {
          return await finalizeAsIgnored(
            "Source prospect(s) were removed during evaluation."
          );
        }
        if (
          validProspects.some((row) => row.workspaceId !== args.workspaceId)
        ) {
          throw new Error("Memory evaluation prospect workspace mismatch");
        }
        // Recompute qualified deltas from current prospect records so delayed
        // batch ingestion never credits a prospect demoted by an audit.
        batchQualifiedCountByHash = new Map<string, number>();
        for (const prospect of validProspects) {
          if (
            prospect.qualificationStatus !== "qualified" ||
            !isUsableQualificationVerification(
              prospect.qualificationVerification
            )
          ) {
            continue;
          }
          const matchedKeywords = coerceStringArray(
            prospect.qualificationVerification?.discoveryQueries
          );
          const seenForProspect = new Set<string>();
          for (const rawKeyword of matchedKeywords) {
            const normalized = rawKeyword.trim();
            if (!normalized) continue;
            const canonicalHash = buildKeywordCanonicalRecord({
              type: "social_query",
              value: normalized,
            }).canonicalHash;
            if (seenForProspect.has(canonicalHash)) continue;
            seenForProspect.add(canonicalHash);
            batchQualifiedCountByHash.set(
              canonicalHash,
              (batchQualifiedCountByHash.get(canonicalHash) ?? 0) + 1
            );
          }
        }
      }
    } else if (event.prospectId) {
      const prospect = await ctx.db.get(event.prospectId);
      if (!prospect) {
        return await finalizeAsIgnored(
          "Source prospect was removed during evaluation."
        );
      }
      if (prospect.workspaceId !== args.workspaceId) {
        throw new Error("Memory evaluation prospect workspace mismatch");
      }
    }

    const promotedMemoryIds: string[] = [];
    const suggestionIds: string[] = [];
    let promotedStyleMemoryId: string | null = null;
    let styleSourceStillActive = true;

    if (args.styleMetadata) {
      if (args.styleMetadata.platform === "twitter") {
        const xAccount = await ctx.db
          .query("xAccounts")
          .withIndex("by_user", (q) => q.eq("userId", workspace.userId))
          .first();
        styleSourceStillActive =
          xAccount !== null &&
          isActiveStyleSource(xAccount, {
            platform: "twitter",
            sourceVersion: args.styleMetadata.sourceVersion,
            sourceExternalUserId: args.styleMetadata.sourceExternalUserId,
          });
      } else {
        const linkedInAccount = await ctx.db
          .query("linkedinAccounts")
          .withIndex("by_user", (q) => q.eq("userId", workspace.userId))
          .first();
        styleSourceStillActive =
          linkedInAccount !== null &&
          isActiveStyleSource(linkedInAccount, {
            platform: "linkedin",
            sourceVersion: args.styleMetadata.sourceVersion,
            sourceExternalUserId: args.styleMetadata.sourceExternalUserId,
          });
      }
    }

    for (const draft of args.drafts) {
      const shouldPromoteStyleProfile =
        args.styleMetadata !== undefined &&
        draft.category === getStyleMemoryCategory(args.styleMetadata.platform);
      if (shouldPromoteStyleProfile && !styleSourceStillActive) {
        continue;
      }
      if (
        (shouldPromoteStyleProfile && styleSourceStillActive) ||
        shouldAutoPromoteMemory({
          confidence: draft.confidence,
          impactScore: draft.impactScore,
        })
      ) {
        const promoted = await promoteAgentMemory(ctx.db, {
          userId: String(workspace.userId),
          workspaceId: String(args.workspaceId),
          category: draft.category as WorkspaceMemoryCategory,
          namespace: categoryToNamespace(
            draft.category as WorkspaceMemoryCategory
          ),
          source: draft.source as WorkspaceMemorySource,
          title: draft.title,
          summary: draft.summary,
          confidence: draft.confidence,
          impactScore: draft.impactScore,
          prospectId: draft.prospectId,
          threadId: draft.threadId,
          signals: draft.signals,
          evidence: draft.evidence,
          relatedQueries: draft.relatedQueries,
          narrative: draft.narrative,
        });
        promotedMemoryIds.push(promoted.memoryId);
        if (isStyleMemoryCategory(draft.category)) {
          promotedStyleMemoryId = promoted.memoryId;
        }
        await ctx.scheduler.runAfter(
          0,
          internal.memory.indexCanonicalWorkspaceMemoryInternal,
          {
            memoryId: promoted.canonicalMemoryId as Id<"workspaceMemories">,
          }
        );
        continue;
      }

      const identityHash = buildMemorySuggestionIdentityHash({
        workspaceId: String(args.workspaceId),
        eventKey: event.eventKey,
        category: draft.category,
        title: draft.title,
        summary: draft.summary,
      });
      const existingSuggestion = await ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_identity_hash", (q) =>
          q.eq("workspaceId", args.workspaceId).eq("identityHash", identityHash)
        )
        .first();

      if (existingSuggestion) {
        await ctx.db.patch(existingSuggestion._id, {
          runId: String(args.runId),
          confidence: draft.confidence,
          impactScore: draft.impactScore,
          signals: draft.signals,
          evidence: draft.evidence,
          relatedQueries: draft.relatedQueries,
          narrative: draft.narrative,
          updatedAt: now,
        });
        suggestionIds.push(String(existingSuggestion._id));
        continue;
      }

      const suggestionId = await ctx.db.insert("memorySuggestions", {
        workspaceId: args.workspaceId,
        eventId: args.eventId,
        runId: String(args.runId),
        source: draft.source,
        category: draft.category,
        identityHash,
        title: draft.title,
        summary: draft.summary,
        confidence: draft.confidence,
        impactScore: draft.impactScore,
        prospectId: draft.prospectId
          ? (draft.prospectId as Id<"prospects">)
          : undefined,
        planId: draft.planId
          ? (draft.planId as Id<"outreachPlans">)
          : undefined,
        taskId: draft.taskId
          ? (draft.taskId as Id<"outreachTasks">)
          : undefined,
        signals: draft.signals,
        evidence: draft.evidence,
        relatedQueries: draft.relatedQueries,
        narrative: draft.narrative,
        status: "pending_review",
        promotedMemoryId: undefined,
        reviewedAt: undefined,
        updatedAt: now,
      });
      suggestionIds.push(String(suggestionId));
    }

    let appliedQueryPerformanceCount = 0;
    for (const update of args.queryPerformanceUpdates) {
      const qualifiedCountDelta =
        batchQualifiedCountByHash !== null
          ? batchQualifiedCountByHash.get(update.canonicalHash)
          : update.qualifiedCountDelta;
      if (
        batchQualifiedCountByHash !== null &&
        update.qualifiedCountDelta !== undefined &&
        !qualifiedCountDelta &&
        !update.replyCountDelta &&
        !update.convertedCountDelta
      ) {
        continue;
      }
      await upsertQueryPerformanceRecord(ctx.db, {
        workspaceId: args.workspaceId,
        queryId: update.queryId as Id<"keywords">,
        canonicalValue: update.canonicalValue,
        canonicalHash: update.canonicalHash,
        activatedQueryCandidateId: update.activatedQueryCandidateId as
          | Id<"queryCandidates">
          | undefined,
        qualifiedCountDelta,
        replyCountDelta: update.replyCountDelta,
        convertedCountDelta: update.convertedCountDelta,
        lastUsedAt: update.lastUsedAt,
      });
      appliedQueryPerformanceCount += 1;
    }

    if (promotedStyleMemoryId && args.styleMetadata) {
      await ctx.runMutation(
        internal.styleAnalysis.finalizeStyleProfilePromotion,
        {
          workspaceId: args.workspaceId,
          userId: workspace.userId,
          platform: args.styleMetadata.platform,
          sourceVersion: args.styleMetadata.sourceVersion,
          promotedMemoryId: promotedStyleMemoryId,
          sampleCount: args.styleMetadata.sampleCount,
          editDiffCount: args.styleMetadata.editDiffCount,
        }
      );
    }

    if (args.model || args.telemetryUsage) {
      await ctx.db.insert("agentUsageEvents", {
        userId: String(workspace.userId),
        threadId: undefined,
        agentName: "Memory Evaluator",
        model: args.model,
        provider: "openrouter",
        usage: sanitizeUsageSnapshotForConvex(args.telemetryUsage),
        providerMetadata: sanitizeProviderMetadataForConvex(
          args.telemetryProviderMetadata
        ),
        recordedAt: now,
      });
    }

    if (args.telemetryRequest || args.telemetryResponse) {
      await ctx.db.insert("agentRawResponses", {
        userId: String(workspace.userId),
        threadId: undefined,
        agentName: "Memory Evaluator",
        request: sanitizeTelemetryPayload(args.telemetryRequest),
        response: sanitizeTelemetryPayload(args.telemetryResponse),
        providerMetadata: sanitizeProviderMetadataForConvex(
          args.telemetryProviderMetadata
        ),
        recordedAt: now,
      });
    }

    // Record planAppliedAt atomically with memory and counter effects so a
    // retry after a crash cannot double-apply the same run.
    if (existingRun) {
      await ctx.db.patch(args.runId, {
        planAppliedAt: now,
        promotedMemoryIds,
        suggestionIds,
        promotedMemoryCount: promotedMemoryIds.length,
        suggestedMemoryCount: suggestionIds.length,
        queryPerformanceUpdateCount: appliedQueryPerformanceCount,
        ...(args.finalizeRun
          ? {
              status: "completed" as const,
              promptVersion: args.promptVersion,
              model: args.model,
              summary: args.summary,
              ignoredReason: undefined,
              error: undefined,
              retrievalStats: args.retrievalStats,
              completedAt: now,
            }
          : {}),
        updatedAt: now,
      });
    }
    if (args.finalizeRun) {
      await finalizeEvents("processed");
    }

    return {
      promotedMemoryIds,
      suggestionIds,
      skipped: false,
      alreadyApplied: false,
      finalStatus: "completed" as const,
      promotedMemoryCount: promotedMemoryIds.length,
      suggestedMemoryCount: suggestionIds.length,
      queryPerformanceUpdateCount: appliedQueryPerformanceCount,
    };
  },
});

export const listWorkspaceMemorySuggestions = query({
  args: {
    workspaceId: v.id("workspaces"),
    status: v.optional(memorySuggestionStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { workspaceId, status, limit }) => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    await requireOwnedWorkspace(ctx, workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Workspace not found",
    });

    if (status) {
      return await ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_status_updated_at", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", status)
        )
        .order("desc")
        .take(toListLimit(limit));
    }

    const rows = await Promise.all([
      ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_status_updated_at", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", "pending_review")
        )
        .order("desc")
        .take(MAX_LIST_LIMIT),
      ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_status_updated_at", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", "promoted")
        )
        .order("desc")
        .take(MAX_LIST_LIMIT),
      ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_status_updated_at", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", "rejected")
        )
        .order("desc")
        .take(MAX_LIST_LIMIT),
    ]);

    return rows
      .flat()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, toListLimit(limit));
  },
});

export const listWorkspaceMemoryEvaluatorRuns = query({
  args: {
    workspaceId: v.id("workspaces"),
    status: v.optional(memoryEvaluatorRunStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { workspaceId, status, limit }) => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    await requireOwnedWorkspace(ctx, workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Workspace not found",
    });

    const rows = status
      ? await ctx.db
          .query("memoryEvaluatorRuns")
          .withIndex("by_workspace_status_updated_at", (q) =>
            q.eq("workspaceId", workspaceId).eq("status", status)
          )
          .order("desc")
          .take(toListLimit(limit))
      : await ctx.db
          .query("memoryEvaluatorRuns")
          .withIndex("by_workspace_updated_at", (q) =>
            q.eq("workspaceId", workspaceId)
          )
          .order("desc")
          .take(toListLimit(limit));

    return rows;
  },
});

export const retryWorkspaceMemoryEvaluations = action({
  args: {
    workspaceId: v.id("workspaces"),
    includeFailed: v.optional(v.boolean()),
    limit: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { workspaceId, includeFailed, limit }
  ): Promise<{ scheduledCount: number }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Not authenticated");
    }

    const user = await ctx.runQuery(internal.users.getUserByWorkosIdInternal, {
      workosUserId: identity.subject,
    });
    if (!user) {
      throw new Error("User not found");
    }

    const workspace = await ctx.runQuery(internal.workspaces.getById, {
      workspaceId,
    });
    if (!workspace || workspace.userId !== user._id) {
      throw new Error("Workspace not found");
    }

    const rows: Doc<"memoryWorkflowEvents">[] = await ctx.runQuery(
      internal.evaluator.listMemoryWorkflowEventsForWorkspaceInternal,
      {
        workspaceId,
        limit: toListLimit(limit),
      }
    );
    const candidates: Doc<"memoryWorkflowEvents">[] = rows.filter((event) =>
      includeFailed
        ? event.status === "pending" || event.status === "failed"
        : event.status === "pending"
    );

    for (const event of candidates) {
      if (event.status === "failed") {
        await ctx.runMutation(
          internal.evaluator.resetMemoryWorkflowEventInternal,
          {
            eventId: event._id,
          }
        );
      }
    }

    if (candidates.length > 0) {
      await ctx.scheduler.runAfter(
        0,
        internal.workflows.memory.enqueueWorkspaceMemoryEvaluationInternal,
        {
          workspaceId,
          forceFlush: true,
        }
      );
    }

    return {
      scheduledCount: candidates.length,
    };
  },
});

export const reviewMemorySuggestion = mutation({
  args: {
    suggestionId: v.id("memorySuggestions"),
    action: v.union(v.literal("promote"), v.literal("reject")),
  },
  handler: async (ctx, { suggestionId, action }) => {
    const user = await requireUser(ctx);
    const suggestion = await ctx.db.get(suggestionId);
    if (!suggestion) {
      throw new Error("Memory suggestion not found");
    }
    const workspace = await ctx.db.get(suggestion.workspaceId);
    if (!workspace || workspace.userId !== user._id) {
      throw new Error("Memory suggestion not found");
    }

    if (suggestion.status !== "pending_review") {
      return {
        status: suggestion.status,
        promotedMemoryId: suggestion.promotedMemoryId ?? null,
      };
    }

    const now = getCurrentUTCTimestamp();
    if (action === "reject") {
      await ctx.db.patch(suggestionId, {
        status: "rejected",
        reviewedAt: now,
        updatedAt: now,
      });
      return { status: "rejected", promotedMemoryId: null };
    }

    const threadId = await resolveSuggestionThreadId(ctx.db, suggestion);
    const promoted = await promoteAgentMemory(ctx.db, {
      userId: String(workspace.userId),
      workspaceId: String(suggestion.workspaceId),
      category: suggestion.category as WorkspaceMemoryCategory,
      namespace: categoryToNamespace(
        suggestion.category as WorkspaceMemoryCategory
      ),
      source: suggestion.source as WorkspaceMemorySource,
      title: suggestion.title,
      summary: suggestion.summary,
      confidence: suggestion.confidence,
      impactScore: suggestion.impactScore,
      prospectId: suggestion.prospectId
        ? String(suggestion.prospectId)
        : undefined,
      threadId,
      signals: suggestion.signals,
      evidence: suggestion.evidence,
      relatedQueries: suggestion.relatedQueries,
      narrative: suggestion.narrative,
    });
    await ctx.db.patch(suggestionId, {
      status: "promoted",
      promotedMemoryId: promoted.memoryId,
      reviewedAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.memory.indexCanonicalWorkspaceMemoryInternal,
      {
        memoryId: promoted.canonicalMemoryId as Id<"workspaceMemories">,
      }
    );

    return { status: "promoted", promotedMemoryId: promoted.memoryId };
  },
});
