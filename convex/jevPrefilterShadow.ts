"use node";

// Jev pre-filter action (shadow or enforce mode): asks the Jev decision model
// for hard-fail signals (exclusion hit, required miss, near-certain bot) BEFORE
// paid qualification runs, and records what it decided in jevPrefilterShadowEvents.
// In shadow mode it never changes qualification behavior. In enforce mode the
// caller skips paid qualification on would_kill results. This action never throws
// so the workflow step cannot fail.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { internalAction } from "./lib/functionBuilders";
import { resolveJevPrefilterMode } from "./jevPrefilterStore";
import { callJevDecisions, getJevModel } from "./lib/jevClient";
import {
  appendJevProfileCandidate,
  buildJevQualificationQuestions,
  buildJevQualificationState,
  hasCompleteJevReplayAnswers,
  hasSubstantiveProfileData,
  replayJevQualification,
} from "./lib/jevEvalCore";
import {
  evaluateJevHardFailSignals,
  getJevFallbackAuthorIds,
  hasRichLinkedInProfile,
  isJevPrefilterCriterionEligible,
  resolveJevProspectProfileData,
  type JevPrefilterSignalReason,
} from "./lib/jevPrefilterCore";
import type { QualificationResult } from "./lib/qualificationCore";
import { prepareQualificationCandidates } from "./lib/qualificationEvidenceCore";
import { createEmptyQualificationScoreBreakdown } from "./lib/qualificationScoringCore";
import {
  buildLegacyWorkspaceTargetingSpec,
  type WorkspaceTargetingSpec,
} from "./lib/targetingSpecCore";
import { formatSyntheticTargetingExamples } from "./lib/syntheticProfileCore";
import { QUALIFICATION_THRESHOLD } from "../shared/lib/qualificationConstants";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

// Mirrors qualificationCore.MAX_EVIDENCE_POSTS (kept local to avoid importing
// the qualification model stack into this shadow step).
const MAX_CANDIDATE_POSTS = 20;

export type JevPrefilterShadowResult = {
  ok: boolean;
  skipped?: boolean;
  decision?: "would_kill" | "would_pass" | "skipped";
  reasonCodes?: string[];
  reasons?: JevPrefilterSignalReason[];
  model?: string;
  costUsd?: number;
  botProbability?: number;
  candidateCount?: number;
  error?: string;
};

export const runJevPrefilterShadowInternal = internalAction({
  args: {
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, args): Promise<JevPrefilterShadowResult> => {
    const mode = resolveJevPrefilterMode(process.env.JEV_PREFILTER_MODE);
    if (mode === "off") {
      return { ok: true, skipped: true, decision: "skipped" };
    }

    try {
      const [prospect, workspace] = await Promise.all([
        ctx.runQuery(internal.jevEvalQueries.getJevEvalProspectInternal, {
          prospectId: args.prospectId,
        }),
        ctx.runQuery(internal.jevEvalQueries.resolveJevEvalWorkspaceInternal, {
          workspaceId: args.workspaceId,
        }),
      ]);
      if (!prospect || !workspace) {
        return { ok: true, skipped: true, decision: "skipped" };
      }

      const profileData = resolveJevProspectProfileData({
        data: prospect.data,
        qualificationProfileData: prospect.qualificationProfileData,
      });
      const socialCandidates = prepareQualificationCandidates({
        platform: prospect.platform,
        evidencePosts: prospect.evidencePosts.slice(0, MAX_CANDIDATE_POSTS),
        profileData,
        discoveryQueries: prospect.qualificationKeywords,
        additionalAuthorIds: getJevFallbackAuthorIds(prospect.data),
      });
      const candidates = appendJevProfileCandidate({
        platform: prospect.platform,
        discoverySource: prospect.discoverySource ?? undefined,
        profileData,
        discoveryQueries: prospect.qualificationKeywords,
        candidates: socialCandidates,
      });
      const hasPosts = socialCandidates.length > 0;
      const targetingSpec =
        workspace.targetingSpec ??
        buildLegacyWorkspaceTargetingSpec({
          description: workspace.description,
          profiles: workspace.icps ?? [],
        });
      const hasProfileData = hasSubstantiveProfileData(profileData);
      const eligibleCriterionIds = new Set(
        targetingSpec.criteria
          .filter((criterion) =>
            isJevPrefilterCriterionEligible(criterion, hasPosts)
          )
          .map((criterion) => criterion.id)
      );
      const hasEligibleCriteria = eligibleCriterionIds.size > 0;

      const now = getCurrentUTCTimestamp();
      if (!hasPosts && (!hasProfileData || !hasEligibleCriteria)) {
        await ctx.runMutation(
          internal.jevPrefilterStore.recordJevPrefilterShadowEventInternal,
          {
            workspaceId: args.workspaceId,
            userId: args.userId,
            prospectId: args.prospectId,
            decision: "skipped",
            reasons: ["no_replayable_candidates"],
            model: getJevModel(),
            costUsd: 0,
            latencyMs: 0,
            storedQualificationStatus:
              prospect.qualificationStatus ?? undefined,
          }
        );
        return { ok: true, decision: "skipped", reasonCodes: [] };
      }

      const bundle = buildJevQualificationState({
        icpDescription: workspace.description,
        targetingSpec,
        profileData,
        candidates,
        currentUtcDate: new Date(now).toISOString().slice(0, 10),
        painPoints: (workspace.icps ?? []).flatMap(
          (icp) => icp.painPoints ?? []
        ),
        syntheticExamplesText: formatSyntheticTargetingExamples(
          workspace.icps ?? []
        ),
        discoveryQueries: prospect.qualificationKeywords,
      });
      const questions = buildJevQualificationQuestions({
        targetingSpec,
        candidates,
        includeActivityCriteria: hasPosts,
        includeGoalAssessment: true,
        includeSupportQuestions: true,
      });

      const call = await callJevDecisions({
        state: bundle.state,
        questions,
        sessionId: `jev-prefilter-${args.workspaceId}`,
      });
      const signals = evaluateJevHardFailSignals({
        targetingSpec,
        answers: call.response.answers,
        hasPosts,
        hasRichProfile: !hasPosts && hasRichLinkedInProfile(profileData),
      });
      const hasCompleteReplayAnswers = hasCompleteJevReplayAnswers({
        questions,
        answers: call.response.answers,
      });
      const replay = hasCompleteReplayAnswers
        ? replayJevQualification({
            targetingSpec,
            candidates,
            answers: call.response.answers,
            now,
            threshold: QUALIFICATION_THRESHOLD,
          })
        : undefined;
      const resolvedModel = call.response.model || getJevModel();

      await ctx.runMutation(
        internal.jevPrefilterStore.recordJevPrefilterShadowEventInternal,
        {
          workspaceId: args.workspaceId,
          userId: args.userId,
          prospectId: args.prospectId,
          decision: signals.decision,
          reasons: signals.reasonCodes,
          botProbability: signals.botProbability,
          ...(replay
            ? {
                shadowReplayScore: replay.breakdown.total,
                shadowReplayQualified: replay.qualified,
              }
            : {}),
          model: resolvedModel,
          costUsd: call.response.usage.cost,
          latencyMs: call.latencyMs,
          storedQualificationStatus: prospect.qualificationStatus ?? undefined,
        }
      );

      console.info(
        `[JevPrefilter] mode=${mode} prospect=${args.prospectId} decision=${signals.decision} replayScore=${replay ? replay.breakdown.total : "incomplete"} profileOnly=${!hasPosts} reasons=${signals.reasonCodes.join(",") || "none"} cost=$${call.response.usage.cost.toFixed(4)} latency=${call.latencyMs}ms`
      );

      return {
        ok: true,
        decision: signals.decision,
        reasonCodes: signals.reasonCodes,
        reasons: signals.reasons,
        model: resolvedModel,
        costUsd: call.response.usage.cost,
        botProbability: signals.botProbability,
        candidateCount: candidates.length,
      };
    } catch (error) {
      // Pre-filter telemetry/failures must never break qualification.
      const message = error instanceof Error ? error.message : String(error);
      console.error("[JevPrefilter] Pre-filter evaluation failed:", message);
      return { ok: false, error: message };
    }
  },
});

/**
 * Screen a freshly fetched LinkedIn people-search profile with Jev before
 * paying for `user.posts` and LLM qualification. Never throws so Jev outages
 * fall through safely to full evidence gathering and evaluation.
 */
export async function evaluateFullProfileJevPrefilter(
  ctx: ActionCtx,
  args: {
    workspace: Doc<"workspaces">;
    prospect: Doc<"prospects">;
    targetingSpec: WorkspaceTargetingSpec;
    profileData: Record<string, unknown>;
    discoveryQueries: string[];
  }
): Promise<{ killed: false } | { killed: true; result: QualificationResult }> {
  const mode = resolveJevPrefilterMode(process.env.JEV_PREFILTER_MODE);
  if (mode === "off") return { killed: false };

  try {
    const profileData = resolveJevProspectProfileData({
      data: args.prospect.data,
      qualificationProfileData: args.profileData,
    });
    const storedEvidencePosts = Array.isArray(args.prospect.evidencePosts)
      ? args.prospect.evidencePosts.filter(
          (post): post is Record<string, unknown> =>
            typeof post === "object" && post !== null && !Array.isArray(post)
        )
      : [];
    const existingSocialCandidates = prepareQualificationCandidates({
      platform: args.prospect.platform,
      evidencePosts: storedEvidencePosts.slice(0, MAX_CANDIDATE_POSTS),
      profileData,
      discoveryQueries: args.discoveryQueries,
      additionalAuthorIds: getJevFallbackAuthorIds(args.prospect.data),
    });
    // Never let a profile-only pre-filter discard existing usable posts.
    if (existingSocialCandidates.length > 0) {
      return { killed: false };
    }
    const candidates = appendJevProfileCandidate({
      platform: args.prospect.platform,
      discoverySource: args.prospect.discoverySource ?? undefined,
      profileData,
      discoveryQueries: args.discoveryQueries,
      candidates: [],
    });
    const hasProfileData = hasSubstantiveProfileData(profileData);
    const hasEligibleCriteria = args.targetingSpec.criteria.some((criterion) =>
      isJevPrefilterCriterionEligible(criterion, false)
    );
    if (!hasProfileData || !hasEligibleCriteria) {
      return { killed: false };
    }

    const now = getCurrentUTCTimestamp();
    const bundle = buildJevQualificationState({
      icpDescription: args.workspace.description,
      targetingSpec: args.targetingSpec,
      profileData,
      candidates,
      currentUtcDate: new Date(now).toISOString().slice(0, 10),
      painPoints: (args.workspace.icps ?? []).flatMap(
        (icp) => icp.painPoints ?? []
      ),
      syntheticExamplesText: formatSyntheticTargetingExamples(
        args.workspace.icps ?? []
      ),
      discoveryQueries: args.discoveryQueries,
    });
    const questions = buildJevQualificationQuestions({
      targetingSpec: args.targetingSpec,
      candidates,
      includeActivityCriteria: false,
      includeGoalAssessment: true,
      includeSupportQuestions: true,
    });

    const call = await callJevDecisions({
      state: bundle.state,
      questions,
      sessionId: `jev-full-profile-${args.workspace._id}`,
    });
    const signals = evaluateJevHardFailSignals({
      targetingSpec: args.targetingSpec,
      answers: call.response.answers,
      hasPosts: false,
      hasRichProfile: hasRichLinkedInProfile(profileData),
    });
    const hasCompleteReplayAnswers = hasCompleteJevReplayAnswers({
      questions,
      answers: call.response.answers,
    });
    const replay = hasCompleteReplayAnswers
      ? replayJevQualification({
          targetingSpec: args.targetingSpec,
          candidates,
          answers: call.response.answers,
          now,
          threshold: QUALIFICATION_THRESHOLD,
        })
      : undefined;
    const resolvedModel = call.response.model || getJevModel();

    await ctx.runMutation(
      internal.jevPrefilterStore.recordJevPrefilterShadowEventInternal,
      {
        workspaceId: args.workspace._id,
        userId: args.workspace.userId,
        prospectId: args.prospect._id,
        decision: signals.decision,
        reasons: signals.reasonCodes,
        botProbability: signals.botProbability,
        ...(replay
          ? {
              shadowReplayScore: replay.breakdown.total,
              shadowReplayQualified: replay.qualified,
            }
          : {}),
        model: resolvedModel,
        costUsd: call.response.usage.cost,
        latencyMs: call.latencyMs,
        storedQualificationStatus:
          args.prospect.qualificationStatus ?? undefined,
      }
    );

    console.info(
      `[JevPrefilter] stage=full_profile mode=${mode} prospect=${args.prospect._id} decision=${signals.decision} replayScore=${replay ? replay.breakdown.total : "incomplete"} reasons=${signals.reasonCodes.join(",") || "none"} cost=$${call.response.usage.cost.toFixed(4)} latency=${call.latencyMs}ms`
    );

    if (
      mode !== "enforce" ||
      args.prospect.origin === "setup_preview" ||
      signals.decision !== "would_kill" ||
      signals.reasonCodes.length === 0
    ) {
      return { killed: false };
    }

    const reasonsByCriterionId = new Map(
      signals.reasons.flatMap((reason) =>
        reason.criterionId ? [[reason.criterionId, reason] as const] : []
      )
    );
    const criterionResults = args.targetingSpec.criteria.map((criterion) => {
      const hit = reasonsByCriterionId.get(criterion.id);
      if (!hit) {
        return {
          criterionId: criterion.id,
          verdict: "unknown" as const,
          confidence: 0,
          rationale: "",
          sourceIds: [],
        };
      }
      return {
        criterionId: criterion.id,
        verdict:
          hit.kind === "exclusion_match"
            ? ("matched" as const)
            : ("not_matched" as const),
        confidence: hit.probability,
        rationale: `Pre-filtered on full profile before posts (${hit.kind === "exclusion_match" ? "exclusion" : "required"}:${criterion.id}@${hit.probability.toFixed(2)})`,
        sourceIds: [],
      };
    });
    const isLikelyBot = signals.reasons.some(
      (reason) => reason.kind === "likely_bot"
    );
    const hasCriterionReason = signals.reasons.some(
      (reason) =>
        reason.kind === "exclusion_match" || reason.kind === "required_miss"
    );
    const reasoning =
      isLikelyBot && !hasCriterionReason
        ? `Filtered out early because this account showed strong signs of being automated or a bot (${signals.reasonCodes.join(", ")}).`
        : `Filtered out early because this profile clearly did not meet the requirements or matched an exclusion (${signals.reasonCodes.join(", ")}).`;

    return {
      killed: true,
      result: {
        qualified: false,
        score: 0,
        scoreBreakdown: createEmptyQualificationScoreBreakdown(),
        criterionResults,
        status: "disqualified",
        matchedKeywords: [],
        evidenceCount: 0,
        qualificationSources: [],
        qualificationVerification: {
          version: 1,
          status: "failed",
          validatedAt: now,
          candidateSourceCount: candidates.length,
          supportedSourceCount: 0,
          discoveryQueries: args.discoveryQueries,
        },
        authenticity: {
          isLikelyBot,
          flags: isLikelyBot
            ? [`prefilter:bot@${signals.botProbability.toFixed(2)}`]
            : [],
        },
        reasoning,
        qualifiedAt: now,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      "[JevPrefilter] Full-profile pre-filter evaluation failed:",
      message
    );
    return { killed: false };
  }
}
