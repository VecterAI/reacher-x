"use node";

// Core qualification logic - single source of truth
// Used by: workflows/qualification.ts, agents/tools/qualifyProspect.ts

import { z } from "zod";
import {
  extractJsonPayload,
  getRoutingTelemetry,
  robustGenerateObject,
  StructuredGenerationError,
  type ModelRouting,
  type StructuredGenerationTelemetry,
} from "./ai";
import { runWithWorkspaceMemoryCompliance } from "./workspaceMemoryCompliance";
import { createStableHash } from "./memoryHelpers";
import { logger } from "../../shared/lib/logger";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";
import type { WorkspaceUseCaseKey } from "../../shared/lib/workspaceUseCases";
import { QUALIFICATION_THRESHOLD as SHARED_QUALIFICATION_THRESHOLD } from "../../shared/lib/qualificationConstants";
import {
  getWorkflowEvidencePostLikeCount,
  getWorkflowEvidencePostRepostCount,
} from "./workflowSafeProspect";
import {
  buildQualificationVerification,
  buildVerifiedQualificationSources,
  prepareQualificationCandidates,
  passesQualificationGate,
  hasVerifiedGoalConflict,
  compactQualificationSourcesForWorkflow,
  type QualificationSource,
  type QualificationExternalArticle,
  type QualificationVerification,
} from "./qualificationEvidenceCore";
import { buildQualificationPrompt } from "../agents/prompts";
import {
  calculateTargetingQualificationScore,
  createEmptyQualificationScoreBreakdown,
  reconcileQualificationCriterionResults,
  type QualificationCriterionResult,
  type QualificationScoreBreakdown,
} from "./qualificationScoringCore";
import { formatQualificationModelFailure } from "./qualificationFailureCore";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";

export const QUALIFICATION_THRESHOLD = SHARED_QUALIFICATION_THRESHOLD;
export const MAX_EVIDENCE_POSTS = 20;
export const MAX_KEYWORDS_TO_SEARCH = 10;
// Bound the small structured verdict instead of inheriting a provider's
// maximum completion reservation (65,536 tokens on the Sol route).
export const MAX_QUALIFICATION_OUTPUT_TOKENS = 16_384;

const qualificationLogger = logger.withScope("QualificationCore");

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export const llmQualificationSchema = z.object({
  goalAssessment: z.object({
    objective: z
      .string()
      .max(500)
      .describe(
        "The user's actual reason for contacting these people, taken from their description."
      ),
    rationale: z
      .string()
      .max(1000)
      .describe(
        "Consider explicit counterevidence anywhere in the complete source, including stylized Unicode and non-English text. Do not confuse missing preferences with refusal of the user's objective."
      ),
    verdict: z.enum(["compatible", "unknown", "contradicted"]),
    candidateId: z
      .string()
      .max(120)
      .describe(
        "Exact candidate ID containing a direct contradiction of the user's objective, otherwise empty."
      ),
    conflictingQuote: z
      .string()
      .max(1000)
      .describe(
        "Exact verbatim quote that contradicts the user's objective, otherwise empty. Preserve original Unicode."
      ),
  }),
  criterionResults: z
    .array(
      z.object({
        criterionId: z.string().max(48),
        verdict: z.enum(["matched", "partial", "not_matched", "unknown"]),
        confidence: z.number().min(0).max(1),
        rationale: z.string().max(1_000),
        candidateIds: z.array(z.string().max(120)).max(MAX_EVIDENCE_POSTS + 1),
      })
    )
    .max(12),
  reasoning: z
    .string()
    .max(600)
    .describe(
      "A concise user-facing match explanation in 1-3 sentences: describe the actual relevant work or activity and why it is useful for this workspace, with any material uncertainty. No internal rubric IDs, chain of thought, scores, or generic biography. Do not invent intent. Use plain text; any source URL must come verbatim from supplied evidence."
    ),
  isLikelyBot: z.boolean(),
  botFlags: z.array(z.string().max(240)).max(20),
  evidenceDecisions: z
    .array(
      z.object({
        candidateId: z.string().max(120),
        supportsQualification: z.boolean(),
        supportingQuote: z.string().max(1_000),
      })
    )
    .max(MAX_EVIDENCE_POSTS + 1),
});

export interface AuthenticityResult {
  isLikelyBot: boolean;
  flags: string[];
  accountAge?: number;
  followersCount?: number;
  followingCount?: number;
  engagementRate?: number;
}

export interface QualificationResult {
  qualified: boolean;
  score: number;
  scoreBreakdown: QualificationScoreBreakdown;
  criterionResults: QualificationCriterionResult[];
  status: "qualified" | "disqualified";
  /** Discovery queries attached only to sources that became verified proof. */
  matchedKeywords: string[];
  evidenceCount: number;
  qualificationSources: QualificationSource[];
  qualificationVerification: QualificationVerification;
  authenticity: AuthenticityResult;
  reasoning: string;
  /** Concise display explanation, without diagnostic gate IDs. */
  matchReasoning?: string;
  qualifiedAt?: number;
}

export class QualificationEvaluationError extends Error {
  readonly code = "qualification_model_evaluation_failed";
  readonly stage = "model_evaluation" as const;
  readonly provider: string;
  readonly model: string;
  readonly attemptCount: number;
  readonly originalMessage: string;

  constructor(args: {
    message: string;
    provider: string;
    model: string;
    attemptCount: number;
  }) {
    super(
      formatQualificationModelFailure({
        provider: args.provider,
        model: args.model,
        attemptCount: args.attemptCount,
        message: args.message,
      })
    );
    this.name = "QualificationEvaluationError";
    this.originalMessage = args.message;
    this.provider = args.provider;
    this.model = args.model;
    this.attemptCount = args.attemptCount;
  }
}

function formatUtcDate(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function buildEvidenceRecencySummary(args: {
  createdDates: Array<string | undefined>;
  now: number;
}): string {
  const recencyDays = args.createdDates
    .map((createdAt) => {
      if (!createdAt) return null;
      const timestamp = Date.parse(createdAt);
      if (!Number.isFinite(timestamp)) return null;
      return Math.max(0, Math.floor((args.now - timestamp) / MS_PER_DAY));
    })
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);

  if (recencyDays.length === 0) {
    return "No valid candidate-source dates available.";
  }

  return [
    `Most recent candidate source: ${recencyDays[0]} day(s) ago`,
    `Oldest candidate source: ${recencyDays[recencyDays.length - 1]} day(s) ago`,
    `Candidate sources with valid dates: ${recencyDays.length}`,
  ].join("\n");
}

function getVerifiedDiscoveryQueries(sources: QualificationSource[]): string[] {
  return [
    ...new Set(
      sources.flatMap((source) =>
        source.discoveryQueries.map((query) => query.trim())
      )
    ),
  ].filter(Boolean);
}

function getNewestEvidenceAgeDays(args: {
  sources: QualificationSource[];
  now: number;
}): number | undefined {
  const ages = args.sources.flatMap((source) => {
    if (!source.publishedAt) return [];
    const timestamp = Date.parse(source.publishedAt);
    if (!Number.isFinite(timestamp)) return [];
    return [Math.max(0, Math.floor((args.now - timestamp) / MS_PER_DAY))];
  });
  return ages.length > 0 ? Math.min(...ages) : undefined;
}

function buildAuthenticityResult(args: {
  profileData: Record<string, unknown>;
  profileEvidence?: { url: string; authorId: string; text: string };
  isLikelyBot: boolean;
  flags: string[];
  now: number;
}): AuthenticityResult {
  const result: AuthenticityResult = {
    isLikelyBot: args.isLikelyBot,
    flags: args.flags,
  };

  if (typeof args.profileData.followers_count === "number") {
    result.followersCount = args.profileData.followers_count;
  }
  if (typeof args.profileData.friends_count === "number") {
    result.followingCount = args.profileData.friends_count;
  }
  if (typeof args.profileData.created_at === "string") {
    const createdAt = Date.parse(args.profileData.created_at);
    if (Number.isFinite(createdAt)) {
      result.accountAge = Math.floor((args.now - createdAt) / MS_PER_DAY);
    }
  }

  return result;
}

export interface QualificationCoreParams {
  platform: "twitter" | "linkedin";
  evidencePosts: Array<Record<string, unknown>>;
  externalArticles?: QualificationExternalArticle[];
  discoveryQueries: string[];
  totalKeywords: number;
  profileData: Record<string, unknown>;
  profileEvidence?: { url: string; authorId: string; text: string };
  targetingSpec: WorkspaceTargetingSpec;
  icpDescription?: string;
  syntheticTargetingExamples?: string;
  icpPainPoints?: string[];
  useCaseKey?: WorkspaceUseCaseKey;
  relevantMemories?: string[];
  workspaceMemoryPolicy?: string;
  complianceInstructions?: string[];
  similarQualifiedCases?: string[];
  similarDisqualifiedCases?: string[];
  routing?: ModelRouting;
  /** Per-attempt usage telemetry so billed model work stays visible. */
  telemetry?: StructuredGenerationTelemetry;
  /** Evaluation time. Defaults to now; the benchmark replay passes the frozen capture time. */
  now?: number;
}

export type LlmQualificationObject = z.infer<typeof llmQualificationSchema>;

export function getQualificationJsonSchema(): string {
  return JSON.stringify(z.toJSONSchema(llmQualificationSchema), null, 2);
}

/**
 * Parses and validates raw JSON text returned by an offline batch qualification
 * call using the exact schema as synchronous qualification.
 */
export function parseQualificationModelOutput(
  rawText: string
): LlmQualificationObject {
  const parsed: unknown = JSON.parse(extractJsonPayload(rawText));
  return llmQualificationSchema.parse(parsed);
}

/**
 * Builds the exact prompt inputs used by `qualifyProspectCore` so offline batch
 * replay calls send identical instructions, schema, and evidence.
 */
export function buildQualificationPromptInputs(
  params: QualificationCoreParams
):
  | {
      emptyResult: QualificationResult;
    }
  | {
      candidates: ReturnType<typeof prepareQualificationCandidates>;
      system: string;
      stableContext: string;
      prompt: string;
      promptWithPolicy: string;
      jsonSchema: string;
      now: number;
    } {
  const {
    platform,
    evidencePosts,
    externalArticles,
    profileEvidence,
    discoveryQueries,
    profileData,
    targetingSpec,
    icpDescription,
    syntheticTargetingExamples,
    icpPainPoints,
    useCaseKey,
    relevantMemories,
    workspaceMemoryPolicy,
    similarQualifiedCases,
    similarDisqualifiedCases,
    now = getCurrentUTCTimestamp(),
  } = params;
  const candidates = prepareQualificationCandidates({
    platform,
    evidencePosts: evidencePosts.slice(0, MAX_EVIDENCE_POSTS),
    profileData,
    discoveryQueries,
    externalArticles,
  });

  if (
    profileEvidence &&
    platform === "linkedin" &&
    profileEvidence.text.trim()
  ) {
    // Node 20 workers can briefly remain active during the Node 22 rollout.
    const url = URL.canParse(profileEvidence.url)
      ? new URL(profileEvidence.url)
      : null;
    if (
      url &&
      url.protocol === "https:" &&
      url.hostname === "www.linkedin.com" &&
      url.pathname.startsWith("/in/") &&
      profileData.urn === profileEvidence.authorId
    ) {
      candidates.push({
        candidateId: `profile:linkedin:${profileEvidence.authorId}`,
        sourceId: `profile:${profileEvidence.authorId}`,
        sourceUrl: profileEvidence.url,
        authorId: profileEvidence.authorId,
        text: profileEvidence.text,
        platform,
        evidenceKind: "profile",
        contentType: "profile",
        discoveryQueries,
        sourcePost: profileData,
      });
    }
  }

  if (candidates.length === 0) {
    return {
      emptyResult: {
        qualified: false,
        score: 0,
        scoreBreakdown: createEmptyQualificationScoreBreakdown(),
        criterionResults: reconcileQualificationCriterionResults({
          spec: targetingSpec,
          results: [],
        }),
        status: "disqualified",
        matchedKeywords: [],
        evidenceCount: 0,
        qualificationSources: [],
        qualificationVerification: buildQualificationVerification({
          status: "validated",
          candidates,
          sources: [],
          discoveryQueries,
          validatedAt: now,
        }),
        authenticity: { isLikelyBot: false, flags: [] },
        reasoning:
          "No persisted, prospect-authored source with text, a stable ID, and a URL was available.",
      },
    };
  }

  const sourcesContext = candidates
    .map((candidate) => {
      const likes = getWorkflowEvidencePostLikeCount(candidate.sourcePost);
      const reposts = getWorkflowEvidencePostRepostCount(candidate.sourcePost);
      return [
        `Candidate ID: ${candidate.candidateId}`,
        `Source post ID: ${candidate.sourceId}`,
        `Source type: ${candidate.contentType}`,
        `Source URL: ${candidate.sourceUrl}`,
        `Evidence kind: ${candidate.evidenceKind}`,
        candidate.evidenceUrl
          ? `Linked article URL: ${candidate.evidenceUrl}`
          : null,
        `Published: ${candidate.publishedAt ?? "unknown"}`,
        `Engagement: ${likes} likes/reactions, ${reposts} reposts`,
        `Persisted text: ${JSON.stringify(candidate.text)}`,
      ]
        .filter((line): line is string => typeof line === "string")
        .join("\n");
    })
    .join("\n\n");

  const stableContext = [
    `## ICP (Ideal Customer Profile)\n${icpDescription || "No description provided - use general B2B prospect criteria"}`,
    syntheticTargetingExamples?.trim() || null,
    `## Authoritative Workspace Targeting Specification\n\`\`\`json\n${JSON.stringify(targetingSpec, null, 2)}\n\`\`\``,
    `## Target Pain Points\n${(icpPainPoints || []).join(", ") || "None specified"}`,
    `## Current Date Context\nToday (UTC): ${formatUtcDate(now)}`,
    `For every candidate source, return one evidenceDecisions entry using its exact Candidate ID.
Set supportsQualification=true only when that source's own persisted text supports ICP fit.
When true, supportingQuote must be an exact verbatim substring of Persisted text.
When false, supportingQuote must be an empty string.

Profile candidates describe responsibilities, not dated activity. They may support evidence=profile/either criteria, never activity-only criteria. Do not infer recency, intent, or responsibilities from a generic job title alone. For substantive role, skill, or workflow criteria on a profile without posts, treat a bare headline or job title with no concrete work history, projects, portfolios, or certifications as partial or low-confidence; reserve high-confidence matched verdicts for concrete experience details.

First complete goalAssessment: separate factual audience matches from usefulness for the user's intended contact. Explicit refusal of the offered service can contradict that goal even if the author matches every audience attribute. Evaluate the whole text, including stylized Unicode and non-English text. Record the exact conflicting quote and candidate ID. Missing proof that someone wants the service is merely unknown, NOT a contradiction. Missing preferred geography or format is NOT a goal contradiction. Do not invent universal exclusions for professions, employers, or satisfied product users.

Return exactly one criterionResults entry for every targeting criterion ID.
- matched means the available profile or prospect-authored evidence directly satisfies the criterion.
- partial means there is genuine but incomplete support.
- For a required role, authority, affiliation, or relationship, evidence of participation alone is partial unless it establishes the specific requested relationship. First-person company language is evidence of involvement, not by itself proof of an unmentioned title or final decision authority. A preferred relationship can remain partial and still be useful. Apply this distinction consistently without assuming a title from an announcement.
- not_matched means the available evidence directly contradicts or fails the criterion.
- unknown means the available data cannot determine it.
- For an exclusion criterion, matched means the prospect exhibits the excluded trait and must be rejected. not_matched means the prospect does not exhibit that trait. Never mark an exclusion matched merely because the prospect correctly passes the exclusion.
- candidateIds must contain only exact Candidate IDs above that support the criterion. Profile-only criteria may have an empty candidateIds array.
- Evaluate semantic meaning, not exact keyword presence or exact job-title spelling. A person creating instructional videos can fit an educator/course-creator audience without calling themselves an educator. A relevant responsibility can establish practical use when evidence=either; do not require a literal tool name, complaint, or buying announcement unless the user asks for it. A generic profession by itself is not proof of a specific activity.
- Distinguish the actual workflow from adjacent media or tools. For example, filming, AI-generated video, animation, or visual-effects production alone does not establish a need to record a software screen. Look for demonstrations, walkthroughs, instructional work, or a concrete communication responsibility; do not invent those activities from software use alone. A tutorial about an online workflow can establish this use without the literal words "screen recording".
- For a profile or either language criterion (such as speaking a given language, never an activity-only criterion like posting in that language), an explicit entry in profile languages, a matching profileLanguage / LinkedIn profile language (for example, "Russian (ru)"), or prospect-authored profile text, posts, or localized field labels written in that language (for example, language names written in Russian such as "Английский") directly satisfies the criterion (matched), unless the criterion requires a specific proficiency level that is not shown or the evidence contradicts it. Do not treat omitting that language from a languages list as counterevidence when profileLanguage or text in that language already matches, since people often list only foreign languages on their profile.
- Interpret every criterion from the workspace specification and original description. Do not apply a fixed use-case rubric or keyword list.
- When a criterion requires a relationship or behavior, require evidence of that specific relationship or behavior; a generic entity mention alone is not proof.
- Read the ENTIRE source before deciding. Resolve negation, hypothetical/future plans, quoted third parties, and explicit counterevidence in any language. A request to join a future talent pool is not an active opening; a question addressed to product users is not the author's own usage. Explain conflicting evidence rather than selecting a convenient fragment.
- Judge whether the author has the relationship requested by this workspace, not merely whether the topic occurs. An intermediary discussing someone else's need is not automatically the company-side decision-maker, but intermediaries are valid when the user's goal includes them.
- supportsQualification must reflect usefulness for the stated goal, not just a topic match. An explicit refusal of the very service the user wants to offer is counterevidence of that fit. This is contextual, never a universal ban on any profession or account type.
- Prior lessons and generated ICPs are context, not authority to invent mandatory criteria. Keep criterion verdicts factual and identical for the same evidence even when the criterion changes from preferred to required; importance changes scoring, not facts.
- Do not convert preferences into requirements and do not ignore explicit exclusions.`,
  ]
    .filter((section): section is string => Boolean(section))
    .join("\n\n");

  const prompt = `## Discovery Queries (routing metadata only; never proof)
${discoveryQueries.join(", ") || "None"}

## Prospect Profile Data
\`\`\`json
${JSON.stringify(profileData, null, 2)}
\`\`\`

## Persisted Prospect-Authored Candidate Sources
${sourcesContext}

## Candidate Evidence Recency
${buildEvidenceRecencySummary({
  createdDates: candidates.map((candidate) => candidate.publishedAt),
  now,
})}

## Prior Reusable Lessons
${relevantMemories?.join("\n") || "None"}

## Similar Qualified Cases
${similarQualifiedCases?.join("\n") || "None"}

## Similar Disqualified Cases
${similarDisqualifiedCases?.join("\n") || "None"}

Evaluate this prospect against the ICP.`;

  const promptWithPolicy = workspaceMemoryPolicy?.trim()
    ? `${workspaceMemoryPolicy.trim()}\n\n${prompt}`
    : prompt;

  return {
    candidates,
    system: buildQualificationPrompt(useCaseKey),
    stableContext,
    prompt,
    promptWithPolicy,
    jsonSchema: getQualificationJsonSchema(),
    now,
  };
}

/**
 * Reconciles model criterion verdicts and evidence quotes into a final
 * qualification result using the exact deterministic scoring rules as sync.
 */
export function finalizeQualificationFromModelObject(args: {
  params: Pick<
    QualificationCoreParams,
    "targetingSpec" | "profileData" | "discoveryQueries"
  >;
  candidates: ReturnType<typeof prepareQualificationCandidates>;
  object: LlmQualificationObject;
  now: number;
}): QualificationResult {
  const { targetingSpec, profileData, discoveryQueries } = args.params;
  const { candidates, object, now } = args;
  const qualificationSources = buildVerifiedQualificationSources({
    candidates,
    decisions: object.evidenceDecisions,
    verifiedAt: now,
  });
  const verifiedSourceIds = new Set(
    qualificationSources.map((source) => source.sourceId)
  );
  const candidateSourceIdById = new Map(
    candidates.map((candidate) => [candidate.candidateId, candidate.sourceId])
  );
  const criterionResults = reconcileQualificationCriterionResults({
    spec: targetingSpec,
    results: object.criterionResults.map((result) => {
      const criterion = targetingSpec.criteria.find(
        (c) => c.id === result.criterionId
      );
      const verifiedIds = Array.from(
        new Set(
          result.candidateIds
            .filter(
              (candidateId) =>
                criterion?.evidence !== "activity" ||
                candidates.find((c) => c.candidateId === candidateId)
                  ?.evidenceKind !== "profile"
            )
            .map((candidateId) => candidateSourceIdById.get(candidateId))
            .filter(
              (sourceId): sourceId is string =>
                sourceId !== undefined && verifiedSourceIds.has(sourceId)
            )
        )
      );
      if (
        criterion &&
        criterion.kind !== "exclusion" &&
        (result.verdict === "matched" || result.verdict === "partial") &&
        result.candidateIds.length > 0 &&
        verifiedIds.length === 0
      ) {
        return {
          criterionId: result.criterionId,
          verdict: "unknown" as const,
          confidence: 0,
          rationale: `${result.rationale} Cited evidence failed verification.`,
          sourceIds: [],
        };
      }
      return {
        criterionId: result.criterionId,
        verdict: result.verdict,
        confidence: result.confidence,
        rationale: result.rationale,
        sourceIds: verifiedIds,
      };
    }),
  });
  const targetingScore = calculateTargetingQualificationScore({
    spec: targetingSpec,
    results: criterionResults,
    supportedSourceCount: qualificationSources.length,
    newestEvidenceAgeDays: getNewestEvidenceAgeDays({
      sources: qualificationSources,
      now,
    }),
    isLikelyBot: object.isLikelyBot,
    threshold: QUALIFICATION_THRESHOLD,
  });
  const scoreBreakdown = targetingScore.breakdown;
  const goalConflict = hasVerifiedGoalConflict(
    candidates,
    object.goalAssessment
  );
  const finalQualified = passesQualificationGate({
    modelQualified: targetingScore.qualified && !goalConflict,
    isLikelyBot: object.isLikelyBot,
    score: scoreBreakdown.total,
    threshold: QUALIFICATION_THRESHOLD,
    verifiedSourceCount: qualificationSources.length,
  });

  return {
    qualified: finalQualified,
    score: scoreBreakdown.total,
    scoreBreakdown,
    criterionResults,
    status: finalQualified ? "qualified" : "disqualified",
    matchedKeywords: getVerifiedDiscoveryQueries(qualificationSources),
    evidenceCount: qualificationSources.length,
    qualificationSources:
      compactQualificationSourcesForWorkflow(qualificationSources),
    qualificationVerification: buildQualificationVerification({
      status: "validated",
      candidates,
      sources: qualificationSources,
      discoveryQueries,
      validatedAt: now,
    }),
    authenticity: buildAuthenticityResult({
      profileData,
      isLikelyBot: object.isLikelyBot,
      flags: object.botFlags,
      now,
    }),
    matchReasoning: object.reasoning,
    reasoning: goalConflict
      ? `${object.reasoning} Evidence contradicts the user's contact goal: ${object.goalAssessment.rationale} Quote: ${object.goalAssessment.conflictingQuote}`
      : targetingScore.hardFailureCriterionIds.length > 0
        ? `${object.reasoning} Hard qualification gates not satisfied: ${targetingScore.hardFailureCriterionIds.join(", ")}.`
        : object.reasoning,
    qualifiedAt: finalQualified ? now : undefined,
  };
}

export async function qualifyProspectCore(
  params: QualificationCoreParams
): Promise<QualificationResult> {
  const {
    targetingSpec,
    complianceInstructions,
    routing = "onboarding",
    telemetry,
  } = params;
  const prepared = buildQualificationPromptInputs(params);
  if ("emptyResult" in prepared) {
    return prepared.emptyResult;
  }
  const { candidates, system, stableContext, promptWithPolicy, now } = prepared;
  const cacheSessionId = `qualify:${telemetry?.workspaceId ? String(telemetry.workspaceId) : "replay"}:${createStableHash(stableContext).slice(0, 16)}`;

  try {
    const generateQualificationCandidate = async (repairInstruction?: string) =>
      await robustGenerateObject({
        operation: "qualifyProspect",
        schema: llmQualificationSchema,
        system,
        stableContext,
        prompt: repairInstruction
          ? `${promptWithPolicy}\n\nThe previous candidate violated workspace policy. Regenerate the complete object with this repair: ${repairInstruction}`
          : promptWithPolicy,
        promptCache: {
          enabled: true,
          sessionId: cacheSessionId,
        },
        routing,
        maxOutputTokens: MAX_QUALIFICATION_OUTPUT_TOKENS,
        // The onboarding route uses the established JSON + schema validation
        // path: its configured endpoints do not accept native structured output.
        nativeStructuredOutput: routing !== "onboarding",
        telemetry,
      });
    const generation = await runWithWorkspaceMemoryCompliance<
      Awaited<ReturnType<typeof generateQualificationCandidate>>
    >({
      instructions: complianceInstructions ?? [],
      taskContext: `${stableContext}\n\n${promptWithPolicy}`,
      maxAttempts: 2,
      serialize: (result) => JSON.stringify(result.object),
      generate: generateQualificationCandidate,
    });
    const { object } = generation.value;
    const finalized = finalizeQualificationFromModelObject({
      params,
      candidates,
      object,
      now,
    });

    // A first-pass source-reference mistake must not hide a potential essential
    // activity match from verification. This is only a routing signal: the strong
    // evaluation must still independently produce valid evidence and pass gates.
    const claimsRequiredActivityMatch = targetingSpec.criteria.some(
      (criterion) =>
        criterion.kind === "required" &&
        criterion.category !== "profile_fit" &&
        criterion.evidence !== "profile" &&
        object.criterionResults.some(
          (result) =>
            result.criterionId === criterion.id &&
            (result.verdict === "matched" || result.verdict === "partial")
        )
    );
    // Review evidence-backed candidates, including first-pass false negatives.
    // Use the same full evidence and rubric without anchoring on the first verdict.
    // Preview qualification already uses this route, so it needs no extra pass.
    if (
      routing !== "onboarding" &&
      (finalized.qualificationSources.length > 0 ||
        (candidates.length > 0 && claimsRequiredActivityMatch))
    ) {
      return await qualifyProspectCore({ ...params, routing: "onboarding" });
    }

    return finalized;
  } catch (error) {
    // Preserve the verifier's actual model/provider and retry classification.
    if (error instanceof QualificationEvaluationError) throw error;
    // Rebuild route-specific request options instead of forwarding native
    // structured-output parameters to an endpoint that cannot accept them.
    // The strong route never falls back to the first-pass model.
    if (routing !== "onboarding") {
      return await qualifyProspectCore({ ...params, routing: "onboarding" });
    }
    const structuredFailure =
      error instanceof StructuredGenerationError ? error : undefined;
    const routingTelemetry = getRoutingTelemetry(routing);
    const attemptedProviders = structuredFailure?.attempts.map(
      (attempt) => attempt.providerSelected ?? attempt.configuredProvider
    );
    const attemptedModels = structuredFailure?.attempts.map(
      (attempt) => attempt.modelSelected ?? attempt.model
    );
    const provider = attemptedProviders?.length
      ? [...new Set(attemptedProviders)].join(" -> ")
      : routingTelemetry.providerLabel;
    const model = attemptedModels?.length
      ? [...new Set(attemptedModels)].join(" -> ")
      : routingTelemetry.model;
    const attemptCount = structuredFailure?.attempts.length ?? 2;
    const errorMessage =
      error instanceof Error ? error.message : "Unknown model evaluation error";
    qualificationLogger.error("LLM qualification failed", {
      error: errorMessage,
      model,
      provider,
      attemptCount,
      attempts: structuredFailure?.attempts,
    });
    throw new QualificationEvaluationError({
      message: errorMessage,
      model,
      provider,
      attemptCount,
    });
  }
}
