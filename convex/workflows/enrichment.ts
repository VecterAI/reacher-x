// convex/workflows/enrichment.ts
// Per-prospect enrichment workflow
// Triggered after qualification
// Uses core logic from lib/enrichmentCore.ts

import { v } from "convex/values";
import { workflow } from "../lib/workflow";
import { vWorkflowId, type WorkflowCtx } from "@convex-dev/workflow";
import { vResultValidator } from "@convex-dev/workpool";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, internalMutation } from "../lib/functionBuilders";
import { getEnrichmentPool } from "../lib/enrichmentPool";
import { isSetupPreviewFastPathEnabled } from "../lib/previewBatchLimits";
import {
  enrichTwitterProfile,
  enrichLinkedInProfile,
  convertToEvidencePosts,
  deduplicateEvidencePosts,
  type EnrichmentResult,
  type EvidencePost,
  type ICP,
} from "../lib/enrichmentCore";
import {
  indexPainPoints,
  indexProfile,
  type PainPointForRag,
} from "../lib/ragIndexing";
import { logger } from "../../shared/lib/logger";
import {
  enrichmentStatusValidator,
  prospectPlatformValidator,
  workspaceUseCaseKeyValidator,
} from "../validators";
import {
  getWorkspaceUseCase,
  resolveWorkspaceUseCaseKey,
  type WorkspaceUseCaseKey,
} from "../../shared/lib/workspaceUseCases";
import { getNestedRecord, getStringProperty } from "../lib/typeGuards";
import { isWorkspaceAutomationActive } from "../lib/workspaceSystem";
import {
  getProviderCircuitRetryAt,
  type BackgroundWorkBlockReason,
} from "../lib/backgroundWorkGuards";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import {
  sanitizeLinkedInCompanyDataForWorkflow,
  sanitizeLinkedInContactInfoForWorkflow,
  sanitizeLinkedInProfileForWorkflow,
  sanitizeProspectEvidencePostsForWorkflow,
  sanitizeTwitterProfileForWorkflow,
} from "../lib/workflowSafeProspect";
import {
  normalizeLinkedInProfileQueryUrn,
  resolveLinkedInProspectProfileIdentifiers,
} from "../integrations/linkedin/profileIdentity";
import { AUTO_PLAN_GENERATION_THRESHOLD } from "../lib/outreachCore";
import type { ModelRouting } from "../lib/ai";
import { TENANT_JOB_PRIORITY } from "../lib/tenantSchedulerCore";
import { enqueueTenantJobWithRetry } from "../lib/tenantSchedulerEnqueue";
import { completeTenantJob } from "../lib/tenantSchedulerHelpers";
import { awaitRetriedActionResult } from "../lib/retrierWorkflow";
import { KEYWORD_POST_SEARCH_PURPOSE } from "../lib/benchmarkLinkdApiCap";
import {
  DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS,
  LINKEDIN_FINANCE_KEYWORDS,
  hasUsableQualificationProfileData,
  shouldRunLinkedInFinanceKeywordSearch,
  type WorkspaceFinanceTargetingShape,
} from "../lib/linkedinEvidenceReuseCore";
import type { UserPostsSearchResult } from "../integrations/linkedin/searchUserPosts";

// ============================================================================
// Constants
// ============================================================================

/** Finance-related keywords to search for in user's posts */
const FINANCE_KEYWORDS = [...LINKEDIN_FINANCE_KEYWORDS];

/** Max finance posts to fetch per user */
const MAX_FINANCE_POSTS = 10;

/** Max recent LinkedIn profile posts to hydrate for profile-only prospects. */
const MAX_LINKEDIN_RECENT_POSTS = 10;
const enrichmentWorkflowLogger = logger.withScope("EnrichmentWorkflow");

function createEnrichmentClaimToken(prospectId: string) {
  return `pending:${prospectId}:${Date.now().toString(36)}:${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function toWorkflowSafeEvidencePosts(posts: EvidencePost[]): EvidencePost[] {
  return posts.map((post) => ({
    id: post.id,
    text: post.text,
    url: post.url,
    platform: post.platform,
  }));
}

function rehydrateEvidencePosts(
  posts: EvidencePost[],
  sourcePosts: EvidencePost[]
): EvidencePost[] {
  const sourceById = new Map(sourcePosts.map((post) => [post.id, post]));
  return posts.map((post) => sourceById.get(post.id) ?? post);
}

function rehydrateEnrichmentResultEvidence(
  result: EnrichmentResult,
  sourcePosts: EvidencePost[]
): EnrichmentResult {
  return {
    ...result,
    painPoints: result.painPoints.map((painPoint) => ({
      ...painPoint,
      evidencePosts: rehydrateEvidencePosts(
        painPoint.evidencePosts,
        sourcePosts
      ),
    })),
    finance: result.finance
      ? {
          ...result.finance,
          evidencePosts: rehydrateEvidencePosts(
            result.finance.evidencePosts,
            sourcePosts
          ),
        }
      : undefined,
  };
}

type PreparedEnrichmentResult = {
  result: EnrichmentResult;
  evidencePosts: EvidencePost[];
  enrichmentEvidenceFetchedAt?: number;
};

// ============================================================================
// Enrichment Core Actions (Node.js runtime)
// ============================================================================

/**
 * Internal action that runs Twitter enrichment in Node.js runtime.
 * Wraps enrichTwitterProfile from enrichmentCore.ts.
 * Required because workflow handlers run in default Convex runtime (no process.env).
 */
export const runTwitterEnrichmentCore = internalAction({
  args: {
    profile: v.any(),
    extendedBio: v.optional(v.string()),
    evidencePosts: v.array(
      v.object({
        id: v.string(),
        text: v.string(),
        url: v.optional(v.string()),
        platform: prospectPlatformValidator,
      })
    ),
    icps: v.array(
      v.object({
        title: v.string(),
        description: v.string(),
        painPoints: v.array(v.string()),
      })
    ),
    // Optional so in-flight workflow steps recorded before this arg can still
    // replay; telemetry degrades gracefully without it.
    workspaceId: v.optional(v.id("workspaces")),
    workspaceName: v.string(),
    useCaseKey: v.optional(workspaceUseCaseKeyValidator),
    workspaceDescription: v.optional(v.string()),
    routing: v.optional(
      v.union(
        v.literal("fast"),
        v.literal("reasoning"),
        v.literal("onboarding")
      )
    ),
  },
  handler: async (ctx, args) => {
    const result = await enrichTwitterProfile({
      profile: args.profile as Record<string, unknown>,
      extendedBio: args.extendedBio,
      evidencePosts: args.evidencePosts,
      icps: args.icps,
      workspaceName: args.workspaceName,
      useCaseKey: resolveWorkspaceUseCaseKey(args.useCaseKey),
      workspaceDescription: args.workspaceDescription,
      routing: args.routing,
      telemetry: {
        ctx,
        agentName: "Enrichment Evaluator",
        workspaceId: args.workspaceId,
      },
    });

    // Return serializable result (EnrichmentResult)
    return result;
  },
});

/**
 * Internal action that runs LinkedIn enrichment in Node.js runtime.
 * Wraps enrichLinkedInProfile from enrichmentCore.ts.
 * Required because workflow handlers run in default Convex runtime (no process.env).
 */
export const runLinkedInEnrichmentCore = internalAction({
  args: {
    profile: v.any(),
    contactInfo: v.optional(v.any()),
    companyData: v.optional(v.any()),
    evidencePosts: v.array(
      v.object({
        id: v.string(),
        text: v.string(),
        url: v.optional(v.string()),
        platform: prospectPlatformValidator,
      })
    ),
    icps: v.array(
      v.object({
        title: v.string(),
        description: v.string(),
        painPoints: v.array(v.string()),
      })
    ),
    // Optional so in-flight workflow steps recorded before this arg can still
    // replay; telemetry degrades gracefully without it.
    workspaceId: v.optional(v.id("workspaces")),
    workspaceName: v.string(),
    useCaseKey: v.optional(workspaceUseCaseKeyValidator),
    workspaceDescription: v.optional(v.string()),
    routing: v.optional(
      v.union(
        v.literal("fast"),
        v.literal("reasoning"),
        v.literal("onboarding")
      )
    ),
  },
  handler: async (ctx, args) => {
    const result = await enrichLinkedInProfile({
      profile: args.profile as Record<string, unknown>,
      contactInfo: args.contactInfo as Record<string, unknown> | undefined,
      companyData: args.companyData as Record<string, unknown> | undefined,
      evidencePosts: args.evidencePosts,
      icps: args.icps,
      workspaceName: args.workspaceName,
      useCaseKey: resolveWorkspaceUseCaseKey(args.useCaseKey),
      workspaceDescription: args.workspaceDescription,
      routing: args.routing,
      telemetry: {
        ctx,
        agentName: "Enrichment Evaluator",
        workspaceId: args.workspaceId,
      },
    });

    // Return serializable result (EnrichmentResult)
    return result;
  },
});

export const getSetupPreviewFastPathConfigInternal = internalAction({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
  }),
  handler: async () => ({
    enabled: isSetupPreviewFastPathEnabled(),
  }),
});

// ============================================================================
// Enrichment Workflow
// ============================================================================

/**
 * Enriches a single prospect by fetching profile data and extracting insights.
 * Delegates all enrichment logic to enrichmentCore.ts (single source of truth).
 *
 * Flow:
 * 1. Get prospect and workspace data
 * 2. PARALLEL: Fetch profile + Search for finance posts
 * 3. Merge evidence posts + finance posts
 * 4. Call enrichment core for extraction + AI analysis
 * 5. Update prospect with enriched data
 */
export const enrichmentWorkflow = workflow.define({
  args: {
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    force: v.optional(v.boolean()),
  },
  returns: v.object({
    success: v.boolean(),
    enrichmentStatus: enrichmentStatusValidator,
    skipped: v.optional(v.boolean()),
    error: v.optional(v.string()),
  }),
  handler: async (
    step,
    args
  ): Promise<{
    success: boolean;
    enrichmentStatus: "pending" | "enriched" | "partial" | "failed";
    skipped?: boolean;
    error?: string;
  }> => {
    // Step 1: Get prospect data
    const prospect = await step.runQuery(
      internal.prospects.getProspectWorkflowDataInternal,
      {
        prospectId: args.prospectId,
      }
    );

    if (!prospect) {
      return {
        success: false,
        enrichmentStatus: "failed",
        error: "Profile not found",
      };
    }

    await step.runMutation(internal.prospects.setEnrichmentWorkflowId, {
      prospectId: args.prospectId,
      workflowId: String(step.workflowId),
    });

    const isSetupPreview = prospect.origin === "setup_preview";
    if (isSetupPreview) {
      if (!prospect.setupSessionId) {
        await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
          prospectId: args.prospectId,
        });
        return {
          success: true,
          enrichmentStatus: prospect.enrichmentStatus ?? "pending",
        };
      }

      const setupSession = await step.runQuery(
        internal.setupSessions.getByIdInternal,
        {
          sessionId: prospect.setupSessionId,
        }
      );
      if (!setupSession || setupSession.status === "discarded") {
        await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
          prospectId: args.prospectId,
        });
        return {
          success: true,
          enrichmentStatus: prospect.enrichmentStatus ?? "pending",
        };
      }
    }

    // Skip if already enriched
    if (!args.force && prospect.enrichmentStatus === "enriched") {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return { success: true, enrichmentStatus: "enriched" };
    }

    if (prospect.status === "archived") {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return {
        success: true,
        enrichmentStatus: prospect.enrichmentStatus ?? "pending",
        skipped: true,
      };
    }

    if (prospect.qualificationStatus !== "qualified") {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return {
        success: true,
        enrichmentStatus: prospect.enrichmentStatus ?? "pending",
        skipped: true,
      };
    }

    // Step 2: Get workspace for ICPs
    const workspace = await step.runQuery(internal.workspaces.getById, {
      workspaceId: args.workspaceId,
    });

    if (!workspace) {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return {
        success: false,
        enrichmentStatus: "failed",
        error: "Workspace not found",
      };
    }

    // Prepare ICPs
    const icps: ICP[] = (workspace.icps || []).map((icp: any) => ({
      title: icp.title,
      description: icp.description,
      painPoints: icp.painPoints,
    }));

    const workspaceName = workspace.name;
    const useCaseKey = workspace.useCaseKey;
    const workspaceDescription = workspace.description;
    const platform = prospect.platform as "twitter" | "linkedin";
    const prospectData = prospect.data as Record<string, unknown>;
    const previewFastPathConfig =
      isSetupPreview && platform === "twitter"
        ? await step.runAction(
            internal.workflows.enrichment.getSetupPreviewFastPathConfigInternal,
            {}
          )
        : { enabled: false };
    const useFastPreviewPath =
      isSetupPreview && platform === "twitter" && previewFastPathConfig.enabled;

    // Convert existing evidence posts (from qualification) to EvidencePost format
    const qualificationEvidence: EvidencePost[] = convertToEvidencePosts(
      (prospect.evidencePosts || []) as Array<Record<string, unknown>>,
      platform
    );

    // Step 3: Platform-specific enrichment with parallel finance search
    let preparedResult: PreparedEnrichmentResult;

    if (platform === "twitter") {
      preparedResult = await enrichTwitterProspect(step, {
        prospectData,
        qualificationEvidence,
        icps,
        workspaceId: args.workspaceId,
        workspaceName,
        useCaseKey,
        workspaceDescription,
        includeExtendedBio: !useFastPreviewPath,
        includeFinanceSearch: !useFastPreviewPath,
        forcePartial: useFastPreviewPath,
        routing: isSetupPreview ? "onboarding" : "reasoning",
      });
    } else if (platform === "linkedin") {
      preparedResult = await enrichLinkedInProspect(step, {
        prospect: prospect as Record<string, unknown>,
        prospectData,
        qualificationEvidence,
        icps,
        workspace: workspace as WorkspaceFinanceTargetingShape,
        workspaceId: args.workspaceId,
        workspaceName,
        useCaseKey,
        workspaceDescription,
        routing: isSetupPreview ? "onboarding" : "reasoning",
      });
    } else {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return {
        success: false,
        enrichmentStatus: "failed",
        error: `Unknown platform: ${platform}`,
      };
    }
    const enrichmentResult = preparedResult.result;

    // Step 4: Save enrichment result
    const enrichmentUpdate = await step.runMutation(
      internal.prospects.updateProspectEnrichment,
      {
        prospectId: args.prospectId,
        ...enrichmentResult,
        // Convert pain points for storage
        painPoints: enrichmentResult.painPoints.map((pp: any) => ({
          pain: pp.pain,
          solution: pp.solution || undefined,
          evidencePosts: pp.evidencePosts.map((ep: any) => ({
            id: ep.id,
            text: ep.text,
            url: ep.url,
            platform: ep.platform,
            raw: ep.raw,
          })),
        })),
        // Convert finance for storage
        finance: enrichmentResult.finance
          ? {
              displayValue: enrichmentResult.finance.displayValue,
              type: enrichmentResult.finance.type,
              amount: enrichmentResult.finance.amount,
              currency: enrichmentResult.finance.currency,
              evidencePosts: enrichmentResult.finance.evidencePosts.map(
                (ep: any) => ({
                  id: ep.id,
                  text: ep.text,
                  url: ep.url,
                  platform: ep.platform,
                  raw: ep.raw,
                })
              ),
            }
          : undefined,
        evidencePosts: preparedResult.evidencePosts.map(
          (post: EvidencePost) => {
            if (post.raw && typeof post.raw === "object") {
              return post.raw;
            }

            return {
              id: post.id,
              text: post.text,
              url: post.url,
              platform: post.platform,
            };
          }
        ),
        ...(preparedResult.enrichmentEvidenceFetchedAt !== undefined
          ? {
              enrichmentEvidenceFetchedAt:
                preparedResult.enrichmentEvidenceFetchedAt,
            }
          : {}),
        activityLogDescription: (() => {
          if (enrichmentResult.enrichmentStatus === "failed") {
            return undefined;
          }
          const { itemNounSingular, itemNounPlural } =
            getWorkspaceUseCase(useCaseKey).profileSignals;
          const signalCount = enrichmentResult.painPoints.length;
          const signalNoun =
            signalCount === 1 ? itemNounSingular : itemNounPlural;
          return `Found profile details and ${signalCount} ${signalNoun}.`;
        })(),
      }
    );

    // Step 5: Index pain points and profile to RAG
    if (enrichmentResult.enrichmentStatus !== "failed" && !isSetupPreview) {
      await step
        .runAction(internal.workflows.enrichment.indexEnrichmentContext, {
          prospectId: args.prospectId,
          painPoints: enrichmentResult.painPoints.map((pp: any) => ({
            pain: pp.pain,
            solution: pp.solution || undefined,
            evidencePosts: pp.evidencePosts.map((ep: any) => ({
              id: ep.id,
              text: ep.text,
              url: ep.url,
              platform: ep.platform,
            })),
          })),
          briefIntro: enrichmentResult.briefIntro,
          useCaseKey,
        })
        .catch((error: unknown) => {
          enrichmentWorkflowLogger.warn(
            "RAG indexing failed",
            {
              workspaceId: String(args.workspaceId),
              prospectId: String(args.prospectId),
            },
            error instanceof Error ? error : new Error(String(error))
          );
        });

      await step
        .runAction(internal.memory.indexWorkspaceProspectSummaryInternal, {
          workspaceId: String(args.workspaceId),
          prospectId: String(args.prospectId),
          namespace: "patterns",
          displayName:
            enrichmentResult.displayName ||
            prospect.displayName ||
            prospect.title ||
            "Unknown prospect",
          title: enrichmentResult.title || prospect.title,
          briefIntro: enrichmentResult.briefIntro,
          qualificationStatus: prospect.qualificationStatus,
          qualificationScore: prospect.qualificationScore,
          matchedKeywords: prospect.matchedKeywords,
          painPoints: enrichmentResult.painPoints.map((pp: any) => pp.pain),
          useCaseKey,
          finance: enrichmentResult.finance?.displayValue,
          importance: prospect.qualificationScore
            ? Math.min(1, prospect.qualificationScore / 100)
            : 0.65,
        })
        .catch((error: unknown) => {
          enrichmentWorkflowLogger.warn(
            "Workspace summary indexing failed",
            {
              workspaceId: String(args.workspaceId),
              prospectId: String(args.prospectId),
            },
            error instanceof Error ? error : new Error(String(error))
          );
        });

      await step
        .runAction(internal.memory.indexProspectSearchListInternal, {
          prospectId: args.prospectId,
        })
        .catch((error: unknown) => {
          enrichmentWorkflowLogger.warn(
            "Prospect list search RAG indexing failed",
            {
              workspaceId: String(args.workspaceId),
              prospectId: String(args.prospectId),
            },
            error instanceof Error ? error : new Error(String(error))
          );
        });
    }

    if (
      enrichmentResult.enrichmentStatus !== "failed" &&
      enrichmentUpdate.skipped
    ) {
      await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
        prospectId: args.prospectId,
      });
      return {
        success: true,
        enrichmentStatus: enrichmentResult.enrichmentStatus,
        skipped: true,
      };
    }

    await step.runMutation(internal.memory.recordMemoryWorkflowEventInternal, {
      workspaceId: args.workspaceId,
      eventType: "enrichment_completed",
      sourceType: "prospect",
      sourceId: String(args.prospectId),
      workflowName: "enrichmentWorkflow",
      prospectId: args.prospectId,
      payload: {
        enrichmentStatus: enrichmentResult.enrichmentStatus,
        prospectType: enrichmentResult.prospectType,
        painPointCount: enrichmentResult.painPoints.length,
        hasFinance: Boolean(enrichmentResult.finance),
      },
      eventKey: `enrichment:${String(step.workflowId)}:completed`,
    });

    // Step 6: Auto-generate outreach plan for high-match prospects (>= 80 score)
    // Starts a durable, idempotent plan-generation workflow.
    if (
      !isSetupPreview &&
      enrichmentResult.enrichmentStatus !== "failed" &&
      prospect.qualificationScore !== undefined &&
      prospect.qualificationScore >= AUTO_PLAN_GENERATION_THRESHOLD
    ) {
      const styleReady =
        workspace?.styleProfileStatus === "ready" &&
        typeof workspace.styleProfileVersion === "number" &&
        workspace.styleProfileVersion > 0;

      if (!styleReady) {
        await step.runMutation(internal.prospects.updatePlanGenerationStatus, {
          prospectId: args.prospectId,
          status: "idle",
        });
      } else {
        // Check if plan already exists
        const existingPlan = await step.runQuery(
          internal.outreach.getProspectActivePlanInternal,
          { prospectId: args.prospectId }
        );

        if (!existingPlan) {
          await step
            .runAction(internal.outreachActions.startAutoPlanGeneration, {
              prospectId: args.prospectId,
              workspaceId: args.workspaceId,
              userId: prospect.userId,
            })
            .catch((error: unknown) => {
              enrichmentWorkflowLogger.warn(
                "Auto plan generation enqueue failed",
                {
                  workspaceId: String(args.workspaceId),
                  prospectId: String(args.prospectId),
                },
                error instanceof Error ? error : new Error(String(error))
              );
              // Don't fail enrichment if plan generation fails to enqueue
            });
        }
      }
    }

    await step.runMutation(internal.prospects.clearEnrichmentWorkflowId, {
      prospectId: args.prospectId,
    });

    return {
      success: enrichmentResult.enrichmentStatus !== "failed",
      enrichmentStatus: enrichmentResult.enrichmentStatus,
    };
  },
});

// ============================================================================
// Platform-specific Enrichment Functions
// ============================================================================

/**
 * Enrich a Twitter prospect.
 * Runs profile fetch and finance post search in parallel.
 */
async function enrichTwitterProspect(
  step: WorkflowCtx,
  params: {
    prospectData: Record<string, unknown>;
    qualificationEvidence: EvidencePost[];
    icps: ICP[];
    workspaceId: Id<"workspaces">;
    workspaceName: string;
    useCaseKey?: WorkspaceUseCaseKey;
    workspaceDescription?: string;
    includeExtendedBio?: boolean;
    includeFinanceSearch?: boolean;
    forcePartial?: boolean;
    routing?: ModelRouting;
  }
) {
  const {
    prospectData,
    qualificationEvidence,
    icps,
    workspaceId,
    workspaceName,
    useCaseKey,
    workspaceDescription,
    includeExtendedBio = true,
    includeFinanceSearch = true,
    forcePartial = false,
    routing,
  } = params;

  // Extract screen_name for API calls (with runtime type guards)
  const user = getNestedRecord(prospectData, "user");
  const author = getNestedRecord(prospectData, "author");
  const screenName =
    getStringProperty(user, "screen_name") ||
    getStringProperty(author, "screen_name") ||
    null;

  if (!screenName) {
    // No screen_name, use existing data only - use step.runAction for Node.js runtime
    const workflowSafeEvidence = toWorkflowSafeEvidencePosts(
      qualificationEvidence
    );
    const enrichmentResult: EnrichmentResult = await step.runAction(
      internal.workflows.enrichment.runTwitterEnrichmentCore,
      {
        profile: (user || author || prospectData) as Record<string, unknown>,
        evidencePosts: workflowSafeEvidence,
        icps,
        workspaceId,
        workspaceName,
        useCaseKey,
        workspaceDescription,
        routing,
      }
    );
    const finalResult = rehydrateEnrichmentResultEvidence(
      enrichmentResult,
      qualificationEvidence
    );
    if (!forcePartial || finalResult.enrichmentStatus === "failed") {
      return { result: finalResult, evidencePosts: qualificationEvidence };
    }
    const partialResult: EnrichmentResult = {
      ...finalResult,
      enrichmentStatus: "partial",
      finance: undefined,
    };
    return { result: partialResult, evidencePosts: qualificationEvidence };
  }

  // Run profile fetch and finance search in PARALLEL
  const [profileResult, financePostsResult] = await Promise.all([
    // Fetch profile with extended bio
    step
      .runAction(internal.integrations.twitter.getProfile.getProfile, {
        username: screenName,
        includeExtendedBio,
      })
      .catch((error: unknown) => {
        enrichmentWorkflowLogger.warn(
          "Twitter profile fetch failed",
          { workspaceName, screenName },
          error instanceof Error ? error : new Error(String(error))
        );
        return { success: false, profile: null, extendedBio: undefined };
      }),

    // Search for finance posts
    includeFinanceSearch
      ? step
          .runAction(api.integrations.twitter.searchUserPosts.searchUserPosts, {
            screenName,
            keywords: FINANCE_KEYWORDS,
            maxPosts: MAX_FINANCE_POSTS,
          })
          .catch((error: unknown) => {
            enrichmentWorkflowLogger.warn(
              "Twitter finance search failed",
              { workspaceName, screenName },
              error instanceof Error ? error : new Error(String(error))
            );
            return { success: false, posts: [], matchedKeywords: [] };
          })
      : Promise.resolve({ success: false, posts: [], matchedKeywords: [] }),
  ]);

  // Convert finance posts to EvidencePost format
  const financePosts = convertToEvidencePosts(
    sanitizeProspectEvidencePostsForWorkflow(
      (financePostsResult.posts || []) as unknown as Array<
        Record<string, unknown>
      >,
      "twitter"
    ),
    "twitter"
  );

  // Merge and deduplicate all posts
  const allPosts = deduplicateEvidencePosts([
    ...qualificationEvidence,
    ...financePosts,
  ]);

  // Determine profile to use
  const profile =
    profileResult.success && profileResult.profile
      ? sanitizeTwitterProfileForWorkflow(
          profileResult.profile as unknown as Record<string, unknown>
        )
      : ((user || author || prospectData) as Record<string, unknown>);

  // Call enrichment via step.runAction for Node.js runtime (process.env support)
  const workflowSafeEvidence = toWorkflowSafeEvidencePosts(allPosts);
  const enrichmentResult: EnrichmentResult = await step.runAction(
    internal.workflows.enrichment.runTwitterEnrichmentCore,
    {
      profile,
      extendedBio: profileResult.extendedBio,
      evidencePosts: workflowSafeEvidence,
      icps,
      workspaceId,
      workspaceName,
      useCaseKey,
      workspaceDescription,
      routing,
    }
  );
  const finalResult = rehydrateEnrichmentResultEvidence(
    enrichmentResult,
    allPosts
  );
  if (!forcePartial || finalResult.enrichmentStatus === "failed") {
    return { result: finalResult, evidencePosts: allPosts };
  }
  const partialResult: EnrichmentResult = {
    ...finalResult,
    enrichmentStatus: "partial",
    finance: undefined,
  };
  return { result: partialResult, evidencePosts: allPosts };
}

/**
 * Enrich a LinkedIn prospect.
 * Reuses fresh qualification evidence (profile + recent posts) when present to
 * avoid duplicate provider calls. Never fetches paid contact info up front
 * (contact info is fetched lazily on demand and cached). Gates and caps the
 * finance keyword post search based on already-fetched posts and workspace
 * targeting signals.
 */
export async function enrichLinkedInProspect(
  step: WorkflowCtx,
  params: {
    prospect: Record<string, unknown>;
    prospectData: Record<string, unknown>;
    qualificationEvidence: EvidencePost[];
    icps: ICP[];
    workspace?: WorkspaceFinanceTargetingShape;
    workspaceId: Id<"workspaces">;
    workspaceName: string;
    useCaseKey?: WorkspaceUseCaseKey;
    workspaceDescription?: string;
    routing?: ModelRouting;
  }
): Promise<PreparedEnrichmentResult> {
  const {
    prospect,
    prospectData,
    qualificationEvidence,
    icps,
    workspace,
    workspaceId,
    workspaceName,
    useCaseKey,
    workspaceDescription,
    routing,
  } = params;
  const resolvedWorkspaceDescription =
    workspaceDescription ?? workspace?.description;

  const qualificationProfileData = hasUsableQualificationProfileData(
    prospect.qualificationProfileData
  )
    ? prospect.qualificationProfileData
    : undefined;
  const reuseFreshQualificationEvidence =
    prospect.isQualificationEvidenceFresh === true &&
    qualificationProfileData !== undefined;

  const initialIdentifiers =
    resolveLinkedInProspectProfileIdentifiers(prospect);
  const qualificationIdentifiers = qualificationProfileData
    ? resolveLinkedInProspectProfileIdentifiers({
        data: qualificationProfileData,
      })
    : {};
  const username =
    initialIdentifiers.username ?? qualificationIdentifiers.username;
  const profileUrn =
    initialIdentifiers.profileUrn ?? qualificationIdentifiers.profileUrn;

  if (!username && !profileUrn && !reuseFreshQualificationEvidence) {
    // No identifier and no fresh stored profile, use existing data only
    const workflowSafeEvidence = toWorkflowSafeEvidencePosts(
      qualificationEvidence
    );
    const enrichmentResult: EnrichmentResult = await step.runAction(
      internal.workflows.enrichment.runLinkedInEnrichmentCore,
      {
        profile: prospectData,
        evidencePosts: workflowSafeEvidence,
        icps,
        workspaceId,
        workspaceName,
        useCaseKey,
        workspaceDescription: resolvedWorkspaceDescription,
        routing,
      }
    );
    return {
      result: rehydrateEnrichmentResultEvidence(
        enrichmentResult,
        qualificationEvidence
      ),
      evidencePosts: qualificationEvidence,
    };
  }

  let sanitizedProfile: Record<string, unknown> | undefined;
  let freeProfileContactInfo: Record<string, unknown> | undefined;
  let recentPosts: EvidencePost[] = [];
  let fetchedLiveRecentPosts = false;
  let resolvedProfileUrn = profileUrn;

  if (reuseFreshQualificationEvidence && qualificationProfileData) {
    // Qualification already fetched and persisted this profile and its recent
    // posts within the freshness window; skip live profile and recent-posts reads.
    sanitizedProfile = sanitizeLinkedInProfileForWorkflow(
      qualificationProfileData
    );
    resolvedProfileUrn =
      normalizeLinkedInProfileQueryUrn(
        getStringProperty(sanitizedProfile, "urn")
      ) ?? profileUrn;
  } else {
    const profileResult = await step
      .runAction(internal.integrations.linkedin.getProfile.getProfile, {
        username,
        urn: profileUrn,
        // Contact info is fetched lazily on demand (profile panel / outreach)
        // instead of up front for every enriched match.
        includeContactInfo: false,
      })
      .catch((error: unknown) => {
        enrichmentWorkflowLogger.warn(
          "LinkedIn profile fetch failed",
          { workspaceName, username, profileUrn },
          error instanceof Error ? error : new Error(String(error))
        );
        return { success: false, profile: null, contactInfo: undefined };
      });

    if (profileResult.success && profileResult.profile) {
      sanitizedProfile = sanitizeLinkedInProfileForWorkflow(
        profileResult.profile as unknown as Record<string, unknown>
      );
      // On treg.to, free profile fields (e.g. websites) may come back on the
      // single profile call even with includeContactInfo: false.
      freeProfileContactInfo = profileResult.contactInfo as
        | Record<string, unknown>
        | undefined;
    }

    resolvedProfileUrn =
      normalizeLinkedInProfileQueryUrn(
        getStringProperty(
          profileResult.profile as Record<string, unknown> | undefined,
          "urn"
        )
      ) ?? profileUrn;

    if (resolvedProfileUrn) {
      const recentPostsResult = await step
        .runAction(
          internal.integrations.linkedin.getProfilePosts
            .getProfilePostsInternal,
          {
            urn: resolvedProfileUrn,
            maxPosts: MAX_LINKEDIN_RECENT_POSTS,
          }
        )
        .then((result) => ({
          posts: result.posts,
          fetchedLive: !result.unavailableReason,
        }))
        .catch((error: unknown) => {
          enrichmentWorkflowLogger.warn(
            "LinkedIn recent posts fetch failed",
            { workspaceName, username, profileUrn: resolvedProfileUrn },
            error instanceof Error ? error : new Error(String(error))
          );
          return { posts: [], fetchedLive: false };
        });

      fetchedLiveRecentPosts = recentPostsResult.fetchedLive;
      recentPosts = convertToEvidencePosts(
        sanitizeProspectEvidencePostsForWorkflow(
          (recentPostsResult.posts || []) as unknown as Array<
            Record<string, unknown>
          >,
          "linkedin"
        ),
        "linkedin"
      );
    }
  }

  const basePosts = deduplicateEvidencePosts([
    ...qualificationEvidence,
    ...recentPosts,
  ]);

  const financeKeywordSearchMaxCalls =
    typeof prospect.financeKeywordSearchMaxCalls === "number" &&
    Number.isFinite(prospect.financeKeywordSearchMaxCalls)
      ? prospect.financeKeywordSearchMaxCalls
      : DEFAULT_LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS;
  const financeSearchDecision = shouldRunLinkedInFinanceKeywordSearch({
    maxCalls: financeKeywordSearchMaxCalls,
    workspace,
    existingPosts: basePosts,
  });

  const financePostsResult =
    resolvedProfileUrn && financeSearchDecision.shouldRun
      ? await awaitRetriedActionResult(step, {
          start:
            internal.integrations.linkedin.searchUserPostsQueue
              .startUserPostsSearchForResult,
          startArgs: {
            urn: resolvedProfileUrn,
            keywords: FINANCE_KEYWORDS,
            maxPosts: MAX_FINANCE_POSTS,
            maxCalls: financeSearchDecision.maxCalls,
            // The only LinkdAPI calls the development benchmark cap counts;
            // a refusal ends the search with the posts already found.
            purpose: KEYWORD_POST_SEARCH_PURPOSE,
          },
          label: "enrichment:linkedin-finance-posts",
        })
          .then((result) => result.returnValue as UserPostsSearchResult)
          .catch((error: unknown) => {
            enrichmentWorkflowLogger.warn(
              "LinkedIn finance search failed",
              { workspaceName, username, profileUrn: resolvedProfileUrn },
              error instanceof Error ? error : new Error(String(error))
            );
            return { success: false, posts: [], matchedKeywords: [] };
          })
      : { success: false, posts: [], matchedKeywords: [] };

  // Convert finance posts to EvidencePost format
  const financePosts = convertToEvidencePosts(
    sanitizeProspectEvidencePostsForWorkflow(
      (financePostsResult.posts || []) as unknown as Array<
        Record<string, unknown>
      >,
      "linkedin"
    ),
    "linkedin"
  );

  // Merge and deduplicate all posts
  const allPosts = deduplicateEvidencePosts([...basePosts, ...financePosts]);

  // Fetch company data if this is a company profile
  let companyData: Record<string, unknown> | undefined;
  const linkedinUrl = getStringProperty(sanitizedProfile, "linkedinUrl") || "";

  if (linkedinUrl.includes("/company/")) {
    try {
      const companyResult = await step.runAction(
        internal.integrations.linkedin.getCompany.getCompany,
        { name: username }
      );
      if (companyResult.success && companyResult.company) {
        companyData = sanitizeLinkedInCompanyDataForWorkflow(
          companyResult.company as unknown as Record<string, unknown>
        );
      }
    } catch (error) {
      enrichmentWorkflowLogger.warn(
        "LinkedIn company fetch failed",
        { workspaceName, username, profileUrn: resolvedProfileUrn },
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  // Determine profile to use
  const profile =
    sanitizedProfile ?? sanitizeLinkedInProfileForWorkflow(prospectData);

  // Call enrichment via step.runAction for Node.js runtime (process.env support)
  const workflowSafeEvidence = toWorkflowSafeEvidencePosts(allPosts);
  const enrichmentResult: EnrichmentResult = await step.runAction(
    internal.workflows.enrichment.runLinkedInEnrichmentCore,
    {
      profile,
      contactInfo: sanitizeLinkedInContactInfoForWorkflow(
        freeProfileContactInfo
      ),
      companyData,
      evidencePosts: workflowSafeEvidence,
      icps,
      workspaceId,
      workspaceName,
      useCaseKey,
      workspaceDescription: resolvedWorkspaceDescription,
      routing,
    }
  );
  return {
    result: rehydrateEnrichmentResultEvidence(enrichmentResult, allPosts),
    evidencePosts: allPosts,
    ...(fetchedLiveRecentPosts && enrichmentResult.enrichmentStatus !== "failed"
      ? { enrichmentEvidenceFetchedAt: enrichmentResult.enrichedAt }
      : {}),
  };
}

// ============================================================================
// Enrichment Starter
// ============================================================================

/**
 * Run enrichment workflow for a prospect.
 */
export const runEnrichmentWorkflow = internalAction({
  args: {
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    claimToken: v.optional(v.string()),
    force: v.optional(v.boolean()),
    tenantJobId: v.optional(v.id("tenantJobs")),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    workflowId: string;
    blockedReasons?: BackgroundWorkBlockReason[];
  }> => {
    const releaseClaim = async () => {
      if (!args.claimToken) {
        return;
      }

      await ctx.runAction(
        internal.prospects
          .replaceEnrichmentWorkflowIdIfMatchesWithRetryInternal,
        {
          prospectId: args.prospectId,
          expectedWorkflowId: args.claimToken,
        }
      );
    };

    if (args.claimToken) {
      const prospect = await ctx.runQuery(
        internal.prospects.getProspectInternal,
        {
          prospectId: args.prospectId,
        }
      );
      if (
        !prospect ||
        prospect.status === "archived" ||
        (!args.force && prospect.enrichmentStatus === "enriched") ||
        prospect.enrichmentWorkflowId !== args.claimToken
      ) {
        return { workflowId: "" };
      }
    }

    // Rechecked at execution time because tenant-scheduler and recovery
    // dispatch reach this action directly: a workspace that paused, hit its
    // match limit, or lost its provider after the claim must not spend
    // enrichment LLM and provider calls. The claim is released so a later
    // resume can claim cleanly.
    const gate = await ctx.runQuery(
      internal.lib.backgroundWorkGuards.checkBackgroundWorkAllowedInternal,
      { workspaceId: args.workspaceId, prospectId: args.prospectId }
    );
    if (!gate.allowed) {
      if (gate.reasons.includes("provider_circuit_open")) {
        await ctx.runMutation(
          internal.workflows.enrichment.retryEnrichmentAfterCircuitInternal,
          {
            prospectId: args.prospectId,
            claimToken: args.claimToken,
            force: args.force,
          }
        );
      } else {
        await releaseClaim();
      }
      return { workflowId: "", blockedReasons: gate.reasons };
    }

    let wfId = "";
    try {
      wfId = String(
        await workflow.start(
          ctx,
          internal.workflows.enrichment.enrichmentWorkflow,
          {
            prospectId: args.prospectId,
            workspaceId: args.workspaceId,
            force: args.force,
          },
          {
            onComplete:
              internal.workflows.enrichment.handleEnrichmentWorkflowComplete,
            context: { tenantJobId: args.tenantJobId },
          }
        )
      );
    } catch (error) {
      await releaseClaim();
      throw error;
    }

    if (args.claimToken) {
      await ctx.runAction(
        internal.prospects
          .replaceEnrichmentWorkflowIdIfMatchesWithRetryInternal,
        {
          prospectId: args.prospectId,
          expectedWorkflowId: args.claimToken,
          nextWorkflowId: wfId,
        }
      );
    }

    return { workflowId: wfId };
  },
});

/**
 * Release the claim and schedule enrichment again once the provider should be
 * back. Both happen in one transaction, because no recovery job picks up
 * enrichment that was released without a new start.
 */
export const retryEnrichmentAfterCircuitInternal = internalMutation({
  args: {
    prospectId: v.id("prospects"),
    claimToken: v.optional(v.string()),
    force: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const prospect = await ctx.db.get(args.prospectId);
    // Any other claim means another enrichment run already took over.
    if (!prospect || prospect.enrichmentWorkflowId !== args.claimToken) {
      return null;
    }
    if (args.claimToken) {
      await ctx.db.patch(args.prospectId, {
        enrichmentWorkflowId: undefined,
        updatedAt: getCurrentUTCTimestamp(),
      });
    }

    await ctx.scheduler.runAt(
      await getProviderCircuitRetryAt(
        ctx,
        prospect.platform,
        getCurrentUTCTimestamp()
      ),
      internal.workflows.enrichment.startEnrichment,
      {
        prospectId: prospect._id,
        workspaceId: prospect.workspaceId,
        force: args.force,
      }
    );
    return null;
  },
});

export const handleEnrichmentWorkflowComplete = internalMutation({
  args: {
    workflowId: vWorkflowId,
    result: vResultValidator,
    context: v.object({
      tenantJobId: v.optional(v.id("tenantJobs")),
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!args.context.tenantJobId) return null;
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
    return null;
  },
});

/**
 * Start enrichment for a prospect via Workpool.
 * Called after qualification completes successfully.
 * This enqueues the workflow through Workpool to limit concurrent executions.
 */
export const startEnrichment = internalAction({
  args: {
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ workId: string }> => {
    const prospect = await ctx.runQuery(
      internal.prospects.getProspectInternal,
      {
        prospectId: args.prospectId,
      }
    );
    if (!prospect) {
      return { workId: "" };
    }

    // Enrichment runs LLM extraction, so it must not start on a workspace
    // whose discovery pipeline is paused, stopped, plan limited, or being
    // deleted. The qualification, prospecting, and resume callers only fire
    // while the workspace is running; this guard closes the race where the
    // workspace stops between triggering and claiming enrichment.
    const workspace = await ctx.runQuery(internal.workspaces.getById, {
      workspaceId: args.workspaceId,
    });
    if (!workspace || !isWorkspaceAutomationActive(workspace)) {
      return { workId: "" };
    }

    const capacity = await ctx.runQuery(
      internal.workflows.prospecting.checkProspectLimitInternal,
      { workspaceId: args.workspaceId }
    );
    if (capacity.limitReached) return { workId: "" };

    const paidEligibility = await ctx.runQuery(
      internal.plans.getPaidFeatureEligibilityByUserId,
      {
        userId: prospect.userId,
      }
    );
    if (!paidEligibility.allowed) {
      return { workId: "" };
    }

    const claimToken = createEnrichmentClaimToken(String(args.prospectId));
    const claimResult = await ctx.runMutation(
      internal.prospects.claimEnrichmentWorkflowIdInternal,
      {
        prospectId: args.prospectId,
        workflowId: claimToken,
        allowPartial: true,
        force: args.force,
      }
    );
    if (!claimResult.claimed) {
      return { workId: "" };
    }

    try {
      const tenantRoute = await enqueueTenantJobWithRetry(ctx, {
        workspaceId: args.workspaceId,
        userId: prospect.userId,
        class: "background",
        priority: TENANT_JOB_PRIORITY.background,
        idempotencyKey: `enrichment:${String(args.prospectId)}:${claimToken}`,
        payload: {
          kind: "enrichment",
          prospectId: args.prospectId,
          workspaceId: args.workspaceId,
          claimToken,
          force: args.force,
          preview: false,
        },
      });
      if (tenantRoute.route === "enforced") {
        return { workId: String(tenantRoute.jobId) };
      }

      const workId = await getEnrichmentPool().enqueueAction(
        ctx,
        internal.workflows.enrichment.runEnrichmentWorkflow,
        {
          prospectId: args.prospectId,
          workspaceId: args.workspaceId,
          claimToken,
          force: args.force,
        }
      );

      return { workId: workId.toString() };
    } catch (error) {
      await ctx.runAction(
        internal.prospects
          .replaceEnrichmentWorkflowIdIfMatchesWithRetryInternal,
        {
          prospectId: args.prospectId,
          expectedWorkflowId: claimToken,
        }
      );
      throw error;
    }
  },
});

export const indexEnrichmentContext = internalAction({
  args: {
    prospectId: v.string(),
    painPoints: v.array(
      v.object({
        pain: v.string(),
        solution: v.optional(v.string()),
        evidencePosts: v.array(
          v.object({
            id: v.string(),
            text: v.string(),
            url: v.optional(v.string()),
            platform: prospectPlatformValidator,
          })
        ),
      })
    ),
    briefIntro: v.optional(v.string()),
    useCaseKey: v.optional(workspaceUseCaseKeyValidator),
  },
  handler: async (ctx, args) => {
    // Index profile signals and fit notes
    const painPointsForRag: PainPointForRag[] = args.painPoints.map((pp) => ({
      pain: pp.pain,
      solution: pp.solution,
      evidencePosts: pp.evidencePosts,
    }));

    const painResult = await indexPainPoints(
      ctx,
      args.prospectId,
      painPointsForRag,
      args.useCaseKey ? resolveWorkspaceUseCaseKey(args.useCaseKey) : undefined
    );

    // Index profile/brief intro
    let profileIndexed = false;
    if (args.briefIntro) {
      const profileResult = await indexProfile(
        ctx,
        args.prospectId,
        args.briefIntro
      );
      profileIndexed = profileResult.indexed;
    }

    return {
      painPointsIndexed: painResult.indexed,
      profileIndexed,
    };
  },
});
