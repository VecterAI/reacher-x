import { getOutreachReadiness } from "./outreachReadinessCore";
// convex/lib/outreachCore.ts
// Core business logic for outreach operations
// Layer 3: Core Logic (following Three-Layer Architecture from AGENT_CONTEXT.txt)

import { Infer } from "convex/values";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { Id, Doc } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { MutationCtx, QueryCtx } from "../_generated/server";
import {
  memorySuggestionStatusValidator,
  outreachPlanSnapshotTaskValidator,
  outreachPlanSnapshotValidator,
  outreachTaskTypeValidator,
  outreachTaskTimingValidator,
  outreachTaskStatusValidator,
  outreachStrategyValidator,
  prospectActivityMetadataValidator,
  twitterActionRequestStatusValidator,
} from "../validators";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import {
  createNotification as createNotificationRecord,
  dismissNotificationsForTask,
  getProspectDisplayFields,
  upsertNotificationByKey,
} from "./notificationHelpers";
import { recordMemoryWorkflowEvent } from "./memoryCore";
import { isRecord } from "./typeGuards";
import { workflow as workflowManager } from "./workflow";
import type {
  TwitterPostRef,
  TwitterPostSummary,
} from "../../shared/lib/twitter/contracts";
import {
  assertDmTextWithinLimit,
  assertPostTextWithinLimit,
  hasDmBody,
} from "../../shared/lib/twitter/xPostTextLimit";
import { getEffectivePostTextLimitForUser } from "./xPostLimits";
import { requireProspectEligibleForOutreach } from "./accessHelpers";
import {
  assertOutreachMediaCapability,
  resolveOwnedOutreachMedia,
  withAttachmentNames,
  type OutreachMediaPlatform,
} from "./mediaCapabilityCore";
import { DISQUALIFICATION_ACTIVE_PLAN_STATUSES } from "./disqualificationOutreachCore";
import {
  DEFAULT_WORKSPACE_AGENT_AUTONOMY_MODE,
  getWorkspaceAgentSettingsRow,
} from "./workspaceAgentSettingsCore";
import {
  ensureCurrentOutreachPlanRevision,
  persistOutreachPlanRevision,
  type OutreachPlanRevisionTrigger,
} from "./outreachPlanRevisionCore";
import {
  normalizeOutreachReactionTarget,
  type OutreachReactionType,
} from "./outreachReactionCore";

const LINKEDIN_DM_TEXT_MAX = 8_000;

// ============================================================================
// Constants
// ============================================================================

/** Threshold for automatic plan generation (>= 80 score) */
export const AUTO_PLAN_GENERATION_THRESHOLD = 80;

const PLAN_DELETE_ACTION_REQUEST_STATUSES: Array<
  Infer<typeof twitterActionRequestStatusValidator>
> = [
  "draft",
  "pending_approval",
  "approved",
  "executing",
  "completed",
  "failed",
  "cancelled",
];

const PLAN_DELETE_MEMORY_SUGGESTION_STATUSES: Array<
  Infer<typeof memorySuggestionStatusValidator>
> = ["pending_review", "promoted", "rejected"];

type WorkflowId = Awaited<ReturnType<typeof workflowManager.start>>;

// ============================================================================
// Types
// ============================================================================

export interface OutreachPlanInput {
  prospectId: Id<"prospects">;
  workspaceId: Id<"workspaces">;
  userId: Id<"users">;
  strategy: Infer<typeof outreachStrategyValidator>;
  tasks: OutreachTaskInput[];
  threadId?: string;
  planBatchItemId?: Id<"planBatchItems">;
}

export interface OutreachTaskInput {
  type: Infer<typeof outreachTaskTypeValidator>;
  description: string;
  timing: Infer<typeof outreachTaskTimingValidator>;
  targetTweetId?: string;
  targetCommentId?: string;
  reactionType?: OutreachReactionType;
  content?: string;
  mediaUrls?: string[];
  mediaUploadIds?: Id<"mediaUploads">[];
  mediaDescriptions?: string[];
  mediaKinds?: Array<"image" | "gif" | "video" | "file">;
  approvalContext?: {
    panelMode?: "approval" | "posted";
    platform?: "twitter" | "linkedin";
    sourcePostRef?: TwitterPostRef;
    sourcePostSummary?: TwitterPostSummary;
    sourceContext?: string;
  };
}

export interface ProspectContext {
  prospect: Doc<"prospects">;
  evidencePosts: Array<{ text: string; score: number }>;
  existingPlan: Doc<"outreachPlans"> | null;
  tasks: Doc<"outreachTasks">[];
}

/** Tweet data for engagement analysis (used by social post-selection logic) */
export interface TweetDataForEngagement {
  tweetId: string;
  text: string;
  createdAt: string;
  metrics: {
    replyCount: number;
    likeCount: number;
    retweetCount: number;
  };
  isReply: boolean;
  inReplyToScreenName?: string;
}

/** Result shape for normalized engagement candidate analysis */
export interface AnalyzeBestEngagementResult {
  success: boolean;
  prospectName: string;
  prospectBio?: string;
  tweets: TweetDataForEngagement[];
  error?: string;
}

/** Result from askHuman tool - indicates workflow should pause */
export interface AskHumanResult {
  pending: true;
  message: string;
  question: string;
  context?: string;
  urgency: "low" | "medium" | "high";
  options?: string[];
}

export type OutreachPlanSnapshotTask = Infer<
  typeof outreachPlanSnapshotTaskValidator
>;
export type OutreachPlanSnapshot = Infer<typeof outreachPlanSnapshotValidator>;

// ============================================================================
// Task Validation
// ============================================================================

/**
 * Validates task inputs before creating/updating tasks.
 * Comment tasks require targetTweetId and at least one of text/media.
 */
async function validateTaskInputs(
  ctx: MutationCtx,
  userId: Id<"users">,
  workspaceId: Id<"workspaces">,
  platform: OutreachMediaPlatform,
  tasks: OutreachTaskInput[]
): Promise<OutreachTaskInput[]> {
  const hasXCommentTasks =
    platform === "twitter" && tasks.some((task) => task.type === "comment");
  const postLimit = hasXCommentTasks
    ? await getEffectivePostTextLimitForUser(ctx, userId)
    : null;
  const canDeferCommentTarget = tasks.some(
    (task) =>
      task.type === "wait" &&
      task.timing.type === "event" &&
      task.timing.value === "next_post"
  );
  const mediaUrlsByTask = tasks.map(
    (task) =>
      task.mediaUrls?.filter(
        (mediaUrl): mediaUrl is string =>
          typeof mediaUrl === "string" && mediaUrl.trim().length > 0
      ) ?? []
  );
  const allMediaUrls = [
    ...new Set(
      tasks.flatMap((task, index) =>
        task.mediaUploadIds?.length ? [] : mediaUrlsByTask[index]
      )
    ),
  ];
  const [resolvedMedia, resolvedMediaByTask] = await Promise.all([
    resolveOwnedOutreachMedia(ctx, {
      userId,
      workspaceId,
      mediaUrls: allMediaUrls,
    }),
    Promise.all(
      tasks.map((task, index) =>
        task.mediaUploadIds?.length
          ? resolveOwnedOutreachMedia(ctx, {
              userId,
              workspaceId,
              mediaUrls: mediaUrlsByTask[index],
              mediaUploadIds: task.mediaUploadIds,
            })
          : null
      )
    ),
  ]);
  const mediaByUrl = new Map(resolvedMedia.map((media) => [media.url, media]));
  const preparedTasks: OutreachTaskInput[] = [];
  const reactionTargetKeys = new Set<string>();

  for (const [taskIndex, task] of tasks.entries()) {
    const trimmedContent = task.content?.trim() ?? "";
    const mediaUrls = mediaUrlsByTask[taskIndex];
    const taskMedia =
      resolvedMediaByTask[taskIndex] ??
      mediaUrls.map((mediaUrl) => {
        const media = mediaByUrl.get(mediaUrl);
        if (!media) {
          throw new Error(`Unable to resolve selected attachment: ${mediaUrl}`);
        }
        return media;
      });

    if (taskMedia.length > 0 && task.type !== "comment" && task.type !== "dm") {
      throw new Error(
        `Task "${task.description}" cannot contain media because ${task.type} tasks do not post or send files`
      );
    }

    if (task.type === "comment") {
      if (
        !trimmedContent &&
        (platform === "linkedin" || mediaUrls.length === 0)
      ) {
        throw new Error(
          platform === "linkedin"
            ? `LinkedIn comment task "${task.description}" requires text`
            : `Comment task "${task.description}" requires reply text or media`
        );
      }
      if (!task.targetTweetId && !canDeferCommentTarget) {
        throw new Error(
          `Comment task "${task.description}" requires targetTweetId unless the plan explicitly waits for the prospect's next post`
        );
      }
      if (trimmedContent) {
        if (platform === "twitter" && !postLimit) {
          throw new Error("Unable to resolve the X post limit");
        }
        if (platform === "twitter" && postLimit) {
          assertPostTextWithinLimit(trimmedContent, postLimit);
        }
      }
      assertOutreachMediaCapability({
        platform,
        surface: "comment",
        media: taskMedia,
      });
    }

    if (task.type === "dm") {
      if (!hasDmBody(trimmedContent, mediaUrls)) {
        throw new Error(
          `DM task "${task.description}" requires message text or media`
        );
      }

      if (trimmedContent) {
        if (platform === "linkedin") {
          if (trimmedContent.length > LINKEDIN_DM_TEXT_MAX) {
            throw new Error(
              `LinkedIn DM task "${task.description}" exceeds ${LINKEDIN_DM_TEXT_MAX} characters`
            );
          }
        } else {
          assertDmTextWithinLimit(trimmedContent);
        }
      }

      assertOutreachMediaCapability({
        platform,
        surface: "dm",
        media: taskMedia,
      });
    }

    let reactionType = task.reactionType;
    if (task.type === "react") {
      const reaction = normalizeOutreachReactionTarget({
        platform,
        targetPostId: task.targetTweetId ?? "",
        targetCommentId: task.targetCommentId,
        reactionType: task.reactionType,
      });
      const reactionTargetKey = JSON.stringify(reaction);
      if (reactionTargetKeys.has(reactionTargetKey)) {
        throw new Error(
          `Plan contains a duplicate reaction task for ${reaction.targetCommentId ? "the same comment" : "the same post"}`
        );
      }
      reactionTargetKeys.add(reactionTargetKey);
      reactionType = reaction.reactionType;
      if (trimmedContent) {
        throw new Error(
          `Reaction task "${task.description}" cannot contain message content`
        );
      }
    } else if (task.reactionType !== undefined) {
      throw new Error(
        `Only reaction tasks can specify reactionType (${task.description})`
      );
    }

    if (
      task.mediaDescriptions &&
      task.mediaDescriptions.length > mediaUrls.length
    ) {
      throw new Error(
        `Task "${task.description}" has more mediaDescriptions than mediaUrls`
      );
    }
    if (task.mediaKinds && task.mediaKinds.length > mediaUrls.length) {
      throw new Error(
        `Task "${task.description}" has more mediaKinds than mediaUrls`
      );
    }

    preparedTasks.push({
      ...task,
      description: withAttachmentNames(task.description, taskMedia),
      reactionType,
      mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
      mediaUploadIds:
        taskMedia.length > 0
          ? taskMedia.map((media) => media.uploadId)
          : undefined,
      mediaKinds:
        taskMedia.length > 0 ? taskMedia.map((media) => media.kind) : undefined,
      approvalContext: {
        ...task.approvalContext,
        platform,
      },
    });
  }

  return preparedTasks;
}

function toPlanSnapshotTask(
  task: Pick<
    Doc<"outreachTasks">,
    | "_id"
    | "order"
    | "type"
    | "description"
    | "status"
    | "content"
    | "targetTweetId"
    | "targetCommentId"
    | "reactionType"
  >
): OutreachPlanSnapshotTask {
  return {
    _id: task._id,
    order: task.order,
    type: task.type,
    description: task.description,
    status: task.status,
    content: task.content,
    targetTweetId: task.targetTweetId,
    targetCommentId: task.targetCommentId,
    reactionType: task.reactionType,
  };
}

export function buildPlanSnapshot(
  plan: Pick<
    Doc<"outreachPlans">,
    "_id" | "version" | "status" | "strategy" | "updatedAt"
  >,
  tasks: Array<
    Pick<
      Doc<"outreachTasks">,
      | "_id"
      | "order"
      | "type"
      | "description"
      | "status"
      | "content"
      | "targetTweetId"
      | "targetCommentId"
      | "reactionType"
    >
  >
): OutreachPlanSnapshot {
  return {
    planId: plan._id,
    version: plan.version,
    status: plan.status,
    strategy: plan.strategy,
    updatedAt: plan.updatedAt,
    tasks: tasks.map(toPlanSnapshotTask),
  };
}

export async function logPlanEvent(
  ctx: MutationCtx,
  input: {
    prospectId: Id<"prospects">;
    workspaceId: Id<"workspaces">;
    type: Extract<Doc<"prospectActivityLog">["type"], "plan_created">;
    title: string;
    planSnapshot: OutreachPlanSnapshot;
    description?: string;
  }
): Promise<Id<"prospectActivityLog">> {
  return await logProspectActivity(ctx, {
    prospectId: input.prospectId,
    workspaceId: input.workspaceId,
    type: input.type,
    title: input.title,
    description: input.description ?? input.planSnapshot.strategy.rationale,
    metadata: {
      planId: input.planSnapshot.planId,
      planSnapshot: input.planSnapshot,
    },
  });
}

// ============================================================================
// Plan Operations
// ============================================================================

async function markPlanBatchItemApplied(
  ctx: MutationCtx,
  args: {
    planBatchItemId?: Id<"planBatchItems">;
    prospectId: Id<"prospects">;
    workspaceId: Id<"workspaces">;
    userId: Id<"users">;
    planId: Id<"outreachPlans">;
    operation: "create" | "update";
    appliedPlanVersion: number;
  }
): Promise<void> {
  if (!args.planBatchItemId) {
    return;
  }

  const item = await ctx.db.get("planBatchItems", args.planBatchItemId);
  if (
    !item ||
    item.prospectId !== args.prospectId ||
    item.operation !== args.operation ||
    item.status !== "running"
  ) {
    throw new Error("Plan batch item context is no longer valid.");
  }

  const run = await ctx.db.get("planBatchRuns", item.runId);
  if (
    !run ||
    run.status === "cancelled" ||
    run.status === "failed" ||
    run.workspaceId !== args.workspaceId ||
    run.userId !== args.userId
  ) {
    throw new Error("Plan batch run is no longer active.");
  }

  await ctx.db.patch("planBatchItems", item._id, {
    appliedPlanId: args.planId,
    appliedPlanVersion: args.appliedPlanVersion,
    appliedAt: getCurrentUTCTimestamp(),
  });
}

/**
 * Create a new outreach plan for a prospect.
 * Enforces single-plan-per-prospect rule.
 */
export async function createOutreachPlan(
  ctx: MutationCtx,
  input: OutreachPlanInput
): Promise<Id<"outreachPlans">> {
  const now = getCurrentUTCTimestamp();
  const prospect = await ctx.db.get("prospects", input.prospectId);
  if (
    !prospect ||
    prospect.workspaceId !== input.workspaceId ||
    prospect.userId !== input.userId
  ) {
    throw new Error("Profile does not belong to this outreach workspace");
  }
  requireProspectEligibleForOutreach(prospect);
  const agentSettings = await getWorkspaceAgentSettingsRow(
    ctx,
    input.workspaceId
  );
  const accountReadiness = await getOutreachReadiness(
    ctx,
    input.userId,
    prospect.platform,
    input.tasks
  );
  const initialPlanStatus =
    (agentSettings?.autonomyMode ?? DEFAULT_WORKSPACE_AGENT_AUTONOMY_MODE) ===
      "autonomous" && accountReadiness.missingPlatforms.length === 0
      ? "approved"
      : "draft";
  const platform: OutreachMediaPlatform =
    prospect.platform === "linkedin" ? "linkedin" : "twitter";

  // Check for existing active plan
  const existingPlan = await ctx.db
    .query("outreachPlans")
    .withIndex("by_prospect", (q) => q.eq("prospectId", input.prospectId))
    .filter((q) =>
      q.and(
        q.neq(q.field("status"), "completed"),
        q.neq(q.field("status"), "abandoned")
      )
    )
    .first();

  if (existingPlan) {
    throw new Error(
      "Active plan already exists for profile. Use refinePlan instead."
    );
  }

  // Validate and normalize every task before writing plan state.
  const preparedTasks = await validateTaskInputs(
    ctx,
    input.userId,
    input.workspaceId,
    platform,
    input.tasks
  );

  // Create the plan
  const planId = await ctx.db.insert("outreachPlans", {
    prospectId: input.prospectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    status: initialPlanStatus,
    strategy: input.strategy,
    threadId: input.threadId,
    version: 1,
    executionGeneration: 0,
    updatedAt: now,
  });

  // Create tasks
  const createdTasks: Array<{
    _id: Id<"outreachTasks">;
    order: number;
    type: OutreachTaskInput["type"];
    description: string;
    status: Infer<typeof outreachTaskStatusValidator>;
    content?: string;
    targetTweetId?: string;
    targetCommentId?: string;
    reactionType?: OutreachTaskInput["reactionType"];
  }> = [];

  for (let i = 0; i < preparedTasks.length; i++) {
    const task = preparedTasks[i];
    const taskId = await ctx.db.insert("outreachTasks", {
      planId,
      order: i + 1,
      type: task.type,
      description: task.description,
      status: "pending",
      timing: task.timing,
      targetTweetId: task.targetTweetId,
      targetCommentId: task.targetCommentId,
      reactionType: task.reactionType,
      content: task.content,
      mediaUrls: task.mediaUrls,
      mediaUploadIds: task.mediaUploadIds,
      mediaDescriptions: task.mediaDescriptions,
      mediaKinds: task.mediaKinds,
      approvalContext: task.approvalContext,
      planVersion: 1,
    });

    createdTasks.push({
      _id: taskId,
      order: i + 1,
      type: task.type,
      description: task.description,
      status: "pending",
      content: task.content,
      targetTweetId: task.targetTweetId,
      targetCommentId: task.targetCommentId,
      reactionType: task.reactionType,
    });
  }

  const planSnapshot = buildPlanSnapshot(
    {
      _id: planId,
      version: 1,
      status: initialPlanStatus,
      strategy: input.strategy,
      updatedAt: now,
    },
    createdTasks
  );

  await logPlanEvent(ctx, {
    prospectId: input.prospectId,
    workspaceId: input.workspaceId,
    type: "plan_created",
    title: "Outreach plan created",
    planSnapshot,
  });

  const createdPlan = await ctx.db.get("outreachPlans", planId);
  const persistedTasks = await ctx.db
    .query("outreachTasks")
    .withIndex("by_plan_order", (q) => q.eq("planId", planId))
    .collect();
  if (!createdPlan) {
    throw new Error("Created outreach plan could not be reloaded");
  }
  await persistOutreachPlanRevision(ctx, {
    plan: createdPlan,
    tasks: persistedTasks,
    trigger: {
      kind: "generated",
      actor: "agent",
      reason: "Initial outreach plan generated.",
    },
  });

  await markPlanBatchItemApplied(ctx, {
    planBatchItemId: input.planBatchItemId,
    prospectId: input.prospectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    planId,
    operation: "create",
    appliedPlanVersion: 1,
  });

  return planId;
}

export function planRevisionNotificationKey(planId: Id<"outreachPlans">) {
  return `plan-revision:${planId}`;
}

/**
 * Raises the single plan-level approval for an agent revision: one
 * notification per plan (upserted) and one event per plan version.
 */
async function requestPlanRevisionApproval(
  ctx: MutationCtx,
  plan: Doc<"outreachPlans">
): Promise<void> {
  const prospect = await ctx.db.get("prospects", plan.prospectId);
  await upsertNotificationByKey(ctx, {
    userId: plan.userId,
    workspaceId: plan.workspaceId,
    type: "ask_human",
    title: "Approve revised outreach plan",
    message:
      "The agent revised this plan after it was approved. Review and approve the new version to resume outreach.",
    notificationKey: planRevisionNotificationKey(plan._id),
    prospectId: plan.prospectId,
    planId: plan._id,
    threadId: plan.threadId,
    ...getProspectDisplayFields(prospect),
  });
  await recordMemoryWorkflowEvent(ctx, {
    workspaceId: plan.workspaceId,
    eventType: "outreach_plan_revision_pending",
    sourceType: "outreach_plan",
    sourceId: String(plan._id),
    planId: plan._id,
    prospectId: plan.prospectId,
    eventKey: `outreach_plan_revision_pending:${plan._id}:v${plan.version}`,
    payload: { version: plan.version },
  });
}

/**
 * Update an existing plan with refinements.
 */
export async function refinePlan(
  ctx: MutationCtx,
  planId: Id<"outreachPlans">,
  updates: {
    strategy?: OutreachPlanInput["strategy"];
    tasks?: OutreachTaskInput[];
    removeTaskIds?: Id<"outreachTasks">[];
    threadId?: string;
    planBatchItemId?: Id<"planBatchItems">;
    revisionTrigger?: OutreachPlanRevisionTrigger;
    status?: "approved" | "completed" | "abandoned";
  }
): Promise<void> {
  const plan = await ctx.db.get(planId);
  if (!plan) throw new Error("Plan not found");
  const prospect = await ctx.db.get("prospects", plan.prospectId);
  if (!prospect) throw new Error("Profile not found");
  requireProspectEligibleForOutreach(prospect);
  const platform: OutreachMediaPlatform =
    prospect.platform === "linkedin" ? "linkedin" : "twitter";
  if (
    plan.status !== "draft" &&
    plan.status !== "paused" &&
    plan.status !== "blocked_auth" &&
    plan.status !== "executing"
  ) {
    throw new Error(
      "Can only refine draft, paused, blocked, or executing plans"
    );
  }

  const now = getCurrentUTCTimestamp();
  const nextVersion = plan.version + 1;
  const nextStrategy = updates.strategy ?? plan.strategy;
  const agentSettings = await getWorkspaceAgentSettingsRow(
    ctx,
    plan.workspaceId
  );
  const isAutonomous =
    (agentSettings?.autonomyMode ?? DEFAULT_WORKSPACE_AGENT_AUTONOMY_MODE) ===
    "autonomous";
  const nextThreadId = updates.threadId ?? plan.threadId;
  const preparedTasks = updates.tasks
    ? await validateTaskInputs(
        ctx,
        plan.userId,
        plan.workspaceId,
        platform,
        updates.tasks
      )
    : undefined;
  const existingTasks = await ctx.db
    .query("outreachTasks")
    .withIndex("by_plan_order", (q) => q.eq("planId", planId))
    .collect();
  await ensureCurrentOutreachPlanRevision(ctx, plan, existingTasks);
  const replaceableExecutingStatuses = new Set<
    Infer<typeof outreachTaskStatusValidator>
  >(["pending", "scheduled"]);
  const requestedTaskIds = new Set(updates.removeTaskIds ?? []);
  const tasksToSkip = existingTasks.filter(
    (task) =>
      task.supersededAt === undefined &&
      requestedTaskIds.has(task._id) &&
      (plan.status === "executing"
        ? replaceableExecutingStatuses.has(task.status)
        : task.status !== "completed" && task.status !== "skipped")
  );

  // A revision of an already-approved plan needs a fresh plan-level approval
  // unless the workspace is autonomous.
  const requiresRevisionApproval =
    plan.status !== "draft" &&
    (updates.status === undefined || updates.status === "approved") &&
    // A pending revision stays pending even if autonomy changed meanwhile.
    (plan.revisionApprovalPending ||
      (!isAutonomous &&
        (updates.tasks !== undefined || tasksToSkip.length > 0)));

  if (requiresRevisionApproval && plan.workflowId) {
    try {
      const workflowId = plan.workflowId as unknown as WorkflowId;
      const workflowStatus = await workflowManager.status(ctx, workflowId);
      if (workflowStatus.type === "inProgress") {
        await workflowManager.cancel(ctx, workflowId);
      }
    } catch (error) {
      console.warn("[OutreachCore] Failed to cancel workflow on revision", {
        planId: String(planId),
        workflowId: plan.workflowId,
        error,
      });
    }
  }

  if (
    updates.strategy ||
    updates.tasks ||
    tasksToSkip.length > 0 ||
    updates.status ||
    (updates.threadId !== undefined && updates.threadId !== plan.threadId)
  ) {
    await ctx.db.patch(planId, {
      strategy: nextStrategy,
      threadId: nextThreadId,
      ...(requiresRevisionApproval
        ? {
            status: "paused" as const,
            revisionApprovalPending: true,
            // Invalidates the running workflow so it cannot complete the plan.
            executionGeneration: (plan.executionGeneration ?? 0) + 1,
            // Forces the post-approval start to launch a fresh workflow
            // instead of reusing the invalidated one.
            workflowId: undefined,
          }
        : updates.status
          ? { status: updates.status }
          : {}),
      version: nextVersion,
      updatedAt: now,
    });
  }

  for (const task of tasksToSkip) {
    await ctx.db.patch(task._id, {
      status: "skipped",
      supersededAt: now,
      supersededByVersion: nextVersion,
    });
    await stopActiveOutreachRecoveryMonitorsForTask(ctx, task._id);
    await dismissNotificationsForTask(ctx, task._id);
  }

  // Replace tasks if provided
  if (preparedTasks) {
    const tasksToReplace = existingTasks.filter(
      (task) =>
        task.supersededAt === undefined &&
        !tasksToSkip.includes(task) &&
        (plan.status === "executing"
          ? replaceableExecutingStatuses.has(task.status)
          : task.status !== "completed")
    );
    const nextOrderStart =
      existingTasks
        .filter(
          (task) =>
            task.supersededAt === undefined && !tasksToReplace.includes(task)
        )
        .reduce((maxOrder, task) => Math.max(maxOrder, task.order), 0) + 1;

    for (const task of tasksToReplace) {
      await ctx.db.patch(task._id, {
        status: "skipped",
        supersededAt: now,
        supersededByVersion: nextVersion,
      });
      await stopActiveOutreachRecoveryMonitorsForTask(ctx, task._id);
      await dismissNotificationsForTask(ctx, task._id);
    }

    for (let i = 0; i < preparedTasks.length; i++) {
      const task = preparedTasks[i];
      await ctx.db.insert("outreachTasks", {
        planId,
        order: nextOrderStart + i,
        type: task.type,
        description: task.description,
        status: "pending",
        timing: task.timing,
        targetTweetId: task.targetTweetId,
        targetCommentId: task.targetCommentId,
        reactionType: task.reactionType,
        content: task.content,
        mediaUrls: task.mediaUrls,
        mediaUploadIds: task.mediaUploadIds,
        mediaDescriptions: task.mediaDescriptions,
        mediaKinds: task.mediaKinds,
        approvalContext: task.approvalContext,
        planVersion: nextVersion,
      });
    }
  }

  const updatedPlan = await ctx.db.get("outreachPlans", planId);
  if (!updatedPlan) {
    throw new Error("Updated outreach plan could not be reloaded");
  }
  const updatedTasks = await ctx.db
    .query("outreachTasks")
    .withIndex("by_plan_order", (q) => q.eq("planId", planId))
    .collect();
  await persistOutreachPlanRevision(ctx, {
    plan: updatedPlan,
    tasks: updatedTasks,
    previousVersion: plan.version,
    trigger: updates.revisionTrigger ?? {
      kind: "agent_refinement",
      actor: "agent",
      reason: "Outreach plan refined.",
    },
  });

  if (requiresRevisionApproval) {
    await requestPlanRevisionApproval(ctx, updatedPlan);
  }

  await markPlanBatchItemApplied(ctx, {
    planBatchItemId: updates.planBatchItemId,
    prospectId: plan.prospectId,
    workspaceId: plan.workspaceId,
    userId: plan.userId,
    planId,
    operation: "update",
    appliedPlanVersion: nextVersion,
  });
}

/**
 * Approve a plan for execution.
 */
export async function approvePlan(
  ctx: MutationCtx,
  planId: Id<"outreachPlans">
): Promise<void> {
  const plan = await ctx.db.get(planId);
  if (!plan) throw new Error("Plan not found");
  const prospect = await ctx.db.get("prospects", plan.prospectId);
  if (!prospect) throw new Error("Profile not found");
  requireProspectEligibleForOutreach(prospect);
  if (plan.status !== "draft") {
    throw new Error("Can only approve draft plans");
  }

  await ctx.db.patch(planId, {
    status: "approved",
    updatedAt: getCurrentUTCTimestamp(),
  });
}

/**
 * Get a prospect's active plan.
 */
export async function getProspectActivePlanDocument(
  db: GenericDatabaseReader<DataModel>,
  prospectId: Id<"prospects">
): Promise<Doc<"outreachPlans"> | null> {
  const plans = (
    await Promise.all(
      DISQUALIFICATION_ACTIVE_PLAN_STATUSES.map((status) =>
        db
          .query("outreachPlans")
          .withIndex("by_prospect_and_status", (q) =>
            q.eq("prospectId", prospectId).eq("status", status)
          )
          .order("desc")
          .first()
      )
    )
  ).filter((plan): plan is Doc<"outreachPlans"> => plan !== null);
  return (
    plans.sort((left, right) => right._creationTime - left._creationTime)[0] ??
    null
  );
}

/**
 * Get a prospect's active plan, optionally falling back to the most recent
 * completed plan when no active plan exists.
 */
export async function getProspectPlanDocument(
  db: GenericDatabaseReader<DataModel>,
  prospectId: Id<"prospects">,
  options?: { includeCompleted?: boolean }
): Promise<Doc<"outreachPlans"> | null> {
  const activePlan = await getProspectActivePlanDocument(db, prospectId);
  if (activePlan || !options?.includeCompleted) {
    return activePlan;
  }

  return await db
    .query("outreachPlans")
    .withIndex("by_prospect_and_status", (q) =>
      q.eq("prospectId", prospectId).eq("status", "completed")
    )
    .order("desc")
    .first();
}

async function loadPlanWithActiveTasks(
  ctx: QueryCtx,
  plan: Doc<"outreachPlans"> | null
): Promise<{
  plan: Doc<"outreachPlans">;
  tasks: Doc<"outreachTasks">[];
} | null> {
  if (!plan) return null;

  const tasks = await ctx.db
    .query("outreachTasks")
    .withIndex("by_plan_order", (q) => q.eq("planId", plan._id))
    .collect();

  return {
    plan,
    tasks: tasks.filter((task) => task.supersededAt === undefined),
  };
}

export async function getProspectActivePlan(
  ctx: QueryCtx,
  prospectId: Id<"prospects">
): Promise<{
  plan: Doc<"outreachPlans">;
  tasks: Doc<"outreachTasks">[];
} | null> {
  const plan = await getProspectActivePlanDocument(ctx.db, prospectId);
  return await loadPlanWithActiveTasks(ctx, plan);
}

/**
 * Get a prospect's active plan with non-superseded tasks, optionally falling
 * back to the latest completed plan.
 */
export async function getProspectPlanWithTasks(
  ctx: QueryCtx,
  prospectId: Id<"prospects">,
  options?: { includeCompleted?: boolean }
): Promise<{
  plan: Doc<"outreachPlans">;
  tasks: Doc<"outreachTasks">[];
} | null> {
  const plan = await getProspectPlanDocument(ctx.db, prospectId, options);
  return await loadPlanWithActiveTasks(ctx, plan);
}

/**
 * Stops recovery monitors when a plan is abandoned without deleting the plan
 * history. This is especially important for event-driven X/Twitter monitors,
 * which intentionally have no expiry deadline while a task is waiting_manual.
 */
export async function stopActiveOutreachRecoveryMonitorsForPlan(
  ctx: MutationCtx,
  planId: Id<"outreachPlans">
): Promise<number> {
  const monitors = await ctx.db
    .query("outreachRecoveryMonitors")
    .withIndex("by_plan", (q) => q.eq("planId", planId))
    .collect();
  const activeMonitors = monitors.filter(
    (monitor) => monitor.status === "active"
  );
  if (activeMonitors.length === 0) return 0;

  const now = getCurrentUTCTimestamp();
  for (const monitor of activeMonitors) {
    await ctx.db.patch("outreachRecoveryMonitors", monitor._id, {
      status: "expired",
      nextCheckAt: undefined,
      completedAt: now,
      lastErrorMessage: "The outreach plan was abandoned.",
    });
    if (monitor.taskId) {
      await dismissNotificationsForTask(ctx, monitor.taskId);
    }
  }

  return activeMonitors.length;
}

/**
 * Stops recovery monitors when their task is superseded or otherwise resolved.
 */
export async function stopActiveOutreachRecoveryMonitorsForTask(
  ctx: MutationCtx,
  taskId: Id<"outreachTasks">
): Promise<number> {
  const monitors = await ctx.db
    .query("outreachRecoveryMonitors")
    .withIndex("by_task_and_kind", (q) => q.eq("taskId", taskId))
    .collect();
  const activeMonitors = monitors.filter(
    (monitor) => monitor.status === "active"
  );
  if (activeMonitors.length === 0) return 0;

  const now = getCurrentUTCTimestamp();
  for (const monitor of activeMonitors) {
    await ctx.db.patch("outreachRecoveryMonitors", monitor._id, {
      status: "expired",
      nextCheckAt: undefined,
      completedAt: now,
      lastErrorMessage: "The outreach task is no longer active.",
    });
  }
  await dismissNotificationsForTask(ctx, taskId);

  return activeMonitors.length;
}

export async function completeBrowserEncryptedDmTaskCore(
  ctx: MutationCtx,
  args: {
    userId: Id<"users">;
    taskId: Id<"outreachTasks">;
    clientRequestId: string;
    conversationId: string;
    messageId: string;
  }
): Promise<{ duplicate: boolean; postedAt: number }> {
  const task = await ctx.db.get(args.taskId);
  if (!task) throw new Error("Task not found");
  const plan = await ctx.db.get(task.planId);
  if (!plan || plan.userId !== args.userId) {
    throw new Error("Not authorized to complete this task");
  }
  if (task.type !== "dm") {
    throw new Error("Only DM tasks can use encrypted XChat completion");
  }

  const previousResult = isRecord(task.resultData) ? task.resultData : null;
  if (task.status === "completed") {
    const duplicate =
      previousResult?.messageId === args.messageId &&
      previousResult?.conversationId === args.conversationId;
    if (!duplicate) {
      throw new Error("Task was already completed by another provider write");
    }
    return {
      duplicate: true,
      postedAt:
        typeof previousResult.postedAt === "number"
          ? previousResult.postedAt
          : (task.executedAt ?? task._creationTime),
    };
  }
  if (task.status !== "pending" && task.status !== "executing") {
    throw new Error("Task is no longer actionable");
  }
  if (!task.approvalEventId) {
    throw new Error("Task approval signal is missing. Reopen and retry.");
  }
  if (!hasDmBody(task.content, task.mediaUrls ?? [])) {
    throw new Error("Task is missing its validated DM draft.");
  }

  const prospect = await ctx.db.get(plan.prospectId);
  if (
    !prospect ||
    prospect.userId !== args.userId ||
    prospect.platform !== "twitter"
  ) {
    throw new Error("X profile not found or not authorized.");
  }
  const operation = await ctx.db
    .query("xChatSendOperations")
    .withIndex("by_user_id_and_client_request_id", (q) =>
      q.eq("userId", args.userId).eq("clientRequestId", args.clientRequestId)
    )
    .unique();
  if (
    !operation ||
    operation.status !== "sent" ||
    operation.prospectId !== plan.prospectId ||
    operation.taskId !== task._id ||
    operation.conversationId !== args.conversationId ||
    operation.messageId !== args.messageId
  ) {
    throw new Error("Encrypted XChat send proof is missing or does not match.");
  }

  const postedAt = operation.sentAt ?? getCurrentUTCTimestamp();
  await ctx.db.patch(task._id, {
    status: "completed",
    approvedAt: task.approvedAt ?? postedAt,
    executedAt: postedAt,
    errorMessage: undefined,
    approvalContext: {
      ...task.approvalContext,
      platform: "twitter",
      panelMode: "posted",
    },
    resultData: {
      conversationId: operation.conversationId,
      messageId: operation.messageId,
      postedAt,
      postedText: task.content ?? "",
      postedMediaUrls: task.mediaUrls ?? [],
      postedMediaDescriptions: task.mediaDescriptions ?? [],
      postedMediaKinds: task.mediaKinds ?? [],
      postedBy: { name: "You" },
      attemptId: `browser-xchat:${operation.clientRequestId}`,
      text: task.content ?? "",
      platform: "twitter",
      browserEncryptedXChat: true,
    },
  });
  await dismissNotificationsForTask(ctx, task._id);
  await ctx.scheduler.runAfter(
    0,
    internal.workflows.outreach.sendTaskApproval,
    { approvalEventId: task.approvalEventId, taskId: task._id }
  );
  await ctx.scheduler.runAfter(
    0,
    internal.chat.bridgeOutreachTaskStatusToThread,
    { taskId: task._id }
  );
  return { duplicate: false, postedAt };
}

/**
 * Permanently deletes an outreach plan and cleanup rows that would otherwise
 * leave stale UI state behind.
 */
export async function deleteOutreachPlanCascade(
  ctx: MutationCtx,
  plan: Doc<"outreachPlans">
): Promise<void> {
  const tasks = await ctx.db
    .query("outreachTasks")
    .withIndex("by_plan", (q) => q.eq("planId", plan._id))
    .collect();
  const taskIdSet = new Set(tasks.map((task) => task._id));

  if (plan.workflowId) {
    try {
      const workflowId = plan.workflowId as unknown as WorkflowId;
      const workflowStatus = await workflowManager.status(ctx, workflowId);
      if (workflowStatus.type === "inProgress") {
        await workflowManager.cancel(ctx, workflowId);
      }
    } catch (error) {
      console.warn("[OutreachCore] Failed to cancel workflow before delete", {
        planId: String(plan._id),
        workflowId: plan.workflowId,
        error,
      });
    }
  }

  const planMonitors = await ctx.db
    .query("prospectMonitors")
    .withIndex("by_plan", (q) => q.eq("planId", plan._id))
    .collect();

  const recoveryMonitors = await ctx.db
    .query("outreachRecoveryMonitors")
    .withIndex("by_plan", (q) => q.eq("planId", plan._id))
    .collect();

  for (const monitor of planMonitors) {
    if (monitor.status !== "deleted") {
      await ctx.scheduler.runAfter(
        0,
        internal.prospectMonitors.deleteProspectMonitor,
        { monitorId: monitor.monitorId }
      );
    }
    await ctx.db.delete(monitor._id);
  }

  for (const monitor of recoveryMonitors) {
    if (monitor.planId === plan._id) {
      await ctx.db.delete(monitor._id);
    }
  }

  const actionRequestsByStatus = await Promise.all(
    PLAN_DELETE_ACTION_REQUEST_STATUSES.map((status) =>
      ctx.db
        .query("agentActionRequests")
        .withIndex("by_prospect_status", (q) =>
          q.eq("prospectId", plan.prospectId).eq("status", status)
        )
        .collect()
    )
  );
  const actionRequests = actionRequestsByStatus
    .flat()
    .filter(
      (request) =>
        request.planId === plan._id ||
        (request.taskId ? taskIdSet.has(request.taskId) : false)
    );
  const actionRequestIdSet = new Set(
    actionRequests.map((request) => request._id)
  );

  const workspaceNotifications = await ctx.db
    .query("outreachNotifications")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", plan.workspaceId))
    .collect();
  const notificationsToDelete = workspaceNotifications.filter(
    (notification) =>
      notification.planId === plan._id ||
      (notification.taskId ? taskIdSet.has(notification.taskId) : false) ||
      (notification.actionRequestId
        ? actionRequestIdSet.has(notification.actionRequestId)
        : false)
  );

  const memoryWorkflowEvents = await ctx.db
    .query("memoryWorkflowEvents")
    .withIndex("by_plan_occurred_at", (q) => q.eq("planId", plan._id))
    .collect();

  const planRevisions = await ctx.db
    .query("outreachPlanRevisions")
    .withIndex("by_plan_and_version", (q) => q.eq("planId", plan._id))
    .collect();
  const interactionEvents = await ctx.db
    .query("outreachInteractionEvents")
    .withIndex("by_plan_and_status", (q) => q.eq("planId", plan._id))
    .collect();

  const memorySuggestionsByStatus = await Promise.all(
    PLAN_DELETE_MEMORY_SUGGESTION_STATUSES.map((status) =>
      ctx.db
        .query("memorySuggestions")
        .withIndex("by_workspace_status_updated_at", (q) =>
          q.eq("workspaceId", plan.workspaceId).eq("status", status)
        )
        .collect()
    )
  );
  const memorySuggestions = memorySuggestionsByStatus
    .flat()
    .filter(
      (suggestion) =>
        suggestion.planId === plan._id ||
        (suggestion.taskId ? taskIdSet.has(suggestion.taskId) : false)
    );

  const prospectActivities = await ctx.db
    .query("prospectActivityLog")
    .withIndex("by_prospect", (q) => q.eq("prospectId", plan.prospectId))
    .collect();
  const planActivities = prospectActivities.filter((activity) => {
    const metadata = isRecord(activity.metadata) ? activity.metadata : null;
    return metadata?.planId === plan._id;
  });

  for (const notification of notificationsToDelete) {
    await ctx.db.delete(notification._id);
  }

  for (const actionRequest of actionRequests) {
    await ctx.db.delete(actionRequest._id);
  }

  for (const memorySuggestion of memorySuggestions) {
    await ctx.db.delete(memorySuggestion._id);
  }

  for (const memoryWorkflowEvent of memoryWorkflowEvents) {
    await ctx.db.delete(memoryWorkflowEvent._id);
  }

  for (const revision of planRevisions) {
    await ctx.db.delete(revision._id);
  }

  for (const event of interactionEvents) {
    await ctx.db.delete(event._id);
  }

  for (const activity of planActivities) {
    await ctx.db.delete(activity._id);
  }

  for (const task of tasks) {
    await ctx.db.delete(task._id);
  }

  await ctx.db.delete(plan._id);
}

// ============================================================================
// Activity Log Operations
// ============================================================================

/**
 * Get prospect activity log.
 */
export async function getProspectActivityLog(
  ctx: QueryCtx,
  prospectId: Id<"prospects">,
  options?: { limit?: number; type?: Doc<"prospectActivityLog">["type"] }
): Promise<Doc<"prospectActivityLog">[]> {
  if (options?.type) {
    const typedQuery = ctx.db
      .query("prospectActivityLog")
      .withIndex("by_prospect_type", (q) =>
        q.eq("prospectId", prospectId).eq("type", options.type!)
      )
      .order("desc");

    if (options.limit !== undefined) {
      return await typedQuery.take(options.limit);
    }
    return await typedQuery.collect();
  }

  const activityQuery = ctx.db
    .query("prospectActivityLog")
    .withIndex("by_prospect", (q) => q.eq("prospectId", prospectId))
    .order("desc");

  if (options?.limit !== undefined) {
    return await activityQuery.take(options.limit);
  }

  return await activityQuery.collect();
}

/**
 * Log an activity for a prospect.
 */
export async function logProspectActivity(
  ctx: MutationCtx,
  input: {
    prospectId: Id<"prospects">;
    workspaceId: Id<"workspaces">;
    type: Doc<"prospectActivityLog">["type"];
    title: string;
    description?: string;
    metadata?: Infer<typeof prospectActivityMetadataValidator>;
  }
): Promise<Id<"prospectActivityLog">> {
  return await ctx.db.insert("prospectActivityLog", {
    ...input,
  });
}

/**
 * Replace all existing activity rows of a given type for a prospect with a
 * single fresh row. Used for singleton timeline events like enrichment where
 * retries should update the latest state instead of creating duplicates.
 */
export async function replaceProspectActivityOfType(
  ctx: MutationCtx,
  input: {
    prospectId: Id<"prospects">;
    workspaceId: Id<"workspaces">;
    type: Doc<"prospectActivityLog">["type"];
    title: string;
    description?: string;
    metadata?: Infer<typeof prospectActivityMetadataValidator>;
  }
): Promise<Id<"prospectActivityLog">> {
  const existingActivities = await ctx.db
    .query("prospectActivityLog")
    .withIndex("by_prospect_type", (q) =>
      q.eq("prospectId", input.prospectId).eq("type", input.type)
    )
    .collect();

  await Promise.all(
    existingActivities.map((activity) => ctx.db.delete(activity._id))
  );

  return await logProspectActivity(ctx, input);
}

// ============================================================================
// Notification Operations
// ============================================================================

/**
 * Create a notification.
 */
export async function createNotification(
  ctx: MutationCtx,
  input: {
    userId: Id<"users">;
    workspaceId: Id<"workspaces">;
    type: Doc<"outreachNotifications">["type"];
    title: string;
    message: string;
    targetHref?: string;
    notificationKey?: string;
    contextPlatform?: Doc<"prospects">["platform"];
    prospectId?: Id<"prospects">;
    planId?: Id<"outreachPlans">;
    taskId?: Id<"outreachTasks">;
    actionRequestId?: Id<"agentActionRequests">;
    toolCallId?: string;
    threadId?: string;
    // Denormalized prospect data for efficient display
    prospectAvatarUrl?: string;
    prospectDisplayName?: string;
    prospectType?: Doc<"prospects">["prospectType"];
    prospectPlatform?: Doc<"prospects">["platform"];
    prospectScreenName?: string;
    replyCount?: number;
  }
): Promise<Id<"outreachNotifications">> {
  return await createNotificationRecord(ctx, input);
}
