// convex/schema.ts
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  agentComponentThreadStatusValidator,
  icpValidator,
  discoveryStageValidator,
  planTierValidator,
  complimentaryPlanGrantValidator,
  pendingComplimentaryPlanGrantValidator,
  prospectExportFiltersValidator,
  prospectExportStatusValidator,
  prospectListSortValidator,
  prospectPlatformValidator,
  qualificationSourceValidator,
  qualificationVerificationValidator,
  qualificationAuditRunStatusValidator,
  qualificationAuditOutcomeValidator,
  qualificationAuditEvidenceOriginValidator,
  qualificationAuditApplicationStatusValidator,
  qualificationAuditItemApplicationOutcomeValidator,
  qualificationAuthenticityValidator,
  qualificationScoreBreakdownValidator,
  qualificationFailureValidator,
  qualificationCriterionResultValidator,
  prospectStatusValidator,
  jevPrefilterDecisionValidator,
  outreachPlanStatusValidator,
  outreachInteractionChannelValidator,
  outreachInteractionEventStatusValidator,
  adaptiveOutreachOutcomeValidator,
  outreachPlanRevisionTaskSnapshotValidator,
  outreachPlanRevisionTriggerValidator,
  outreachProgressSummaryValidator,
  outreachTaskTypeValidator,
  outreachReactionTypeValidator,
  outreachTaskStatusValidator,
  outreachRecoveryKindValidator,
  outreachRecoveryStageValidator,
  outreachRecoveryStatusValidator,
  prospectActivityTypeValidator,
  outreachNotificationTypeValidator as notificationTypeValidator,
  outreachNotificationStatusValidator as notificationStatusValidator,
  outreachStrategyValidator,
  outreachTaskTimingValidator,
  outreachTaskApprovalContextValidator,
  prospectActivityMetadataValidator,
  descriptionSourceValidator,
  keywordTypeValidator,
  keywordStatusValidator,
  qualificationStatusValidator,
  prospectTypeValidator,
  enrichmentStatusValidator,
  prospectingBootstrapCompletionReasonValidator,
  prospectingWorkflowPauseReasonValidator,
  workspaceWorkflowStatusValidator,
  workspaceAgentAutonomyModeValidator,
  workspacePlanStartSourceValidator,
  workspacePlanStartStatusValidator,
  workspaceOnboardingIssueSourceValidator,
  workspaceOnboardingIssueStatusCodeValidator,
  workspaceProfileChangeStatusValidator,
  monitorStatusValidator,
  monitorHealthStatusValidator,
  pipelineStageValidator,
  prospectStageTimestampsValidator,
  planGenerationStatusValidator,
  autoPlanRunStatusValidator,
  autoPlanFailureCodeValidator,
  planBatchOperationValidator,
  planBatchItemOperationValidator,
  planBatchScopeKindValidator,
  planBatchRunStatusValidator,
  planBatchItemStatusValidator,
  planBatchDirectWorkPoolValidator,
  planBatchAttachmentValidator,
  providerNameValidator,
  providerCircuitStatusValidator,
  providerCircuitReasonValidator,
  providerRequestOutcomeValidator,
  outreachPlanArchiveHoldValidator,
  hourlyAnalyticsCountsValidator,
  readModelRolloutScopeValidator,
  readModelRolloutStatusValidator,
  fitScoreAggregateRolloutStatusValidator,
  aggregateRolloutStatusValidator,
  workspaceReportingMigrationStageValidator,
  memorySourceTypeValidator,
  memoryEvaluatorRunStatusValidator,
  memorySuggestionStatusValidator,
  memoryWorkflowEventStatusValidator,
  memoryWorkflowEventTypeValidator,
  workspaceUseCaseKeyValidator,
  workspaceTargetingSpecValidator,
  entitlementSlotValidator,
  refineRollbackSnapshotValidator,
  queryCandidateDuplicateReasonValidator,
  queryCandidateStatusValidator,
  queryCandidateTypeValidator,
  setupInputModeValidator,
  setupGenerationExecutionValidator,
  setupSessionModeValidator,
  setupSessionStatusValidator,
  setupSessionPreferenceValidator,
  setupPreviewReviewModeValidator,
  setupProspectOriginValidator,
  workspaceMemoryCategoryValidator,
  workspaceMemoryAuthorityValidator,
  workspaceMemoryIndexStatusValidator,
  workspaceMemoryProvenanceKindValidator,
  workspaceMemorySourceValidator,
  workspaceMemoryStatusValidator,
  twitterActionRiskLevelValidator,
  twitterActionProviderValidator,
  twitterActionApprovalModeValidator,
  twitterActionEntityTypeValidator,
  twitterMediaKindValidator,
  twitterActionUiArtifactTypeValidator,
  twitterActionRequestStatusValidator,
  twitterActionArgumentsSnapshotValidator,
  twitterActionErrorSummaryValidator,
  twitterActionResultSummaryValidator,
  twitterPostRefValidator,
  twitterPostSummaryValidator,
  twitterInteractionDirectionValidator,
  twitterInteractionDiscoverySourceValidator,
  twitterInteractionOriginValidator,
  twitterInteractionStatusValidator,
  twitterConversationParticipantValidator,
  prospectContactSourceValidator,
  platformConversationAttachmentValidator,
  platformConversationEventMetadataValidator,
  platformConversationDirectionValidator,
  platformConversationEventTypeValidator,
  platformConversationMessageTypeValidator,
  platformConversationPlatformValidator,
  outboundMessageStatusValidator,
  outboundMessageMediaMetadataValidator,
  platformConversationMediaPurposeValidator,
  platformConversationQuotedMessageValidator,
  platformConversationReactionValidator,
  platformConversationSharedPostValidator,
  platformConversationSeenByValidator,
  linkedinSearchSurfaceValidator,
  linkedinAccountStatusValidator,
  unipileAccountSourceStatusValidator,
  unipileWebhookEventValidator,
  unipileWebhookSourceValidator,
  xAccountStatusValidator,
  xActivityAuthModeValidator,
  xActivityEventTypeValidator,
  xActivitySubscriptionStatusValidator,
  xDmEligibilityReasonCodeValidator,
  xDmPanelWarningCodeValidator,
  xChatSendOperationStatusValidator,
  conversationHistoryBoundaryValidator,
  xSubscriptionTypeValidator,
  socialQueryMonitorPurposeValidator,
  styleBackfillStatusValidator,
  styleContentTypeValidator,
  styleProfileStatusValidator,
  prospectDiscoveryContextValidator,
  prospectDiscoverySourceValidator,
  discoveryEdgeContextValidator,
  discoveryEdgeTypeValidator,
  discoveryGraphNodeValidator,
  twitterConversationSeedScoreBreakdownValidator,
  twitterConversationSeedStatusValidator,
  twitterUrlEntityValidator,
  twitterReplyDiscoveryCandidateStatusValidator,
  twitterReplyDiscoveryScoreBreakdownValidator,
  socialQueryStyleValidator,
  twitterProspectingSearchModeValidator,
  agentUsageSnapshotValidator,
  agentMessageAttachmentReferenceValidator,
  agentMessagePromptTextSourceValidator,
  agentMessageTaggedEntityValidator,
  agentThreadTargetSelectionTargetValidator,
  tenantJobClassValidator,
  tenantJobEnqueueFailureStatusValidator,
  tenantJobKindValidator,
  tenantJobLaneStateValidator,
  tenantJobPayloadValidator,
  tenantJobStatusValidator,
  tenantSchedulerModeValidator,
  tenantSchedulerSlotStatusValidator,
  aiBatchWorkloadKindValidator,
  aiBatchItemStatusValidator,
  aiBatchJobStatusValidator,
  aiBatchIngestionStatusValidator,
} from "./validators";

// ============================================================================
// Schema
// ============================================================================

export default defineSchema({
  // ============================================================================
  // Core User Tables
  // ============================================================================

  users: defineTable({
    workosUserId: v.string(),
    email: v.string(),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    profileImageUrl: v.optional(v.string()),
    onboardingCompletedAt: v.optional(v.number()),
    // Cross-device tour persistence (UI state, shape varies by tour version)
    tourState: v.optional(v.any()),
  })
    .index("by_workos_user_id", ["workosUserId"])
    .index("by_email", ["email"]),

  xAccounts: defineTable({
    userId: v.id("users"),
    xUserId: v.string(),
    styleSourceKey: v.optional(v.string()),
    styleSourceVersion: v.optional(v.number()),
    styleSourceSwitchedAt: v.optional(v.number()),
    username: v.string(),
    displayName: v.optional(v.string()),
    profileImageUrl: v.optional(v.string()),
    accessToken: v.string(),
    refreshToken: v.optional(v.string()),
    expiresAt: v.number(),
    grantedScopes: v.array(v.string()),
    tokenType: v.string(),
    status: xAccountStatusValidator,
    lastVerifiedAt: v.optional(v.number()),
    lastRefreshAttemptAt: v.optional(v.number()),
    lastRefreshError: v.optional(v.string()),
    updatedAt: v.number(),
    /** From GET /2/users/me `subscription_type` (cached on connect/refresh). */
    xSubscriptionType: v.optional(xSubscriptionTypeValidator),
    xSubscriptionUpdatedAt: v.optional(v.number()),
    /** Legacy `verified` and/or `verified_type` from GET /2/users/me (blue/gov/business). */
    xVerified: v.optional(v.boolean()),
    activitySubscriptionStatus: v.optional(
      xActivitySubscriptionStatusValidator
    ),
    activitySubscriptionsEnsuredAt: v.optional(v.number()),
    activitySubscriptionsLastAttemptAt: v.optional(v.number()),
    activitySubscriptionsNextRetryAt: v.optional(v.number()),
    activitySubscriptionsLastError: v.optional(v.string()),
    activitySubscriptionsLastAuthMode: v.optional(xActivityAuthModeValidator),
    /** X Activity health is tracked per capability so post delivery cannot mask broken DMs. */
    dmActivitySubscriptionStatus: v.optional(
      xActivitySubscriptionStatusValidator
    ),
    dmActivitySubscriptionsEnsuredAt: v.optional(v.number()),
    dmActivitySubscriptionsLastAttemptAt: v.optional(v.number()),
    dmActivitySubscriptionsNextRetryAt: v.optional(v.number()),
    dmActivitySubscriptionsLastError: v.optional(v.string()),
    dmActivitySubscriptionsLastAuthMode: v.optional(xActivityAuthModeValidator),
    postActivitySubscriptionStatus: v.optional(
      xActivitySubscriptionStatusValidator
    ),
    postActivitySubscriptionsEnsuredAt: v.optional(v.number()),
    postActivitySubscriptionsLastAttemptAt: v.optional(v.number()),
    postActivitySubscriptionsNextRetryAt: v.optional(v.number()),
    postActivitySubscriptionsLastError: v.optional(v.string()),
    postActivitySubscriptionsLastAuthMode: v.optional(
      xActivityAuthModeValidator
    ),
  })
    .index("by_user", ["userId"])
    .index("by_user_status", ["userId", "status"])
    .index("by_status", ["status"])
    .index("by_x_user_id", ["xUserId"]),

  xAuthSessions: defineTable({
    userId: v.id("users"),
    state: v.string(),
    redirectUri: v.string(),
    codeVerifier: v.string(),
    expiresAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_state", ["state"])
    .index("by_user_expires_at", ["userId", "expiresAt"]),

  threadHelperAiControls: defineTable({
    userId: v.id("users"),
    threadId: v.string(),
    cancellationVersion: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread", ["threadId"])
    .index("by_user_and_thread", ["userId", "threadId"]),

  linkedinAccounts: defineTable({
    userId: v.id("users"),
    accountId: v.string(),
    styleSourceKey: v.optional(v.string()),
    styleSourceVersion: v.optional(v.number()),
    styleSourceSwitchedAt: v.optional(v.number()),
    status: linkedinAccountStatusValidator,
    publicIdentifier: v.optional(v.string()),
    username: v.optional(v.string()),
    providerId: v.optional(v.string()),
    entityUrn: v.optional(v.string()),
    objectUrn: v.optional(v.string()),
    displayName: v.optional(v.string()),
    headline: v.optional(v.string()),
    location: v.optional(v.string()),
    email: v.optional(v.string()),
    profileImageUrl: v.optional(v.string()),
    publicProfileUrl: v.optional(v.string()),
    premium: v.optional(v.boolean()),
    openProfile: v.optional(v.boolean()),
    sourceStatuses: v.optional(
      v.array(
        v.object({
          id: v.string(),
          status: unipileAccountSourceStatusValidator,
        })
      )
    ),
    organizationMailboxes: v.optional(
      v.array(
        v.object({
          id: v.optional(v.string()),
          name: v.string(),
          organizationId: v.optional(v.string()),
          mailboxId: v.optional(v.string()),
          messagingEnabled: v.optional(v.boolean()),
        })
      )
    ),
    premiumFeatures: v.optional(v.array(v.string())),
    recruiterState: v.optional(v.any()),
    salesNavigatorState: v.optional(v.any()),
    lastSyncedAt: v.optional(v.number()),
    lastSyncAttemptAt: v.optional(v.number()),
    lastSyncError: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_status", ["userId", "status"])
    .index("by_account_id", ["accountId"])
    .index("by_provider_id", ["providerId"])
    .index("by_entity_urn", ["entityUrn"])
    .index("by_public_identifier", ["publicIdentifier"]),

  unipileWebhooks: defineTable({
    source: unipileWebhookSourceValidator,
    webhookId: v.string(),
    requestUrl: v.string(),
    enabled: v.boolean(),
    events: v.array(unipileWebhookEventValidator),
    updatedAt: v.number(),
    lastValidatedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index("by_source", ["source"])
    .index("by_webhook_id", ["webhookId"])
    .index("by_request_url", ["requestUrl"]),

  // ============================================================================
  // Workspace & Business Tables
  // ============================================================================

  /**
   * User workspaces with ICP and agent-generated content.
   *
   * v4 fields:
   * - seedDescription: Original description from URL analysis or manual input
   * - improvedDescription: AI-enhanced version of the description
   * - icps: Array of Ideal Customer Profile segments with detailed structure
   */
  workspaces: defineTable({
    userId: v.id("users"),
    name: v.string(),
    description: v.string(), // Agent-generated, approved description (legacy or current)
    useCaseKey: v.optional(workspaceUseCaseKeyValidator),

    // Verbatim user-authored setup text. This is never generated or rewritten
    // by an LLM and remains available even if the editable seed changes later.
    rawUserDescription: v.optional(v.string()),

    // v4 NEW: Seed description (original from URL/manual input)
    seedDescription: v.optional(v.string()),

    // v4 NEW: AI-enhanced description
    improvedDescription: v.optional(v.string()),

    // Versioned machine-readable interpretation of the user's targeting
    // intent. Optional while existing workspaces are lazily backfilled.
    targetingSpec: v.optional(workspaceTargetingSpecValidator),
    targetingLearningResetAt: v.optional(v.number()),

    // v4 NEW: Structured Ideal Customer Profiles
    icps: v.optional(v.array(icpValidator)),
    icpRefreshResumeRequested: v.optional(v.boolean()),

    // Provenance for description generation
    descriptionSource: v.optional(descriptionSourceValidator),
    sourceUrl: v.optional(v.string()),

    // Timestamps
    lastGeneratedAt: v.optional(v.number()),
    setupCompletedAt: v.optional(v.number()), // v4: When setup wizard finished
    dismissedPlanUsageNoticeKey: v.optional(v.string()),
    fitScoreMin: v.optional(v.number()),
    fitScoreMax: v.optional(v.number()),
    reportingTimeZone: v.optional(v.string()),

    imageUrl: v.optional(v.string()),
    isDefault: v.boolean(),
    entitlementSlot: v.optional(entitlementSlotValidator),
    // Legacy fields kept optional for backward compatibility while canonical
    // style state now lives in workspaceStyleProfiles.
    styleProfileStatus: v.optional(styleProfileStatusValidator),
    styleProfileVersion: v.optional(v.number()),
    styleProfileSampleCount: v.optional(v.number()),
    styleProfileEditDiffCount: v.optional(v.number()),
    styleProfileLastAnalyzedAt: v.optional(v.number()),
    styleProfileSourceKey: v.optional(v.string()),
    styleProfileSourceVersion: v.optional(v.number()),
    styleProfileSourceExternalUserId: v.optional(v.string()),
    styleProfileLastError: v.optional(v.string()),
    updatedAt: v.number(),

    // Durable workspace deletion. The workspace row remains present until the
    // background workflow has removed every dependent row and component thread.
    deletionWorkflowId: v.optional(v.string()),
    deletionStartedAt: v.optional(v.number()),
    deletionWasLastWorkspace: v.optional(v.boolean()),
    deletionNewDefaultWorkspaceId: v.optional(v.id("workspaces")),

    // Continuous prospecting workflow tracking
    prospectingWorkflowId: v.optional(v.string()), // Active workflow ID from Convex Workflow
    prospectingWorkflowStatus: v.optional(workspaceWorkflowStatusValidator),
    prospectingWorkflowStartedAt: v.optional(v.number()),
    qualificationChecksCycleStartedAt: v.optional(v.number()),
    qualificationChecksCount: v.optional(v.number()),
    qualificationCycleFinishedCount: v.optional(v.number()),
    qualificationCycleQualifiedCount: v.optional(v.number()),
    prospectingWorkflowPauseReason: v.optional(
      prospectingWorkflowPauseReasonValidator
    ),
    prospectingWorkflowPausedAt: v.optional(v.number()),
    // Usage-cycle window start captured when the workspace hit its qualified
    // prospect limit. Capacity reconciliation only auto-resumes the workflow
    // once a NEW cycle window begins (plan renewal or grant term replacement).
    prospectingLimitCycleStart: v.optional(v.number()),
    prospectingBootstrapStartedAt: v.optional(v.number()),
    prospectingBootstrapCycleCount: v.optional(v.number()),
    prospectingBootstrapLastProgressAt: v.optional(v.number()),
    prospectingBootstrapLastReadyCount: v.optional(v.number()),
    prospectingBootstrapLastQualifiedCount: v.optional(v.number()),
    prospectingBootstrapLastEnrichedCount: v.optional(v.number()),
    prospectingBootstrapLastPendingQualificationCount: v.optional(v.number()),
    prospectingBootstrapLastPendingEnrichmentCount: v.optional(v.number()),
    prospectingBootstrapCompletedAt: v.optional(v.number()),
    prospectingBootstrapCompletionReason: v.optional(
      prospectingBootstrapCompletionReasonValidator
    ),
    prospectingFailureStreak: v.optional(v.number()),
    prospectingRecoveryAttemptId: v.optional(v.number()),
    prospectingLastFailureAt: v.optional(v.number()),
    prospectingNextRunAt: v.optional(v.number()),
    prospectingNextRecoveryAt: v.optional(v.number()),
    lastMeaningfulActivityAt: v.optional(v.number()),

    // Persisted internal onboarding issue state (for safe user-visible mapping)
    onboardingIssueStatusCode: v.optional(
      workspaceOnboardingIssueStatusCodeValidator
    ),
    onboardingIssueSource: v.optional(workspaceOnboardingIssueSourceValidator),
    onboardingIssueUpdatedAt: v.optional(v.number()),
    // Setup thread that created/updated this workspace (used to restore onboarding UI context)
    onboardingThreadId: v.optional(v.string()),

    /** Legacy data retained until old rows can be migrated safely. */
    refineRollbackSnapshot: v.optional(refineRollbackSnapshotValidator),
  })
    .index("by_user_id", ["userId"])
    .index("by_user_default", ["userId", "isDefault"])
    .index("by_prospecting_status_last_activity", [
      "prospectingWorkflowStatus",
      "lastMeaningfulActivityAt",
    ]),

  /**
   * One durable, approval-gated ideal-profile proposal per workspace.
   * Internal naming remains ICP-based for compatibility; user-facing copy is
   * resolved from the workspace use case.
   */
  workspaceProfileChangeRequests: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    createdInThreadId: v.string(),
    lastUpdatedInThreadId: v.string(),
    status: workspaceProfileChangeStatusValidator,
    baseWorkspaceUpdatedAt: v.number(),
    proposedIcps: v.array(icpValidator),
    addedTitles: v.array(v.string()),
    updatedTitles: v.array(v.string()),
    removedTitles: v.array(v.string()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_workspace_id_and_status", ["workspaceId", "status"])
    .index("by_user_id_and_status", ["userId", "status"]),

  workspaceStyleProfiles: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    status: styleProfileStatusValidator,
    version: v.number(),
    sourceKey: v.optional(v.string()),
    sourceVersion: v.optional(v.number()),
    sourceExternalUserId: v.optional(v.string()),
    lastAnalyzedAt: v.optional(v.number()),
    sampleCount: v.number(),
    editDiffCount: v.number(),
    promotedMemoryId: v.optional(v.string()),
    lastError: v.optional(v.string()),
    lastErrorAt: v.optional(v.number()),
    waitingForSamples: v.optional(v.boolean()),
    statusUpdatedAt: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_platform", ["workspaceId", "platform"])
    .index("by_user_platform_status", ["userId", "platform", "status"])
    .index("by_status_waiting_updated_at", [
      "status",
      "waitingForSamples",
      "statusUpdatedAt",
    ]),

  /**
   * Canonical onboarding/setup session state.
   * Drafts live here until a real workspace is provisioned and the first ready
   * onboarding step completes.
   */
  workspaceSetupSessions: defineTable({
    flowVersion: v.optional(v.literal(2)),
    approvedGenerationRevision: v.optional(v.number()),
    userId: v.id("users"),
    mode: setupSessionModeValidator,
    status: setupSessionStatusValidator,
    setupThreadId: v.string(),
    workflowId: v.optional(v.string()),
    /** Optional during the self-healing rollout; incremented per replacement. */
    workflowRecoveryRevision: v.optional(v.number()),
    workflowRecoveryAttempts: v.optional(v.number()),
    workflowLastRecoveryAt: v.optional(v.number()),
    workflowRecoveryReason: v.optional(v.string()),
    useCaseKey: workspaceUseCaseKeyValidator,
    draftOrdinal: v.number(),
    draftName: v.optional(v.string()),
    inputMode: v.optional(setupInputModeValidator),
    sourceUrl: v.optional(v.string()),
    // The exact user-authored setup input that was accepted for this draft.
    // Kept separately from model output so a classifier can never replace it.
    rawUserDescription: v.optional(v.string()),
    seedDescription: v.optional(v.string()),
    generationFeedback: v.optional(v.string()),
    improvedDescription: v.optional(v.string()),
    generatedProfiles: v.optional(v.array(icpValidator)),
    targetingSpec: v.optional(workspaceTargetingSpecValidator),
    connectionsCompletedAt: v.optional(v.number()),
    planChoice: v.optional(planTierValidator),
    preferenceChoice: v.optional(setupSessionPreferenceValidator),
    existingWorkspaceId: v.optional(v.id("workspaces")),
    targetWorkspaceId: v.optional(v.id("workspaces")),
    entitlementSlot: v.optional(entitlementSlotValidator),
    /** Legacy flag retained until old setup-session rows can be migrated safely. */
    refineFromWorkspace: v.optional(v.boolean()),
    previewRevision: v.optional(v.number()),
    previewWorkflowId: v.optional(v.string()),
    previewDiscoveryStartedAt: v.optional(v.number()),
    previewProspectIds: v.optional(v.array(v.id("prospects"))),
    previewReviewMode: v.optional(setupPreviewReviewModeValidator),
    previewReadyAt: v.optional(v.number()),
    previewApprovedAt: v.optional(v.number()),
    generationRequestedAt: v.optional(v.number()),
    generationCompletedAt: v.optional(v.number()),
    generationErrorAt: v.optional(v.number()),
    // Monotonically increasing generation identity. The client anchors cards
    // to this version rather than moving a live card across old messages.
    generationRevision: v.optional(v.number()),
    generationExecution: v.optional(setupGenerationExecutionValidator),
    generationSourceMessageId: v.optional(v.string()),
    lastAgentActionAt: v.optional(v.number()),
    lastUserActionAt: v.optional(v.number()),
    lastActiveAt: v.optional(v.number()),
    statusUpdatedAt: v.number(),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    discardedAt: v.optional(v.number()),
  })
    .index("by_user_status", ["userId", "status"])
    .index("by_user_last_active", ["userId", "lastActiveAt"])
    .index("by_status_updated_at", ["status", "statusUpdatedAt"])
    .index("by_setup_thread", ["setupThreadId"])
    .index("by_target_workspace", ["targetWorkspaceId"])
    .index("by_existing_workspace", ["existingWorkspaceId"]),

  /**
   * Immutable profile-card payloads owned by a specific setup chat response.
   * The live setup session may continue changing, but old transcript cards do
   * not move or rewrite themselves when a later generation completes.
   */
  setupProfileSnapshots: defineTable({
    userId: v.id("users"),
    sessionId: v.id("workspaceSetupSessions"),
    setupThreadId: v.string(),
    sourceMessageId: v.string(),
    assistantMessageId: v.string(),
    generationRevision: v.number(),
    mode: setupSessionModeValidator,
    useCaseKey: workspaceUseCaseKeyValidator,
    improvedDescription: v.string(),
    generatedProfiles: v.array(icpValidator),
    targetingSpec: v.optional(workspaceTargetingSpecValidator),
    createdAt: v.number(),
  })
    .index("by_setup_thread", ["setupThreadId"])
    .index("by_session_revision", ["sessionId", "generationRevision"]),

  /**
   * Keywords for prospect discovery (row-per-keyword design).
   * Each keyword is a separate row for uniqueness enforcement and better querying.
   */
  keywords: defineTable({
    workspaceId: v.id("workspaces"),
    targetingFingerprint: v.optional(v.string()),
    // Keyword type: seed (from ICP), discovered (from Bishopi), social_query (for Twitter/LinkedIn)
    type: keywordTypeValidator,
    // Normalized value for uniqueness (lowercase, trimmed)
    value: v.string(),
    // Canonical identity used by the memory system for deterministic uniqueness.
    canonicalValue: v.optional(v.string()),
    canonicalHash: v.optional(v.string()),
    canonicalKey: v.optional(v.string()),
    // Original value before normalization (optional)
    originalValue: v.optional(v.string()),
    // Source of the keyword
    source: v.optional(v.string()), // "agent", "bishopi", "manual"
    // Status
    status: v.optional(keywordStatusValidator),
    // Metadata for discovered keywords (from Bishopi)
    searchVolume: v.optional(v.number()),
    competition: v.optional(v.number()), // 0-1 scale
    competitionLevel: v.optional(v.string()), // LOW, MEDIUM, HIGH
    cpc: v.optional(v.number()),
    keywordDifficulty: v.optional(v.number()),
    searchIntent: v.optional(v.string()), // informational, transactional, etc.
    trend: v.optional(
      v.object({
        monthly: v.optional(v.number()),
        quarterly: v.optional(v.number()),
        yearly: v.optional(v.number()),
      })
    ),
    // For social_query type: associated monitor ID (if any)
    monitorId: v.optional(v.string()),
    platformTargets: v.optional(v.array(prospectPlatformValidator)),
    linkedinSurface: v.optional(linkedinSearchSurfaceValidator),
    linkedinSurfaceTargets: v.optional(v.array(linkedinSearchSurfaceValidator)),
    queryStyle: v.optional(socialQueryStyleValidator),
    twitterSearchMode: v.optional(twitterProspectingSearchModeValidator),
    discoveryStage: v.optional(discoveryStageValidator),
    targetingCriterionIds: v.optional(v.array(v.string())),

    // =========================================================================
    // Platform-specific search tracking (for social_query type)
    // =========================================================================
    // Twitter search tracking
    lastSearchedTwitterAt: v.optional(v.number()),
    twitterResultsCount: v.optional(v.number()),
    // Newest post observed for incremental SocialAPI searches.
    twitterLastSeenPostId: v.optional(v.string()),
    // LinkedIn search tracking
    lastSearchedLinkedInAt: v.optional(v.number()),
    linkedinResultsCount: v.optional(v.number()),

    // Legacy usage stats (kept for backwards compatibility)
    resultsCount: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
    // Links active execution state back to the originating memory candidate.
    activatedQueryCandidateId: v.optional(v.id("queryCandidates")),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_type", ["workspaceId", "type"])
    .index("by_workspace_value", ["workspaceId", "value"])
    .index("by_workspace_type_and_value", ["workspaceId", "type", "value"])
    .index("by_workspace_canonical_hash", ["workspaceId", "canonicalHash"])
    .index("by_workspace_canonical_key", ["workspaceId", "canonicalKey"])
    .index("by_workspace_type_status", ["workspaceId", "type", "status"])
    // New indexes for efficient search tracking queries
    .index("by_workspace_type_twitter", [
      "workspaceId",
      "type",
      "lastSearchedTwitterAt",
    ])
    .index("by_workspace_type_linkedin", [
      "workspaceId",
      "type",
      "lastSearchedLinkedInAt",
    ]),

  // ============================================================================
  // Prospect Tables
  // ============================================================================

  /**
   * Prospects found by the agent.
   */
  prospects: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    origin: setupProspectOriginValidator,
    setupSessionId: v.optional(v.id("workspaceSetupSessions")),
    setupRevision: v.optional(v.number()),
    previewSelectedAt: v.optional(v.number()),
    previewRank: v.optional(v.number()),
    // External ID from the platform (tweet ID, post ID, profile ID)
    externalId: v.string(),
    // Platform-specific data (profile, post, engagement metrics)
    // NOTE: v.any() is intentional - stores raw external API responses from Twitter/LinkedIn
    data: v.any(),

    // Why this prospect was matched
    matchReason: v.optional(v.string()),
    // Keywords that triggered this prospect
    matchedKeywords: v.optional(v.array(v.string())),
    status: prospectStatusValidator,
    // Notes or tags added by user
    notes: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    updatedAt: v.number(),

    // =========================================================================
    // Qualification Fields (Step 2)
    // =========================================================================
    qualificationStatus: v.optional(qualificationStatusValidator),
    // Qualification score (0-100, threshold ≥80 for qualified)
    qualificationScore: v.optional(v.number()),
    qualificationReasoning: v.optional(v.string()),
    qualificationScoreBreakdown: v.optional(
      qualificationScoreBreakdownValidator
    ),
    qualificationTargetingFingerprint: v.optional(v.string()),
    qualificationCriteriaVersion: v.optional(v.literal(1)),
    qualificationCriterionResults: v.optional(
      v.array(qualificationCriterionResultValidator)
    ),
    qualificationLastFailure: v.optional(qualificationFailureValidator),
    qualificationCheckCountedCycleAt: v.optional(v.number()),
    // When the recovery cron last looked at this prospect and left it alone.
    // Checked prospects queue behind unchecked ones.
    qualificationRecoveryCheckedAt: v.optional(v.number()),
    qualificationProfileData: v.optional(v.any()),
    qualificationEvidenceFetchedAt: v.optional(v.number()),
    // When enrichment performed a live LinkedIn recent-posts read (separate from
    // qualification's fetch) so outreach can reuse fresh evidence without extra calls.
    enrichmentEvidenceFetchedAt: v.optional(v.number()),
    // When the prospect was qualified
    qualifiedAt: v.optional(v.number()),
    // When the prospect most recently entered the disqualified state
    disqualifiedAt: v.optional(v.number()),
    // Evidence posts used for qualification (max 20)
    // NOTE: v.any() is intentional - stores raw external API post data
    evidencePosts: v.optional(v.array(v.any())),
    // Prospect-authored sources that passed authorship, URL, semantic-support,
    // exact-quote, and score-threshold validation.
    qualificationSources: v.optional(v.array(qualificationSourceValidator)),
    qualificationVerification: v.optional(qualificationVerificationValidator),
    // Which searchKeywords matched in evidence
    qualificationKeywords: v.optional(v.array(v.string())),
    // Authenticity analysis for bot detection
    authenticity: v.optional(
      v.object({
        isLikelyBot: v.boolean(),
        accountAge: v.optional(v.number()), // Days since account creation
        followersCount: v.optional(v.number()),
        followingCount: v.optional(v.number()),
        engagementRate: v.optional(v.number()), // 0-1 scale
        flags: v.optional(v.array(v.string())), // Suspicious signals
      })
    ),

    // =========================================================================
    // Enrichment Fields (Step 3)
    // =========================================================================

    // Type detection: individual person or organization/company
    prospectType: v.optional(prospectTypeValidator),

    // Core profile fields (extracted from platform data)
    displayName: v.optional(v.string()),
    title: v.optional(v.string()), // e.g., "Solo SaaS Founder"
    briefIntro: v.optional(v.string()), // 1-2 sentence summary
    company: v.optional(v.string()), // Company name/affiliation
    websiteUrl: v.optional(v.string()),
    websiteHref: v.optional(v.string()),
    websiteDisplayText: v.optional(v.string()),
    bioUrlEntities: v.optional(v.array(twitterUrlEntityValidator)),
    email: v.optional(v.string()),
    emailSource: v.optional(prospectContactSourceValidator),
    phone: v.optional(v.string()),
    phoneSource: v.optional(prospectContactSourceValidator),
    contactInfoFetchedAt: v.optional(v.number()),
    location: v.optional(v.string()),

    // Pipeline stage tracking
    pipelineStage: v.optional(pipelineStageValidator),
    // Timestamps for each pipeline stage (when the stage was reached)
    stageTimestamps: v.optional(prospectStageTimestampsValidator),

    // Finance data with evidence tracking
    finance: v.optional(
      v.object({
        displayValue: v.string(), // e.g., "$9000-$14000"
        type: v.optional(v.string()), // "mrr", "arr", "revenue", "funding"
        amount: v.optional(v.number()),
        currency: v.optional(v.string()),
        evidencePosts: v.array(v.any()), // Posts where this was mentioned
      })
    ),

    // Pain points with solution matching (Value Proposition Canvas)
    painPoints: v.optional(
      v.array(
        v.object({
          pain: v.string(),
          solution: v.optional(v.string()), // Matched from ICP or "-"
          evidencePosts: v.array(v.any()), // Posts where pain was mentioned
        })
      )
    ),

    // Social profiles for cross-platform (future use)
    socialProfiles: v.optional(
      v.object({
        twitter: v.optional(
          v.object({
            username: v.string(),
            url: v.string(),
            profileId: v.optional(v.string()),
          })
        ),
        linkedin: v.optional(
          v.object({
            username: v.string(),
            url: v.string(),
            urn: v.optional(v.string()),
          })
        ),
      })
    ),
    // Stable actor-level identifier for forward-only Twitter dedupe.
    twitterUserId: v.optional(v.string()),
    // Stable actor-level identifier for LinkedIn people/company dedupe.
    linkedinUserUrn: v.optional(v.string()),
    // Forward-only provenance for discovery path.
    discoverySource: v.optional(prospectDiscoverySourceValidator),
    discoveryContext: v.optional(prospectDiscoveryContextValidator),
    // One-time cleanup state for legacy unkeyed prospect RAG entries.
    ragCleanupStartedAt: v.optional(v.number()),
    ragCleanupCompletedAt: v.optional(v.number()),

    // Enrichment metadata
    enrichedAt: v.optional(v.number()),
    enrichmentStatus: v.optional(enrichmentStatusValidator),
    // When the prospect most recently became actionable-ready for outreach
    readyAt: v.optional(v.number()),

    // Auto outreach plan generation status (for >= 80 score prospects)
    planGenerationStatus: v.optional(planGenerationStatusValidator),

    // Durable workflow IDs for cancel-on-archive (mirrors outreachPlans.workflowId pattern)
    qualificationWorkflowId: v.optional(v.string()),
    enrichmentWorkflowId: v.optional(v.string()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_origin", ["workspaceId", "origin"])
    .index("by_workspace_origin_revision", [
      "workspaceId",
      "origin",
      "setupRevision",
    ])
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_workspace_platform", ["workspaceId", "platform"])
    .index("by_workspace_platform_twitter_user_id", [
      "workspaceId",
      "platform",
      "twitterUserId",
    ])
    .index("by_workspace_platform_linkedin_user_urn", [
      "workspaceId",
      "platform",
      "linkedinUserUrn",
    ])
    .index("by_rag_cleanup_state", [
      "ragCleanupCompletedAt",
      "ragCleanupStartedAt",
    ])
    .index("by_user_platform_linkedin_user_urn", [
      "userId",
      "platform",
      "linkedinUserUrn",
    ])
    .index("by_user", ["userId"])
    .index("by_external_id", ["workspaceId", "platform", "externalId"])
    .index("by_setup_session", ["setupSessionId"])
    .index("by_setup_session_revision", ["setupSessionId", "setupRevision"])
    // Short name: listing every field would pass Convex's 64-character limit.
    .index("by_qualification_recovery_queue", [
      "qualificationStatus",
      "origin",
      "status",
      "qualificationRecoveryCheckedAt",
      "updatedAt",
    ])
    .index("by_workspace_qualification", ["workspaceId", "qualificationStatus"])
    .index("by_workspace_enrichment", ["workspaceId", "enrichmentStatus"]),

  /**
   * Qualification audit metadata. Evaluation is always read-only; an explicit,
   * separately tracked application workflow may later apply a completed run.
   */
  qualificationAuditRuns: defineTable({
    targetingFingerprint: v.optional(v.string()),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    mode: v.literal("dry_run"),
    selection: v.optional(
      v.union(v.literal("full_snapshot"), v.literal("unresolved_retry"))
    ),
    sourceRunId: v.optional(v.id("qualificationAuditRuns")),
    status: qualificationAuditRunStatusValidator,
    snapshotAt: v.number(),
    totalProspects: v.number(),
    processedProspects: v.number(),
    keptQualified: v.number(),
    wouldDisqualify: v.number(),
    errored: v.number(),
    noVerifiedEvidence: v.number(),
    refetched: v.number(),
    qualificationThreshold: v.number(),
    verificationVersion: v.literal(1),
    workflowId: v.optional(v.string()),
    error: v.optional(v.string()),
    failure: v.optional(qualificationFailureValidator),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
    applicationStatus: v.optional(qualificationAuditApplicationStatusValidator),
    applicationWorkflowId: v.optional(v.string()),
    applicationStartedAt: v.optional(v.number()),
    applicationCompletedAt: v.optional(v.number()),
    appliedProspects: v.optional(v.number()),
    refreshedQualifiedProspects: v.optional(v.number()),
    disqualifiedProspects: v.optional(v.number()),
    skippedProspects: v.optional(v.number()),
    quarantinedMemories: v.optional(v.number()),
    correctedQueryPerformanceRows: v.optional(v.number()),
    applicationError: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_workspace_and_status", ["workspaceId", "status"])
    .index("by_workspace_and_started_at", ["workspaceId", "startedAt"]),

  /** One dry-run proposal per audited prospect. */
  qualificationAuditItems: defineTable({
    runId: v.id("qualificationAuditRuns"),
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    platform: prospectPlatformValidator,
    displayName: v.string(),
    previousStatus: v.literal("qualified"),
    previousScore: v.optional(v.number()),
    proposedStatus: v.optional(
      v.union(v.literal("qualified"), v.literal("disqualified"))
    ),
    proposedScore: v.optional(v.number()),
    outcome: qualificationAuditOutcomeValidator,
    evidenceOrigin: qualificationAuditEvidenceOriginValidator,
    existingEvidenceCount: v.number(),
    evaluatedEvidenceCount: v.number(),
    verifiedSourceCount: v.number(),
    reasoning: v.string(),
    matchReasoning: v.optional(v.string()),
    error: v.optional(v.string()),
    qualificationSources: v.array(qualificationSourceValidator),
    qualificationVerification: v.optional(qualificationVerificationValidator),
    authenticity: v.optional(qualificationAuthenticityValidator),
    scoreBreakdown: v.optional(qualificationScoreBreakdownValidator),
    qualificationCriteriaVersion: v.optional(v.literal(1)),
    qualificationCriterionResults: v.optional(
      v.array(qualificationCriterionResultValidator)
    ),
    applicationOutcome: v.optional(
      qualificationAuditItemApplicationOutcomeValidator
    ),
    applicationReason: v.optional(v.string()),
    appliedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_run", ["runId"])
    .index("by_run_and_outcome", ["runId", "outcome"])
    .index("by_run_and_prospect", ["runId", "prospectId"]),

  /**
   * Measurement-only records for the Jev qualification pre-filter while it
   * runs in shadow mode. Never consulted by the qualification pipeline.
   */
  jevPrefilterShadowEvents: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    decision: jevPrefilterDecisionValidator,
    reasons: v.array(v.string()),
    botProbability: v.optional(v.number()),
    shadowReplayScore: v.optional(v.number()),
    shadowReplayQualified: v.optional(v.boolean()),
    model: v.string(),
    costUsd: v.number(),
    latencyMs: v.number(),
    storedQualificationStatus: v.optional(qualificationStatusValidator),
    createdAt: v.number(),
  })
    .index("by_workspace_decision", ["workspaceId", "decision"])
    .index("by_prospect", ["prospectId"]),

  // ============================================================================
  // User Plans & Limits
  // ============================================================================

  /**
   * User subscription plans and usage limits.
   */
  userPlans: defineTable({
    userId: v.id("users"),
    tier: planTierValidator,
    // Billing tier is independent of the effective tier during a gift.
    subscriptionTier: v.optional(planTierValidator),
    // Limits based on tier
    prospectsLimit: v.number(), // -1 for unlimited
    customProspectsLimit: v.optional(v.number()),
    workspacesLimit: v.number(),
    // Usage tracking
    currentProspectsCount: v.number(),
    currentProspectsCycleStart: v.optional(v.number()),
    currentProspectsCycleEnd: v.optional(v.number()),
    // External subscription ID (for future billing integration)
    externalSubscriptionId: v.optional(v.string()),
    /** Polar customer UUID for server-side order history and billing APIs */
    polarCustomerId: v.optional(v.string()),
    // When the plan was last updated
    updatedAt: v.number(),
    // When the plan expires (for paid plans)
    expiresAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** One current complimentary grant per user, independent of Polar billing. */
  complimentaryPlanGrants: defineTable(complimentaryPlanGrantValidator)
    .index("by_userId", ["userId"])
    .index("by_expiresAt", ["expiresAt"]),

  /** One pre-signup complimentary grant per normalized email, claimed on verified sign-in. */
  pendingComplimentaryPlanGrants: defineTable(
    pendingComplimentaryPlanGrantValidator
  )
    .index("by_email", ["email"])
    .index("by_expiresAt", ["expiresAt"]),

  /**
   * Snapshotted usage per billing or calendar cycle for the Plans page.
   */
  planUsageCycles: defineTable({
    userId: v.id("users"),
    tier: planTierValidator,
    cycleStart: v.number(),
    cycleEnd: v.number(),
    prospectsUsed: v.number(),
    prospectsLimit: v.number(),
    workspacesUsed: v.number(),
    workspacesLimit: v.number(),
    isCurrent: v.boolean(),
    updatedAt: v.number(),
  })
    .index("by_user_cycle_start", ["userId", "cycleStart"])
    .index("by_user_is_current", ["userId", "isCurrent"]),

  /**
   * Global rollout and capacity controls for tenant-fair background work.
   * The singleton starts absent, which intentionally means legacy behavior.
   */
  tenantSchedulerControls: defineTable({
    key: v.literal("global"),
    mode: tenantSchedulerModeValidator,
    slotCount: v.number(),
    baseSlotsPerTenant: v.number(),
    burstSlotsPerTenant: v.number(),
    leaseDurationMs: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  /** Temporary canary overrides. Global enforced mode remains the end state. */
  tenantSchedulerWorkspaceOverrides: defineTable({
    workspaceId: v.id("workspaces"),
    mode: tenantSchedulerModeValidator,
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_mode", ["mode"]),

  /**
   * One independently fair lane per workspace, or per pre-workspace user.
   * `runningCount` is retained for rollout compatibility; claimed scheduler
   * slots are the authoritative bounded source for live concurrency.
   */
  tenantJobLanes: defineTable({
    tenantKey: v.string(),
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.id("users"),
    state: tenantJobLaneStateValidator,
    pendingCount: v.number(),
    runningCount: v.number(),
    minPriority: v.number(),
    lastDispatchedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tenant_key", ["tenantKey"])
    .index("by_workspace", ["workspaceId"])
    .index("by_state_and_last_dispatched_at", ["state", "lastDispatchedAt"]),

  /** Immutable enqueue lookup so producers never read mutable lane counters. */
  tenantJobLaneBindings: defineTable({
    tenantKey: v.string(),
    laneId: v.id("tenantJobLanes"),
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.id("users"),
  })
    .index("by_tenant_key", ["tenantKey"])
    .index("by_lane", ["laneId"]),

  /** Durable app-owned jobs. Existing prospect rows require no migration. */
  tenantJobs: defineTable({
    tenantKey: v.string(),
    laneId: v.id("tenantJobLanes"),
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.id("users"),
    class: tenantJobClassValidator,
    kind: tenantJobKindValidator,
    status: tenantJobStatusValidator,
    priority: v.number(),
    idempotencyKey: v.string(),
    payload: tenantJobPayloadValidator,
    queuedAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    leaseExpiresAt: v.optional(v.number()),
    slotId: v.optional(v.id("tenantSchedulerSlots")),
    workId: v.optional(v.string()),
    nestedWorkflowId: v.optional(v.string()),
    attemptCount: v.number(),
    errorMessage: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_idempotency_key", ["idempotencyKey"])
    .index("by_lane_and_status_and_priority_and_queued_at", [
      "laneId",
      "status",
      "priority",
      "queuedAt",
    ])
    .index("by_lane_and_kind_and_status", ["laneId", "kind", "status"])
    .index("by_workspace_and_status", ["workspaceId", "status"])
    .index("by_status_and_queued_at", ["status", "queuedAt"])
    .index("by_status_and_lease_expires_at", ["status", "leaseExpiresAt"])
    .index("by_status_and_completed_at", ["status", "completedAt"]),

  /**
   * Failures caught outside the enqueue mutation. These remain observable even
   * when the failed transaction never committed a tenantJobs document.
   */
  tenantJobEnqueueFailures: defineTable({
    idempotencyKey: v.string(),
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.id("users"),
    class: tenantJobClassValidator,
    kind: tenantJobKindValidator,
    priority: v.number(),
    status: tenantJobEnqueueFailureStatusValidator,
    attemptCount: v.number(),
    errorMessage: v.string(),
    firstFailedAt: v.number(),
    lastFailedAt: v.number(),
    resolvedAt: v.optional(v.number()),
    resolvedJobId: v.optional(v.id("tenantJobs")),
    resolvedRoute: v.optional(tenantSchedulerModeValidator),
  })
    .index("by_idempotency_key", ["idempotencyKey"])
    .index("by_status_and_last_failed_at", ["status", "lastFailedAt"]),

  /** Individual slot documents avoid a hot global active-count document. */
  tenantSchedulerSlots: defineTable({
    slotNumber: v.number(),
    status: tenantSchedulerSlotStatusValidator,
    jobId: v.optional(v.id("tenantJobs")),
    tenantKey: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    leaseExpiresAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_slot_number", ["slotNumber"])
    .index("by_status_and_slot_number", ["status", "slotNumber"])
    .index("by_job", ["jobId"]),

  /**
   * Per-workspace queue state for throttled memory evaluation.
   * Keeps memory learning work coalesced so bursts of events do not enqueue
   * duplicate workers for the same workspace.
   */
  memoryEvaluationWorkspaceQueues: defineTable({
    workspaceId: v.id("workspaces"),
    status: v.union(
      v.literal("idle"),
      v.literal("queued"),
      v.literal("running")
    ),
    workId: v.optional(v.string()),
    activeEventId: v.optional(v.id("memoryWorkflowEvents")),
    activeEventIds: v.optional(v.array(v.id("memoryWorkflowEvents"))),
    nextFlushAt: v.optional(v.number()),
    forceFlushRequestedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    lastEnqueuedAt: v.optional(v.number()),
    lastStartedAt: v.optional(v.number()),
    lastFinishedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_status_updated_at", ["status", "updatedAt"]),

  // ============================================================================
  // Legacy/Utility Tables
  // ============================================================================

  waitlist: defineTable({
    email: v.string(),
    twitter: v.optional(v.string()),
  }).index("by_email", ["email"]),

  publicTestimonials: defineTable({
    tweetId: v.string(),
    position: v.number(),
    isActive: v.boolean(),
  })
    .index("by_tweetId", ["tweetId"])
    .index("by_position", ["position"])
    .index("by_isActive_position", ["isActive", "position"]),

  blogAuthorProfiles: defineTable({
    /** Lowercase X handle (1-15 ASCII alphanumeric or underscore). */
    username: v.string(),
    /** Canonical handle casing returned by X/SocialAPI. */
    screenName: v.optional(v.string()),
    name: v.optional(v.string()),
    profileImageUrlHttps: v.optional(v.string()),
    verified: v.optional(v.boolean()),
    /** Timestamp of the last successful SocialAPI fetch. */
    fetchedAt: v.optional(v.number()),
    /** Single-flight lease so concurrent cold starts only fire one refresh. */
    refreshLeaseUntil: v.optional(v.number()),
    /** Unique token for the current refresh lease so late completions cannot overwrite newer state. */
    refreshLeaseToken: v.optional(v.string()),
    /** Backoff timestamp after a failed/404 lookup so bad handles don't loop. */
    lastFailedAt: v.optional(v.number()),
  }).index("by_username", ["username"]),

  // Media uploads for temporary storage
  mediaUploads: defineTable({
    storageId: v.id("_storage"),
    userId: v.optional(v.id("users")),
    workspaceId: v.optional(v.id("workspaces")),
    fileName: v.string(),
    displayName: v.optional(v.string()),
    mimeType: v.string(),
    size: v.number(),
    tags: v.optional(v.array(v.string())),
    /** Actual Convex storage digest; additive until legacy rows are backfilled. */
    sha256: v.optional(v.string()),
    /** Normalized text used by workspace-scoped full-text attachment search. */
    searchText: v.optional(v.string()),
    /** Marks rows included in the denormalized workspace attachment counts. */
    statsRecordedAt: v.optional(v.number()),
    uploadedAt: v.number(),
  })
    .index("by_uploaded_at", ["uploadedAt"])
    .index("by_user_uploaded_at", ["userId", "uploadedAt"])
    .index("by_workspace_uploaded_at", ["workspaceId", "uploadedAt"])
    .index("by_workspace_and_user_and_uploaded_at", [
      "workspaceId",
      "userId",
      "uploadedAt",
    ])
    .searchIndex("search_workspace_attachments", {
      searchField: "searchText",
      filterFields: ["workspaceId", "userId"],
    }),

  /** Transactionally maintained counts for accurate Agent answers at scale. */
  workspaceAttachmentStats: defineTable({
    workspaceId: v.id("workspaces"),
    total: v.number(),
    images: v.number(),
    gifs: v.number(),
    videos: v.number(),
    files: v.number(),
    updatedAt: v.number(),
  }).index("by_workspace", ["workspaceId"]),

  platformConversations: defineTable({
    userId: v.id("users"),
    workspaceId: v.optional(v.id("workspaces")),
    prospectId: v.optional(v.id("prospects")),
    platform: platformConversationPlatformValidator,
    conversationId: v.string(),
    accountId: v.optional(v.string()),
    sourceId: v.optional(v.string()),
    participantUserId: v.optional(v.string()),
    participantAttendeeId: v.optional(v.string()),
    participantProviderId: v.optional(v.string()),
    participantUsername: v.optional(v.string()),
    participantName: v.optional(v.string()),
    participantHeadline: v.optional(v.string()),
    participantAvatarUrl: v.optional(v.string()),
    participantProfileUrl: v.optional(v.string()),
    participantVerified: v.optional(v.boolean()),
    eligibilityEnabled: v.optional(v.boolean()),
    eligibilityReasonCode: v.optional(xDmEligibilityReasonCodeValidator),
    eligibilityReasonLabel: v.optional(v.string()),
    eligibilityCheckedAt: v.optional(v.number()),
    disabledFeatures: v.optional(v.array(v.string())),
    readOnly: v.optional(v.boolean()),
    contentType: v.optional(v.string()),
    latestMessageId: v.optional(v.string()),
    latestMessageAt: v.optional(v.number()),
    lastReadAt: v.optional(v.number()),
    lastSyncedAt: v.optional(v.number()),
    lastSyncAttemptAt: v.optional(v.number()),
    lastSyncSuccessAt: v.optional(v.number()),
    nextSyncAllowedAt: v.optional(v.number()),
    lastSyncErrorCode: v.optional(xDmPanelWarningCodeValidator),
    lastSyncErrorMessage: v.optional(v.string()),
    historyNextCursor: v.optional(v.string()),
    historyHasMore: v.optional(v.boolean()),
    historyBoundary: v.optional(conversationHistoryBoundaryValidator),
    historyOldestLoadedAt: v.optional(v.number()),
    activitySubscribedAt: v.optional(v.number()),
    /** Changes only when message/user-visible conversation content changes. */
    contentUpdatedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_user_platform", ["userId", "platform"])
    .index("by_user_conversation", ["userId", "conversationId"])
    .index("by_user_prospect_platform", ["userId", "prospectId", "platform"])
    .index("by_user_platform_and_participant_user_id", [
      "userId",
      "platform",
      "participantUserId",
    ])
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect_platform", ["prospectId", "platform"]),

  /** Short-lived, high-churn presence kept separate from conversation data. */
  platformConversationTypingPresence: defineTable({
    userId: v.id("users"),
    platform: platformConversationPlatformValidator,
    conversationId: v.string(),
    senderUserId: v.string(),
    receivedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_user_id_and_conversation_id", ["userId", "conversationId"])
    .index("by_expires_at", ["expiresAt"]),

  platformConversationMessages: defineTable({
    userId: v.id("users"),
    workspaceId: v.optional(v.id("workspaces")),
    prospectId: v.optional(v.id("prospects")),
    platform: platformConversationPlatformValidator,
    conversationId: v.string(),
    messageId: v.string(),
    providerMessageId: v.optional(v.string()),
    direction: platformConversationDirectionValidator,
    senderUserId: v.optional(v.string()),
    senderAttendeeId: v.optional(v.string()),
    text: v.optional(v.string()),
    createdAt: v.optional(v.string()),
    createdAtMs: v.number(),
    attachments: v.optional(v.array(platformConversationAttachmentValidator)),
    readAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    quotedMessageId: v.optional(v.string()),
    quotedMessage: v.optional(platformConversationQuotedMessageValidator),
    sharedPost: v.optional(platformConversationSharedPostValidator),
    reactions: v.optional(v.array(platformConversationReactionValidator)),
    editedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
    seenBy: v.optional(v.array(platformConversationSeenByValidator)),
    messageType: v.optional(platformConversationMessageTypeValidator),
    isEvent: v.optional(v.boolean()),
    sourceEventType: v.optional(platformConversationEventTypeValidator),
    eventMetadata: v.optional(platformConversationEventMetadataValidator),
    updatedAt: v.number(),
  })
    .index("by_user_conversation_created_at", [
      "userId",
      "conversationId",
      "createdAtMs",
    ])
    .index("by_user_conversation_message", [
      "userId",
      "conversationId",
      "messageId",
    ])
    .index("by_user_conversation_direction_created_at", [
      "userId",
      "conversationId",
      "direction",
      "createdAtMs",
    ])
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect_created_at", ["prospectId", "createdAtMs"]),

  /**
   * Durable client-authored DM intent. Provider I/O runs asynchronously after
   * this row is committed, so the composer never waits on X or LinkedIn.
   */
  outboundMessageOperations: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    platform: platformConversationPlatformValidator,
    clientRequestId: v.string(),
    conversationId: v.optional(v.string()),
    text: v.string(),
    mediaUrls: v.optional(v.array(v.string())),
    mediaDescriptions: v.optional(v.array(v.string())),
    mediaKinds: v.optional(v.array(twitterMediaKindValidator)),
    mediaFileNames: v.optional(v.array(v.string())),
    mediaMetadata: v.optional(v.array(outboundMessageMediaMetadataValidator)),
    voiceNoteCacheId: v.optional(v.id("platformConversationMediaCache")),
    quoteId: v.optional(v.string()),
    actionRequestId: v.optional(v.id("agentActionRequests")),
    status: outboundMessageStatusValidator,
    attemptCount: v.number(),
    leaseId: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    providerMessageId: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    sentAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_user_and_client_request_id", ["userId", "clientRequestId"])
    .index("by_user_and_prospect_and_platform_and_created_at", [
      "userId",
      "prospectId",
      "platform",
      "createdAt",
    ])
    .index("by_user_and_prospect_and_platform_and_status_and_created_at", [
      "userId",
      "prospectId",
      "platform",
      "status",
      "createdAt",
    ])
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect", ["prospectId"])
    .index("by_expires_at", ["expiresAt"]),

  /**
   * One-use authorization record for a browser-uploaded LinkedIn voice note.
   * The upload URL is minted only after this row is created. Finalization
   * atomically binds the returned storage ID before any bytes are trusted.
   */
  outboundVoiceNoteUploadIntents: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    storageId: v.optional(v.id("_storage")),
    cacheId: v.optional(v.id("platformConversationMediaCache")),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect", ["prospectId"])
    .index("by_expires_at", ["expiresAt"]),

  /**
   * Short-lived conversation media in Convex storage. XChat rows contain
   * ciphertext; LinkedIn rows contain provider attachment bytes or a validated
   * outbound voice note waiting for provider delivery. Every row has a
   * scheduled storage cleanup at `expiresAt`.
   */
  platformConversationMediaCache: defineTable({
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    platform: platformConversationPlatformValidator,
    conversationId: v.string(),
    cacheKey: v.string(),
    providerMessageId: v.optional(v.string()),
    attachmentId: v.string(),
    storageId: v.id("_storage"),
    contentType: v.string(),
    fileName: v.optional(v.string()),
    size: v.number(),
    encrypted: v.boolean(),
    purpose: v.optional(platformConversationMediaPurposeValidator),
    durationMs: v.optional(v.number()),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_user_and_cache_key", ["userId", "cacheKey"])
    .index("by_expires_at", ["expiresAt"])
    .index("by_prospect", ["prospectId"]),

  /**
   * Ciphertext-only idempotency ledger for browser-encrypted XChat sends.
   * Stable SDK message IDs and byte-identical encrypted payloads are retained
   * briefly so ambiguous provider responses can be retried without minting a
   * second encrypted event. Plaintext and key material never enter this table.
   */
  xChatSendOperations: defineTable({
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    taskId: v.optional(v.id("outreachTasks")),
    clientRequestId: v.string(),
    conversationId: v.string(),
    messageId: v.string(),
    encodedMessageCreateEvent: v.string(),
    encodedMessageEventSignature: v.string(),
    status: xChatSendOperationStatusValidator,
    leaseId: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    attemptCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    sentAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_user_id_and_client_request_id", ["userId", "clientRequestId"])
    .index("by_user_id_and_message_id", ["userId", "messageId"])
    .index("by_expires_at", ["expiresAt"])
    .index("by_prospect_id", ["prospectId"]),

  /**
   * Short-lived ciphertext delivered directly by X Activity. Open panels
   * subscribe to these rows and decrypt them in browser memory, avoiding a
   * rate-limited REST history request for every new XChat message.
   */
  xChatRealtimeEvents: defineTable({
    userId: v.id("users"),
    workspaceId: v.optional(v.id("workspaces")),
    prospectId: v.id("prospects"),
    conversationId: v.string(),
    eventId: v.string(),
    senderId: v.optional(v.string()),
    createdAtMs: v.optional(v.number()),
    encodedEvent: v.string(),
    receivedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_user_conversation_event", [
      "userId",
      "conversationId",
      "eventId",
    ])
    .index("by_user_prospect_received_at", [
      "userId",
      "prospectId",
      "receivedAt",
    ])
    .index("by_expires_at", ["expiresAt"]),

  xWebhooks: defineTable({
    webhookId: v.string(),
    url: v.string(),
    valid: v.boolean(),
    updatedAt: v.number(),
    lastValidatedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index("by_webhook_id", ["webhookId"])
    .index("by_url", ["url"]),

  xActivitySubscriptions: defineTable({
    userId: v.id("users"),
    xUserId: v.string(),
    eventType: xActivityEventTypeValidator,
    subscriptionId: v.string(),
    webhookId: v.optional(v.string()),
    tag: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_user_event", ["userId", "eventType"])
    .index("by_x_user_event", ["xUserId", "eventType"])
    .index("by_subscription_id", ["subscriptionId"]),

  // ============================================================================
  // SocialAPI Monitors (Twitter 24/7 Prospecting)
  // ============================================================================

  /**
   * SocialAPI Search Query Monitors for continuous Twitter prospecting.
   * Each monitor runs searches on a schedule and sends new tweets via webhook.
   */
  socialQueryMonitors: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    keywordId: v.optional(v.id("keywords")),
    queryCandidateId: v.optional(v.id("queryCandidates")),
    purpose: v.optional(socialQueryMonitorPurposeValidator),
    conversationSeedId: v.optional(v.id("twitterConversationSeeds")),
    // SocialAPI monitor ID (returned when creating monitor)
    monitorId: v.string(),
    // The search query being monitored
    query: v.string(),
    // Refresh frequency in seconds (default: 86400 = 24 hours)
    refreshFrequency: v.number(),
    // Monitor status
    status: monitorStatusValidator,
    healthStatus: v.optional(monitorHealthStatusValidator),
    // Timestamps
    lastWebhookAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastErrorAt: v.optional(v.number()),
    lastErrorMessage: v.optional(v.string()),
    failureCount: v.optional(v.number()),
    // Stats
    totalProspectsFound: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_monitor_id", ["monitorId"])
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_workspace_health", ["workspaceId", "healthStatus"])
    .index("by_keyword", ["keywordId"])
    .index("by_workspace_purpose_status", ["workspaceId", "purpose", "status"])
    .index("by_purpose_status", ["purpose", "status"])
    .index("by_conversation_seed", ["conversationSeedId"]),

  socialApiWebhookReceipts: defineTable({
    receiptKey: v.string(),
    monitorId: v.string(),
    eventId: v.string(),
    receivedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_receipt_key", ["receiptKey"])
    .index("by_expires_at", ["expiresAt"]),

  /**
   * Promoted root tweets whose reply threads are mined and monitored for
   * forward-only reply-driven prospect discovery.
   */
  twitterConversationSeeds: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    rootTweetId: v.string(),
    conversationId: v.string(),
    rootAuthorId: v.optional(v.string()),
    rootAuthorUsername: v.optional(v.string()),
    rootTweetData: v.any(),
    rootTweetSummary: v.optional(twitterPostSummaryValidator),
    sourceSearchQuery: v.optional(v.string()),
    sourceKeyword: v.optional(v.string()),
    seedScore: v.number(),
    seedScoreBreakdown: twitterConversationSeedScoreBreakdownValidator,
    status: twitterConversationSeedStatusValidator,
    promotionReason: v.optional(v.string()),
    initialBackfillCompletedAt: v.optional(v.number()),
    lastBackfillCursor: v.optional(v.string()),
    lastReplySeenAt: v.optional(v.number()),
    monitorId: v.optional(v.string()),
    lastWebhookAt: v.optional(v.number()),
    totalRepliesSeen: v.optional(v.number()),
    totalCandidatesAccepted: v.optional(v.number()),
    totalProspectsCreated: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_root_tweet_id", ["rootTweetId"])
    .index("by_monitor_id", ["monitorId"]),

  /**
   * Reply-level staging rows for candidates discovered under promoted seeds.
   * Deduped by seed + reply tweet.
   */
  twitterReplyDiscoveryCandidates: defineTable({
    seedId: v.id("twitterConversationSeeds"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    replyTweetId: v.string(),
    replyAuthorId: v.optional(v.string()),
    replyAuthorUsername: v.optional(v.string()),
    replyTweetData: v.any(),
    replyTweetSummary: v.optional(twitterPostSummaryValidator),
    matchedQueries: v.optional(v.array(v.string())),
    score: v.number(),
    scoreBreakdown: twitterReplyDiscoveryScoreBreakdownValidator,
    discardReason: v.optional(v.string()),
    acceptanceReason: v.optional(v.string()),
    status: twitterReplyDiscoveryCandidateStatusValidator,
    prospectId: v.optional(v.id("prospects")),
    discoveredAt: v.number(),
    processedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_seed_reply_tweet", ["seedId", "replyTweetId"])
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_reply_author", ["workspaceId", "replyAuthorId"]),

  discoveryEdges: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    edgeType: discoveryEdgeTypeValidator,
    discoverySource: prospectDiscoverySourceValidator,
    sourceKey: v.string(),
    targetKey: v.string(),
    sourceNode: discoveryGraphNodeValidator,
    targetNode: discoveryGraphNodeValidator,
    context: v.optional(discoveryEdgeContextValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_edge_type", ["workspaceId", "edgeType"])
    .index("by_workspace_source_key", ["workspaceId", "sourceKey"])
    .index("by_workspace_target_key", ["workspaceId", "targetKey"])
    .index("by_workspace_edge_keys", [
      "workspaceId",
      "edgeType",
      "sourceKey",
      "targetKey",
    ]),

  /**
   * Prospect Monitors for tracking responses via SocialAPI User Tweets Monitor.
   * Created after posting an outreach comment to detect when prospect responds.
   */
  prospectMonitors: defineTable({
    // Links to the prospect we're monitoring
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    // SocialAPI monitor ID (returned when creating user-tweets monitor)
    monitorId: v.string(),
    // The prospect's Twitter user ID being monitored
    monitoredUserId: v.string(),
    monitoredUsername: v.string(),
    // Link to the outreach plan that triggered this monitor
    planId: v.optional(v.id("outreachPlans")),
    // The tweet ID we're watching for replies to
    ourTweetId: v.optional(v.string()),
    // Monitor status
    status: monitorStatusValidator,
    // Timestamps
    lastWebhookAt: v.optional(v.number()),
    // Last failed remote-deletion attempt (cleanup backoff)
    lastDeleteAttemptAt: v.optional(v.number()),
    // Expiration (auto-delete after plan completes or timeout)
    expiresAt: v.optional(v.number()),
  })
    .index("by_prospect", ["prospectId"])
    .index("by_monitor_id", ["monitorId"])
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_plan", ["planId"])
    .index("by_status_expires_at", ["status", "expiresAt"]),

  // ============================================================================
  // Style Monitors (Writing Style Learning - platform-agnostic)
  // ============================================================================

  /**
   * Tracks SocialAPI user-tweets monitors on the authenticated user's own account
   * to collect organic posts for writing style analysis.
   * Platform-agnostic table. Today it is used for X; LinkedIn can reuse the
   * same shape if/when app-owned LinkedIn style monitors are added.
   */
  styleMonitors: defineTable({
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    sourceVersion: v.optional(v.number()),
    // Platform-specific account reference (polymorphic)
    xAccountId: v.optional(v.id("xAccounts")),
    // External monitor service ID (SocialAPI for X; reusable for other providers)
    monitorId: v.string(),
    // Platform user ID being monitored (user's own account)
    monitoredExternalUserId: v.string(),
    monitoredUsername: v.string(),
    status: monitorStatusValidator,
    // Backfill tracking
    backfillStatus: styleBackfillStatusValidator,
    backfillSampleCount: v.optional(v.number()),
    backfillCompletedAt: v.optional(v.number()),
    lastWebhookAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_platform", ["userId", "platform"])
    .index("by_user_platform_source_version", [
      "userId",
      "platform",
      "sourceVersion",
    ])
    .index("by_monitor_id", ["monitorId"]),

  /**
   * Platform-agnostic staging buffer for collected user content (tweets, LinkedIn
   * posts, etc.) before writing style analysis. Deduped by
   * userId+platform+externalContentId.
   */
  styleContentSamples: defineTable({
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    sourceVersion: v.optional(v.number()),
    sourceExternalUserId: v.optional(v.string()),
    externalContentId: v.string(),
    fullText: v.string(),
    contentType: styleContentTypeValidator,
    postedAt: v.number(),
    source: v.union(v.literal("backfill"), v.literal("monitor_webhook")),
    processedForStyle: v.boolean(),
  })
    .index("by_user", ["userId"])
    .index("by_user_unprocessed", ["userId", "processedForStyle"])
    .index("by_user_platform_source_version", [
      "userId",
      "platform",
      "sourceVersion",
    ])
    .index("by_user_platform_source_processed", [
      "userId",
      "platform",
      "sourceVersion",
      "processedForStyle",
    ])
    .index("by_user_platform_source_external_content_id", [
      "userId",
      "platform",
      "sourceVersion",
      "externalContentId",
    ])
    .index("by_user_platform", ["userId", "platform"]),

  socialApiBudgetState: defineTable({
    provider: v.string(),
    nextAvailableAt: v.number(),
    updatedAt: v.number(),
    lastConsumer: v.optional(v.string()),
  }).index("by_provider", ["provider"]),

  linkdapiBudgetState: defineTable({
    provider: v.string(),
    nextAvailableAt: v.number(),
    updatedAt: v.number(),
    lastConsumer: v.optional(v.string()),
    // Development benchmark only (lib/benchmarkLinkdApiCap.ts): the benchmark
    // workspace cycle being counted, its keyword post-search calls so far and
    // the calls refused.
    benchmarkCycleKey: v.optional(v.string()),
    benchmarkCycleCalls: v.optional(v.number()),
    benchmarkCycleRefused: v.optional(v.number()),
  }).index("by_provider", ["provider"]),

  // Development benchmark only (lib/benchmarkMatchLimit.ts): a match the
  // qualification step decided, recorded at once, since the workflow commits
  // it to the prospect minutes later. One row per prospect, its latest
  // verdict. Never written in production.
  benchmarkDecidedMatches: defineTable({
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    qualifiedAt: v.number(),
  })
    .index("by_workspace_id_and_qualified_at", ["workspaceId", "qualifiedAt"])
    .index("by_prospect_id", ["prospectId"]),

  exaApiBudgetState: defineTable({
    provider: v.string(),
    nextAvailableAt: v.number(),
    updatedAt: v.number(),
    lastConsumer: v.string(),
  }).index("by_provider", ["provider"]),

  /** Shared provider circuit state used to stop account-wide retry storms. */
  providerCircuitStates: defineTable({
    provider: providerNameValidator,
    status: providerCircuitStatusValidator,
    reason: v.optional(providerCircuitReasonValidator),
    errorMessage: v.optional(v.string()),
    consecutiveFailures: v.number(),
    openedAt: v.optional(v.number()),
    retryAfterAt: v.optional(v.number()),
    probeLeaseUntil: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastFailureAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_provider", ["provider"]),

  /** One row per ReacherX-initiated provider request for cost and failures. */
  providerRequestEvents: defineTable({
    provider: providerNameValidator,
    outcome: providerRequestOutcomeValidator,
    consumer: v.string(),
    endpoint: v.string(),
    workspaceId: v.optional(v.id("workspaces")),
    prospectId: v.optional(v.id("prospects")),
    autoPlanRunId: v.optional(v.id("autoPlanRuns")),
    requestCount: v.number(),
    billableUnits: v.number(),
    estimatedCostUsd: v.number(),
    httpStatus: v.optional(v.number()),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    durationMs: v.number(),
    recordedAt: v.number(),
  })
    .index("by_workspace_recorded_at", ["workspaceId", "recordedAt"])
    .index("by_prospect_recorded_at", ["prospectId", "recordedAt"])
    .index("by_provider_recorded_at", ["provider", "recordedAt"])
    .index("by_auto_plan_run", ["autoPlanRunId", "recordedAt"]),

  /**
   * Canonical relationship table between prospects and agent threads.
   * Stores the small history/search fields locally so hot read paths do not
   * need to fan out into the agent component for every row.
   */
  prospectThreads: defineTable({
    prospectId: v.id("prospects"),
    threadId: v.string(),
    userId: v.id("users"),
    threadStatus: v.optional(agentComponentThreadStatusValidator),
    threadSummary: v.optional(v.string()),
    hasVisibleMessages: v.optional(v.boolean()),
  })
    .index("by_prospect", ["prospectId"])
    .index("by_thread", ["threadId"])
    .index("by_user", ["userId"]),

  /**
   * Canonical relationship table between workspace-scoped agent chats and
   * agent component threads. This powers `/agent` history and prevents
   * workspace chat from leaking whichever unrelated thread happened to be most
   * recently active for the user.
   */
  workspaceAgentThreads: defineTable({
    workspaceId: v.id("workspaces"),
    threadId: v.string(),
    userId: v.id("users"),
    threadStatus: v.optional(agentComponentThreadStatusValidator),
    threadSummary: v.optional(v.string()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_thread", ["threadId"])
    .index("by_user", ["userId"]),

  /**
   * Structured user-selected context for agent chat turns.
   * Kept outside the agent component so we can persist app-specific metadata
   * without polluting visible prompt text.
   */
  agentMessageContexts: defineTable({
    threadId: v.string(),
    messageId: v.string(),
    userId: v.id("users"),
    workspaceId: v.optional(v.id("workspaces")),
    prospectId: v.optional(v.id("prospects")),
    promptTextSource: agentMessagePromptTextSourceValidator,
    taggedEntities: v.array(agentMessageTaggedEntityValidator),
    attachments: v.array(agentMessageAttachmentReferenceValidator),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_thread", ["threadId"])
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect", ["prospectId"])
    .index("by_user", ["userId"]),

  /**
   * Last explicit prospect selection made by the user in an agent thread.
   *
   * This is durable conversational state, separate from per-message UI
   * metadata. Untagged follow-ups keep the selection; a later explicitly
   * tagged message replaces it.
   */
  agentThreadTargetSelections: defineTable({
    threadId: v.string(),
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    sourceMessageId: v.string(),
    sourceContextCreatedAt: v.number(),
    targets: v.array(agentThreadTargetSelectionTargetValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread", ["threadId"])
    .index("by_workspace", ["workspaceId"]),

  /**
   * Lightweight prospect list-card read model.
   * Keeps shell/list queries off the heavyweight prospects table.
   */
  prospectSummaries: defineTable({
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    platform: prospectPlatformValidator,
    origin: setupProspectOriginValidator,
    setupSessionId: v.optional(v.id("workspaceSetupSessions")),
    setupRevision: v.optional(v.number()),
    previewSelectedAt: v.optional(v.number()),
    previewRank: v.optional(v.number()),
    status: prospectStatusValidator,
    pipelineStage: v.optional(pipelineStageValidator),
    stageTimestamps: v.optional(prospectStageTimestampsValidator),
    qualificationStatus: v.optional(qualificationStatusValidator),
    // Optional during rollout until older summary rows are backfilled.
    qualifiedAt: v.optional(v.number()),
    enrichmentStatus: v.optional(enrichmentStatusValidator),
    planGenerationStatus: v.optional(planGenerationStatusValidator),
    /** Optional during rollout until existing summary rows are rebuilt. */
    outreachProgress: v.optional(outreachProgressSummaryValidator),
    readyQualifiedEnriched: v.boolean(),
    actionableReady: v.optional(v.boolean()),
    readyAt: v.optional(v.number()),
    sortQualificationScore: v.number(),
    qualificationScore: v.optional(v.number()),
    qualificationReasoning: v.optional(v.string()),
    prospectCreatedAt: v.number(),
    updatedAt: v.number(),
    displayName: v.string(),
    title: v.optional(v.string()),
    briefIntro: v.optional(v.string()),
    websiteUrl: v.optional(v.string()),
    websiteHref: v.optional(v.string()),
    websiteDisplayText: v.optional(v.string()),
    bioUrlEntities: v.optional(v.array(twitterUrlEntityValidator)),
    matchedKeywords: v.optional(v.array(v.string())),
    location: v.optional(v.string()),
    financeDisplayValue: v.optional(v.string()),
    prospectType: v.optional(prospectTypeValidator),
    avatarUrl: v.optional(v.string()),
    profileUrl: v.optional(v.string()),
    twitterUsername: v.optional(v.string()),
    linkedInUsername: v.optional(v.string()),
    verified: v.boolean(),
    conversationPlaceholderLabel: v.string(),
    discoverySource: v.optional(prospectDiscoverySourceValidator),
    /** Denormalized full-text blob for Convex search index (see buildProspectSearchText). */
    searchText: v.string(),
  })
    .searchIndex("search_prospect_summaries", {
      searchField: "searchText",
      filterFields: ["workspaceId", "status", "readyQualifiedEnriched"],
    })
    .index("by_prospect", ["prospectId"])
    .index("by_user_qualification", ["userId", "qualificationStatus"])
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_created", ["workspaceId", "prospectCreatedAt"])
    .index("by_workspace_qualification", [
      "workspaceId",
      "qualificationStatus",
      "prospectCreatedAt",
    ])
    .index("by_workspace_qualification_and_enrichment", [
      "workspaceId",
      "qualificationStatus",
      "enrichmentStatus",
      "prospectCreatedAt",
    ])
    .index("by_workspace_plan_generation", [
      "workspaceId",
      "planGenerationStatus",
      "prospectCreatedAt",
    ])
    .index("by_setup_session_revision", ["setupSessionId", "setupRevision"])
    .index("by_workspace_score", [
      "workspaceId",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_ready_score", [
      "workspaceId",
      "readyQualifiedEnriched",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_actionable_score", [
      "workspaceId",
      "actionableReady",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_status_score", [
      "workspaceId",
      "status",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_status_created", [
      "workspaceId",
      "status",
      "prospectCreatedAt",
      "sortQualificationScore",
    ])
    .index("by_workspace_status_ready_created", [
      "workspaceId",
      "status",
      "readyQualifiedEnriched",
      "prospectCreatedAt",
      "sortQualificationScore",
    ])
    .index("by_workspace_status_type_score", [
      "workspaceId",
      "status",
      "prospectType",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_status_ready_score", [
      "workspaceId",
      "status",
      "readyQualifiedEnriched",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_status_actionable_score", [
      "workspaceId",
      "status",
      "actionableReady",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_score", [
      "workspaceId",
      "platform",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_ready_score", [
      "workspaceId",
      "platform",
      "readyQualifiedEnriched",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_actionable_score", [
      "workspaceId",
      "platform",
      "actionableReady",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_status_score", [
      "workspaceId",
      "platform",
      "status",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_status_created", [
      "workspaceId",
      "platform",
      "status",
      "prospectCreatedAt",
      "sortQualificationScore",
    ])
    .index("by_workspace_platform_status_ready_created", [
      "workspaceId",
      "platform",
      "status",
      "readyQualifiedEnriched",
      "prospectCreatedAt",
      "sortQualificationScore",
    ])
    .index("by_workspace_platform_status_type_score", [
      "workspaceId",
      "platform",
      "status",
      "prospectType",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_status_ready_score", [
      "workspaceId",
      "platform",
      "status",
      "readyQualifiedEnriched",
      "sortQualificationScore",
      "prospectCreatedAt",
    ])
    .index("by_workspace_platform_status_actionable_score", [
      "workspaceId",
      "platform",
      "status",
      "actionableReady",
      "sortQualificationScore",
      "prospectCreatedAt",
    ]),

  /**
   * Background CSV exports of a prospect list. Small lists download straight
   * from the action and never get a row here. Each step stores one chunk file;
   * the browser joins the chunks when the user downloads. Rows and files are
   * deleted when the user downloads or dismisses, or once `expiresAt` passes
   * (hourly sweep).
   */
  prospectExports: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    filters: prospectExportFiltersValidator,
    fileName: v.string(),
    status: prospectExportStatusValidator,
    rowCount: v.number(),
    /** True when the list was larger than the export row cap. */
    truncated: v.optional(v.boolean()),
    /** Bounded by MAX_PROSPECT_EXPORT_ROWS / PROSPECT_EXPORT_CHUNK_ROWS. */
    chunkStorageIds: v.array(v.id("_storage")),
    scanPhase: v.number(),
    scanCursor: v.union(v.string(), v.null()),
    /** Last progress; the stall check fails a running export that stops here. */
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
    /** A newer export took over; kept briefly so a download can finish. */
    isReplaced: v.optional(v.boolean()),
    expiresAt: v.number(),
  })
    .index("by_workspace_and_user", ["workspaceId", "userId"])
    .index("by_expires_at", ["expiresAt"]),

  /**
   * Per-user feed snapshot for prospect list tabs. The watermark keeps "new
   * ready" prospects out of the list until the user merges them, while staying
   * global across sort changes for the same filter scope.
   */
  prospectListFeedAnchors: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    status: prospectStatusValidator,
    sortBy: v.optional(prospectListSortValidator),
    scopeKey: v.optional(v.string()),
    readyAtWatermark: v.optional(v.number()),
    visibleProspectIds: v.optional(v.array(v.id("prospects"))),
    anchorSortScore: v.optional(v.number()),
    anchorProspectCreatedAt: v.optional(v.number()),
    anchorProspectType: v.optional(prospectTypeValidator),
    anchorProspectId: v.optional(v.id("prospects")),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_user_workspace_status_sort", [
      "userId",
      "workspaceId",
      "status",
      "sortBy",
    ]),

  /**
   * Per-user "opened profile" for prospect list unread styling.
   */
  prospectViews: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    openedAt: v.number(),
  })
    .index("by_user_prospect", ["userId", "prospectId"])
    .index("by_user_workspace", ["userId", "workspaceId"]),

  /**
   * Per-workspace shell/onboarding/count snapshot read model.
   */
  workspaceStats: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    totalProspectsCount: v.number(),
    newProspectsCount: v.number(),
    contactedProspectsCount: v.number(),
    inProgressProspectsCount: v.number(),
    convertedProspectsCount: v.number(),
    archivedProspectsCount: v.number(),
    twitterProspectsCount: v.number(),
    linkedInProspectsCount: v.number(),
    qualifiedProspectsCount: v.number(),
    enrichedProspectsCount: v.number(),
    plansGeneratedCount: v.number(),
    readyQualifiedEnrichedCount: v.number(),
    actionableReadyCount: v.optional(v.number()),
    qualificationScoreSum: v.number(),
    qualificationScoreCount: v.number(),
    avgQualificationScore: v.number(),
    pendingNotificationCount: v.number(),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_user", ["userId"]),

  /**
   * Signed post-cutover deltas for workspaceStats. Existing workspaceStats rows
   * remain the immutable baseline until the later narrow/cleanup phase.
   */
  workspaceStatsStripes: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    stripe: v.number(),
    totalProspectsCount: v.number(),
    newProspectsCount: v.number(),
    contactedProspectsCount: v.number(),
    inProgressProspectsCount: v.number(),
    convertedProspectsCount: v.number(),
    archivedProspectsCount: v.number(),
    twitterProspectsCount: v.number(),
    linkedInProspectsCount: v.number(),
    qualifiedProspectsCount: v.number(),
    enrichedProspectsCount: v.number(),
    plansGeneratedCount: v.number(),
    readyQualifiedEnrichedCount: v.number(),
    actionableReadyCount: v.number(),
    qualificationScoreSum: v.number(),
    qualificationScoreCount: v.number(),
    avgQualificationScore: v.number(),
    pendingNotificationCount: v.number(),
    updatedAt: v.number(),
  }).index("by_workspace_and_stripe", ["workspaceId", "stripe"]),

  /**
   * Per-workspace, per-UTC-day analytics rollups.
   * Hourly arrays preserve today/1d analytics without raw prospect/log scans.
   */
  workspaceAnalyticsDaily: defineTable({
    workspaceId: v.id("workspaces"),
    dayStartUtcMs: v.number(),
    dayKey: v.string(),
    newProspectsCount: v.number(),
    reachedContactedProspectsCount: v.number(),
    reachedInProgressProspectsCount: v.number(),
    reachedConvertedProspectsCount: v.number(),
    fitScore0To49Count: v.number(),
    fitScore50To69Count: v.number(),
    fitScore70To79Count: v.number(),
    fitScore80To100Count: v.number(),
    qualificationQualifiedCount: v.optional(v.number()),
    qualificationDisqualifiedCount: v.optional(v.number()),
    actionableReadyCount: v.optional(v.number()),
    qualifiedEventsCount: v.optional(v.number()),
    disqualifiedEventsCount: v.optional(v.number()),
    readyEventsCount: v.optional(v.number()),
    twitterProspectsCount: v.number(),
    linkedInProspectsCount: v.number(),
    contactedEventsCount: v.number(),
    respondedEventsCount: v.number(),
    draftPlansCount: v.number(),
    pendingApprovalTasksCount: v.number(),
    pausedPlansCount: v.number(),
    blockedAuthPlansCount: v.number(),
    failedTasksCount: v.number(),
    hourlyNewProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyReachedContactedProspectsCounts: v.optional(
      hourlyAnalyticsCountsValidator
    ),
    hourlyReachedInProgressProspectsCounts: v.optional(
      hourlyAnalyticsCountsValidator
    ),
    hourlyReachedConvertedProspectsCounts: v.optional(
      hourlyAnalyticsCountsValidator
    ),
    hourlyFitScore0To49Counts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyFitScore50To69Counts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyFitScore70To79Counts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyFitScore80To100Counts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyQualificationQualifiedCounts: v.optional(
      hourlyAnalyticsCountsValidator
    ),
    hourlyQualificationDisqualifiedCounts: v.optional(
      hourlyAnalyticsCountsValidator
    ),
    hourlyActionableReadyCounts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyTwitterProspectsCounts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyLinkedInProspectsCounts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyContactedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyRespondedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyDraftPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyPendingApprovalTasksCounts: hourlyAnalyticsCountsValidator,
    hourlyPausedPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyBlockedAuthPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedTasksCounts: hourlyAnalyticsCountsValidator,
    updatedAt: v.number(),
  }).index("by_workspace_day", ["workspaceId", "dayStartUtcMs"]),

  /** Signed post-cutover deltas for workspaceAnalyticsDaily. */
  workspaceAnalyticsDailyStripes: defineTable({
    workspaceId: v.id("workspaces"),
    dayStartUtcMs: v.number(),
    dayKey: v.string(),
    stripe: v.number(),
    newProspectsCount: v.number(),
    reachedContactedProspectsCount: v.number(),
    reachedInProgressProspectsCount: v.number(),
    reachedConvertedProspectsCount: v.number(),
    fitScore0To49Count: v.number(),
    fitScore50To69Count: v.number(),
    fitScore70To79Count: v.number(),
    fitScore80To100Count: v.number(),
    qualificationQualifiedCount: v.number(),
    qualificationDisqualifiedCount: v.number(),
    actionableReadyCount: v.number(),
    qualifiedEventsCount: v.number(),
    disqualifiedEventsCount: v.number(),
    readyEventsCount: v.number(),
    twitterProspectsCount: v.number(),
    linkedInProspectsCount: v.number(),
    contactedEventsCount: v.number(),
    respondedEventsCount: v.number(),
    draftPlansCount: v.number(),
    pendingApprovalTasksCount: v.number(),
    pausedPlansCount: v.number(),
    blockedAuthPlansCount: v.number(),
    failedTasksCount: v.number(),
    hourlyNewProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyReachedContactedProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyReachedInProgressProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyReachedConvertedProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyFitScore0To49Counts: hourlyAnalyticsCountsValidator,
    hourlyFitScore50To69Counts: hourlyAnalyticsCountsValidator,
    hourlyFitScore70To79Counts: hourlyAnalyticsCountsValidator,
    hourlyFitScore80To100Counts: hourlyAnalyticsCountsValidator,
    hourlyQualificationQualifiedCounts: hourlyAnalyticsCountsValidator,
    hourlyQualificationDisqualifiedCounts: hourlyAnalyticsCountsValidator,
    hourlyActionableReadyCounts: hourlyAnalyticsCountsValidator,
    hourlyTwitterProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyLinkedInProspectsCounts: hourlyAnalyticsCountsValidator,
    hourlyContactedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyRespondedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyDraftPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyPendingApprovalTasksCounts: hourlyAnalyticsCountsValidator,
    hourlyPausedPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyBlockedAuthPlansCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedTasksCounts: hourlyAnalyticsCountsValidator,
    updatedAt: v.number(),
  }).index("by_workspace_day_and_stripe", [
    "workspaceId",
    "dayStartUtcMs",
    "stripe",
  ]),

  /**
   * Per-workspace Agent Ops daily rollups.
   * Hourly arrays preserve exact range math across workspace time zones.
   */
  workspaceAgentOpsDaily: defineTable({
    workspaceId: v.id("workspaces"),
    dayStartUtcMs: v.number(),
    dayKey: v.string(),
    keywordsCreatedCount: v.number(),
    queriesGeneratedCount: v.number(),
    queriesReviewedCount: v.number(),
    queriesActivatedCount: v.number(),
    queriesRejectedExactDuplicateCount: v.number(),
    queriesRejectedSemanticDuplicateCount: v.number(),
    suggestionsCreatedCount: v.number(),
    suggestionsPendingReviewCount: v.number(),
    suggestionsPromotedCount: v.number(),
    suggestionsRejectedCount: v.number(),
    memoriesWrittenCount: v.number(),
    highImpactMemoriesCount: v.optional(v.number()),
    memoryImpactScoreSum: v.number(),
    memoryConfidenceSum: v.number(),
    eventsReceivedCount: v.number(),
    failedEventsCount: v.number(),
    runsStartedCount: v.number(),
    failedRunsCount: v.number(),
    qualificationCompletedCount: v.number(),
    qualificationQualifiedCount: v.number(),
    enrichmentCompletedCount: v.number(),
    enrichmentPainPointCountSum: v.number(),
    outreachTaskApprovedCount: v.number(),
    outreachTaskApprovedEditedCount: v.number(),
    hourlyKeywordsCreatedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesGeneratedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesReviewedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesActivatedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesRejectedExactDuplicateCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesRejectedSemanticDuplicateCounts:
      hourlyAnalyticsCountsValidator,
    hourlySuggestionsCreatedCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsPendingReviewCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsPromotedCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsRejectedCounts: hourlyAnalyticsCountsValidator,
    hourlyMemoriesWrittenCounts: hourlyAnalyticsCountsValidator,
    hourlyHighImpactMemoriesCounts: v.optional(hourlyAnalyticsCountsValidator),
    hourlyMemoryImpactScoreSums: hourlyAnalyticsCountsValidator,
    hourlyMemoryConfidenceSums: hourlyAnalyticsCountsValidator,
    hourlyEventsReceivedCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyRunsStartedCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedRunsCounts: hourlyAnalyticsCountsValidator,
    hourlyQualificationCompletedCounts: hourlyAnalyticsCountsValidator,
    hourlyQualificationQualifiedCounts: hourlyAnalyticsCountsValidator,
    hourlyEnrichmentCompletedCounts: hourlyAnalyticsCountsValidator,
    hourlyEnrichmentPainPointCountSums: hourlyAnalyticsCountsValidator,
    hourlyOutreachTaskApprovedCounts: hourlyAnalyticsCountsValidator,
    hourlyOutreachTaskApprovedEditedCounts: hourlyAnalyticsCountsValidator,
    updatedAt: v.number(),
  }).index("by_workspace_day", ["workspaceId", "dayStartUtcMs"]),

  /** Signed post-cutover deltas for workspaceAgentOpsDaily. */
  workspaceAgentOpsDailyStripes: defineTable({
    workspaceId: v.id("workspaces"),
    dayStartUtcMs: v.number(),
    dayKey: v.string(),
    stripe: v.number(),
    keywordsCreatedCount: v.number(),
    queriesGeneratedCount: v.number(),
    queriesReviewedCount: v.number(),
    queriesActivatedCount: v.number(),
    queriesRejectedExactDuplicateCount: v.number(),
    queriesRejectedSemanticDuplicateCount: v.number(),
    suggestionsCreatedCount: v.number(),
    suggestionsPendingReviewCount: v.number(),
    suggestionsPromotedCount: v.number(),
    suggestionsRejectedCount: v.number(),
    memoriesWrittenCount: v.number(),
    highImpactMemoriesCount: v.number(),
    memoryImpactScoreSum: v.number(),
    memoryConfidenceSum: v.number(),
    eventsReceivedCount: v.number(),
    failedEventsCount: v.number(),
    runsStartedCount: v.number(),
    failedRunsCount: v.number(),
    qualificationCompletedCount: v.number(),
    qualificationQualifiedCount: v.number(),
    enrichmentCompletedCount: v.number(),
    enrichmentPainPointCountSum: v.number(),
    outreachTaskApprovedCount: v.number(),
    outreachTaskApprovedEditedCount: v.number(),
    hourlyKeywordsCreatedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesGeneratedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesReviewedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesActivatedCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesRejectedExactDuplicateCounts: hourlyAnalyticsCountsValidator,
    hourlyQueriesRejectedSemanticDuplicateCounts:
      hourlyAnalyticsCountsValidator,
    hourlySuggestionsCreatedCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsPendingReviewCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsPromotedCounts: hourlyAnalyticsCountsValidator,
    hourlySuggestionsRejectedCounts: hourlyAnalyticsCountsValidator,
    hourlyMemoriesWrittenCounts: hourlyAnalyticsCountsValidator,
    hourlyHighImpactMemoriesCounts: hourlyAnalyticsCountsValidator,
    hourlyMemoryImpactScoreSums: hourlyAnalyticsCountsValidator,
    hourlyMemoryConfidenceSums: hourlyAnalyticsCountsValidator,
    hourlyEventsReceivedCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedEventsCounts: hourlyAnalyticsCountsValidator,
    hourlyRunsStartedCounts: hourlyAnalyticsCountsValidator,
    hourlyFailedRunsCounts: hourlyAnalyticsCountsValidator,
    hourlyQualificationCompletedCounts: hourlyAnalyticsCountsValidator,
    hourlyQualificationQualifiedCounts: hourlyAnalyticsCountsValidator,
    hourlyEnrichmentCompletedCounts: hourlyAnalyticsCountsValidator,
    hourlyEnrichmentPainPointCountSums: hourlyAnalyticsCountsValidator,
    hourlyOutreachTaskApprovedCounts: hourlyAnalyticsCountsValidator,
    hourlyOutreachTaskApprovedEditedCounts: hourlyAnalyticsCountsValidator,
    updatedAt: v.number(),
  }).index("by_workspace_day_and_stripe", [
    "workspaceId",
    "dayStartUtcMs",
    "stripe",
  ]),

  workspaceAgentSettings: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    autonomyMode: workspaceAgentAutonomyModeValidator,
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_user_workspace", ["userId", "workspaceId"]),

  /**
   * Workspace-scoped built-in memory inventory used by Agent Ops.
   * This keeps dashboard reads off the large raw Agent component memory blobs.
   */
  workspaceAgentMemoryInventory: defineTable({
    workspaceId: v.id("workspaces"),
    memoryId: v.string(),
    createdAt: v.number(),
    createdDayStartUtcMs: v.optional(v.number()),
    title: v.string(),
    summary: v.string(),
    source: workspaceMemorySourceValidator,
    category: workspaceMemoryCategoryValidator,
    confidence: v.number(),
    impactScore: v.number(),
    relatedQueriesCount: v.number(),
    evidenceCount: v.number(),
    prospectId: v.optional(v.id("prospects")),
    quarantinedAt: v.optional(v.number()),
    quarantineReason: v.optional(v.string()),
    qualificationAuditRunId: v.optional(v.id("qualificationAuditRuns")),
  })
    .index("by_workspace_created_at", ["workspaceId", "createdAt"])
    .index("by_workspace_category_and_created_at", [
      "workspaceId",
      "category",
      "createdAt",
    ])
    .index("by_workspace_source_and_created_at", [
      "workspaceId",
      "source",
      "createdAt",
    ])
    .index("by_workspace_day_and_impact_score_and_created_at", [
      "workspaceId",
      "createdDayStartUtcMs",
      "impactScore",
      "createdAt",
    ])
    .index("by_workspace_day_and_confidence_and_created_at", [
      "workspaceId",
      "createdDayStartUtcMs",
      "confidence",
      "createdAt",
    ])
    .index("by_workspace_impact_score_and_created_at", [
      "workspaceId",
      "impactScore",
      "createdAt",
    ])
    .index("by_workspace_confidence_and_created_at", [
      "workspaceId",
      "confidence",
      "createdAt",
    ])
    .index("by_workspace_memory_id", ["workspaceId", "memoryId"])
    .index("by_workspace_quarantined_at_and_created_at", [
      "workspaceId",
      "quarantinedAt",
      "createdAt",
    ])
    .index("by_workspace_category_quarantined_at_and_created_at", [
      "workspaceId",
      "category",
      "quarantinedAt",
      "createdAt",
    ])
    .index("by_workspace_source_quarantined_at_and_created_at", [
      "workspaceId",
      "source",
      "quarantinedAt",
      "createdAt",
    ])
    .index("by_memory_id", ["memoryId"]),

  /**
   * Canonical, workspace-isolated memory source of truth.
   *
   * `kind` and `metadata` are intentionally open-ended: operator instructions
   * are stored verbatim rather than forced into a closed list of examples.
   * The legacy Agent-component memory plus inventory remain as rollout/read
   * models until the additive backfill has been verified.
   */
  workspaceMemories: defineTable({
    sourceProspectId: v.optional(v.id("prospects")),
    targetingFingerprint: v.optional(v.string()),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    identityKey: v.string(),
    topicKey: v.optional(v.string()),
    conflictKey: v.optional(v.string()),
    legacyMemoryId: v.optional(v.string()),
    authority: workspaceMemoryAuthorityValidator,
    source: workspaceMemorySourceValidator,
    category: v.optional(workspaceMemoryCategoryValidator),
    status: workspaceMemoryStatusValidator,
    indexStatus: workspaceMemoryIndexStatusValidator,
    kind: v.string(),
    title: v.string(),
    summary: v.string(),
    /** Exact operator text or exact learned canonical content. */
    canonicalContent: v.string(),
    canonicalSearchText: v.string(),
    /** Verbatim user instruction when authority is operator. */
    instruction: v.optional(v.string()),
    metadata: v.optional(v.any()),
    precedence: v.number(),
    confidence: v.number(),
    impactScore: v.number(),
    prospectId: v.optional(v.id("prospects")),
    surfaces: v.optional(v.array(v.string())),
    channels: v.optional(v.array(v.string())),
    /** Verified workspace attachment bindings selected through opaque refs. */
    attachmentUploadIds: v.optional(v.array(v.id("mediaUploads"))),
    provenanceKind: workspaceMemoryProvenanceKindValidator,
    provenanceThreadId: v.optional(v.string()),
    provenanceMessageId: v.optional(v.string()),
    ragNamespace: v.string(),
    ragKey: v.string(),
    contentHash: v.string(),
    indexedAt: v.optional(v.number()),
    indexError: v.optional(v.string()),
    /** Durable retry state for failed canonical RAG embeddings. */
    indexRetryable: v.optional(v.boolean()),
    indexRetryCount: v.optional(v.number()),
    indexRetryAt: v.optional(v.number()),
    indexRetryClaimToken: v.optional(v.string()),
    indexRetryClaimedAt: v.optional(v.number()),
    indexRetryLeaseUntil: v.optional(v.number()),
    indexRetryExhaustedAt: v.optional(v.number()),
    supersededById: v.optional(v.id("workspaceMemories")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_workspace_and_identity_key", ["workspaceId", "identityKey"])
    .index("by_workspace_and_topic_key_and_status", [
      "workspaceId",
      "topicKey",
      "status",
    ])
    .index("by_workspace_and_conflict_key_and_status", [
      "workspaceId",
      "conflictKey",
      "status",
    ])
    .index("by_workspace_and_authority_and_status_and_precedence", [
      "workspaceId",
      "authority",
      "status",
      "precedence",
    ])
    .index("by_workspace_and_status_and_precedence", [
      "workspaceId",
      "status",
      "precedence",
    ])
    .index("by_workspace_and_prospect_and_status", [
      "workspaceId",
      "prospectId",
      "status",
    ])
    .index("by_workspace_source_category_status", [
      "workspaceId",
      "source",
      "category",
      "status",
    ])
    .index("by_workspace_and_legacy_memory_id", [
      "workspaceId",
      "legacyMemoryId",
    ])
    .index("by_legacy_memory_id", ["legacyMemoryId"])
    .index("by_status_index_retry", [
      "status",
      "indexStatus",
      "indexRetryable",
      "indexRetryAt",
    ])
    .searchIndex("search_canonical_content", {
      searchField: "canonicalSearchText",
      filterFields: ["workspaceId", "authority", "status"],
    }),

  /**
   * Durable read-model rollout tracking for explicit backfill/reconciliation runs.
   * This keeps workflow progress queryable without depending on raw workflow storage.
   */
  readModelRollouts: defineTable({
    userId: v.id("users"),
    scope: readModelRolloutScopeValidator,
    requestedWorkspaceId: v.optional(v.id("workspaces")),
    workflowId: v.optional(v.string()),
    status: readModelRolloutStatusValidator,
    totalWorkspaceCount: v.number(),
    processedWorkspaceCount: v.number(),
    currentWorkspaceId: v.optional(v.id("workspaces")),
    lastCompletedWorkspaceId: v.optional(v.id("workspaces")),
    rebuiltProspectSummariesCount: v.number(),
    rebuiltWorkspaceStatsCount: v.number(),
    rebuiltAnalyticsRowsCount: v.number(),
    processedActivityLogsCount: v.number(),
    processedPlansCount: v.number(),
    processedNotificationsCount: v.number(),
    error: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    cleanupScheduledAt: v.optional(v.number()),
    cleanedUpAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_user_updated", ["userId", "updatedAt"])
    .index("by_requested_workspace", ["requestedWorkspaceId"])
    .index("by_current_workspace", ["currentWorkspaceId"])
    .index("by_last_completed_workspace", ["lastCompletedWorkspaceId"])
    .index("by_workflow", ["workflowId"]),

  /**
   * Per-workspace checkpoint for the bounded fit-score Aggregate migration.
   * Histogram reads cut over only after an independent verification pass.
   */
  fitScoreAggregateRollouts: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    status: fitScoreAggregateRolloutStatusValidator,
    aggregateVersion: v.number(),
    revision: v.number(),
    backfillCursor: v.optional(v.string()),
    verifyCursor: v.optional(v.string()),
    backfillBatchSize: v.number(),
    verifyBatchSize: v.number(),
    backfilledCount: v.number(),
    verifiedSourceCount: v.number(),
    expectedBinCounts: v.array(v.number()),
    aggregateBinCounts: v.optional(v.array(v.number())),
    error: v.optional(v.string()),
    startedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_status_updated", ["status", "updatedAt"]),

  /**
   * Per-workspace checkpoint for the reactive reporting Aggregate rollout.
   * Dashboard reads cut over only after exact parity verification.
   */
  workspaceReportingRollouts: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    status: aggregateRolloutStatusValidator,
    aggregateVersion: v.number(),
    revision: v.number(),
    preparationVersion: v.optional(v.number()),
    preparationFailureCount: v.optional(v.number()),
    stage: workspaceReportingMigrationStageValidator,
    cursor: v.optional(v.string()),
    batchSize: v.number(),
    backfilledCount: v.number(),
    verifiedSourceCount: v.number(),
    expectedAnalyticsSums: v.array(v.number()),
    expectedAgentOpsSums: v.array(v.number()),
    expectedQualifiedUsageCount: v.number(),
    aggregateAnalyticsSums: v.optional(v.array(v.number())),
    aggregateAgentOpsSums: v.optional(v.array(v.number())),
    aggregateQualifiedUsageCount: v.optional(v.number()),
    error: v.optional(v.string()),
    startedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_status_updated", ["status", "updatedAt"]),

  /**
   * Candidate discovery terms before or after activation, with deterministic
   * canonical identity for novelty gates and future evaluator loops.
   */
  queryCandidates: defineTable({
    targetingFingerprint: v.optional(v.string()),
    workspaceId: v.id("workspaces"),
    type: queryCandidateTypeValidator,
    rawValue: v.string(),
    canonicalValue: v.string(),
    canonicalHash: v.string(),
    canonicalKey: v.string(),
    sourceTheme: v.optional(v.string()),
    sourceRunId: v.optional(v.string()),
    platformTargets: v.optional(v.array(prospectPlatformValidator)),
    linkedinSurface: v.optional(linkedinSearchSurfaceValidator),
    linkedinSurfaceTargets: v.optional(v.array(linkedinSearchSurfaceValidator)),
    queryStyle: v.optional(socialQueryStyleValidator),
    twitterSearchMode: v.optional(twitterProspectingSearchModeValidator),
    noveltyScore: v.optional(v.number()),
    status: queryCandidateStatusValidator,
    duplicateReason: v.optional(queryCandidateDuplicateReasonValidator),
    performanceScore: v.optional(v.number()),
    activatedKeywordId: v.optional(v.id("keywords")),
    embeddingDocKey: v.string(),
    updatedAt: v.number(),
    reviewedAt: v.optional(v.number()),
    lastEvaluatedAt: v.optional(v.number()),
    retiredAt: v.optional(v.number()),
  })
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_workspace_type_status", ["workspaceId", "type", "status"])
    .index("by_workspace_canonical_hash", ["workspaceId", "canonicalHash"])
    .index("by_workspace_canonical_key", ["workspaceId", "canonicalKey"])
    .index("by_workspace_updated_at", ["workspaceId", "updatedAt"]),

  /**
   * Longitudinal performance metrics for active queries.
   */
  queryPerformance: defineTable({
    targetingFingerprint: v.optional(v.string()),
    workspaceId: v.id("workspaces"),
    queryId: v.id("keywords"),
    canonicalValue: v.string(),
    canonicalHash: v.string(),
    platform: v.optional(prospectPlatformValidator),
    surface: v.optional(linkedinSearchSurfaceValidator),
    activatedQueryCandidateId: v.optional(v.id("queryCandidates")),
    impressions: v.number(),
    prospectsFound: v.number(),
    qualifiedCount: v.number(),
    convertedCount: v.number(),
    replyCount: v.number(),
    replyRate: v.number(),
    qualificationRate: v.number(),
    lastUsedAt: v.optional(v.number()),
    retiredAt: v.optional(v.number()),
    qualificationAuditAdjustedAt: v.optional(v.number()),
    qualificationAuditRunId: v.optional(v.id("qualificationAuditRuns")),
    preAuditQualifiedCount: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace_query_id", ["workspaceId", "queryId"])
    .index("by_workspace_activated_candidate", [
      "workspaceId",
      "activatedQueryCandidateId",
    ])
    .index("by_workspace_canonical_hash", ["workspaceId", "canonicalHash"])
    .index("by_workspace_updated_at", ["workspaceId", "updatedAt"]),

  /**
   * Per-query daily performance deltas for exact range-based discovery views.
   */
  workspaceQueryPerformanceDaily: defineTable({
    workspaceId: v.id("workspaces"),
    queryId: v.id("keywords"),
    activatedQueryCandidateId: v.optional(v.id("queryCandidates")),
    dayStartUtcMs: v.number(),
    dayKey: v.string(),
    impressionsCount: v.number(),
    prospectsFoundCount: v.number(),
    qualifiedCount: v.number(),
    convertedCount: v.number(),
    replyCount: v.number(),
    hourlyImpressionsCounts: hourlyAnalyticsCountsValidator,
    hourlyProspectsFoundCounts: hourlyAnalyticsCountsValidator,
    hourlyQualifiedCounts: hourlyAnalyticsCountsValidator,
    hourlyConvertedCounts: hourlyAnalyticsCountsValidator,
    hourlyReplyCounts: hourlyAnalyticsCountsValidator,
    updatedAt: v.number(),
  })
    .index("by_workspace_day", ["workspaceId", "dayStartUtcMs"])
    .index("by_workspace_query_day", [
      "workspaceId",
      "queryId",
      "dayStartUtcMs",
    ]),

  /**
   * Durable evaluator input queue and audit log for pipeline outcome events.
   */
  memoryWorkflowEvents: defineTable({
    targetingFingerprint: v.optional(v.string()),
    workspaceId: v.id("workspaces"),
    eventType: memoryWorkflowEventTypeValidator,
    status: memoryWorkflowEventStatusValidator,
    sourceType: memorySourceTypeValidator,
    sourceId: v.string(),
    eventKey: v.string(),
    workflowName: v.optional(v.string()),
    prospectId: v.optional(v.id("prospects")),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    queryCandidateId: v.optional(v.id("queryCandidates")),
    queryId: v.optional(v.id("keywords")),
    payload: v.optional(v.any()),
    occurredAt: v.number(),
    processedAt: v.optional(v.number()),
    evaluatorWorkflowId: v.optional(v.string()),
    error: v.optional(v.string()),
  })
    .index("by_event_key", ["eventKey"])
    .index("by_workspace_occurred_at", ["workspaceId", "occurredAt"])
    .index("by_workspace_status_occurred_at", [
      "workspaceId",
      "status",
      "occurredAt",
    ])
    .index("by_workspace_event_type_occurred_at", [
      "workspaceId",
      "eventType",
      "occurredAt",
    ])
    .index("by_workspace_query_candidate_occurred_at", [
      "workspaceId",
      "queryCandidateId",
      "occurredAt",
    ])
    .index("by_workspace_query_occurred_at", [
      "workspaceId",
      "queryId",
      "occurredAt",
    ])
    .index("by_prospect_occurred_at", ["prospectId", "occurredAt"])
    .index("by_plan_occurred_at", ["planId", "occurredAt"]),

  /**
   * Suggested memories awaiting promotion or rejection.
   * This stays intentionally minimal so promoted memories still live in the
   * built-in Agent component `memories` table.
   */
  memorySuggestions: defineTable({
    workspaceId: v.id("workspaces"),
    eventId: v.optional(v.id("memoryWorkflowEvents")),
    runId: v.optional(v.string()),
    source: workspaceMemorySourceValidator,
    category: workspaceMemoryCategoryValidator,
    identityHash: v.string(),
    title: v.string(),
    summary: v.string(),
    confidence: v.number(),
    impactScore: v.number(),
    prospectId: v.optional(v.id("prospects")),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    signals: v.array(v.string()),
    evidence: v.array(v.string()),
    relatedQueries: v.array(v.string()),
    narrative: v.string(),
    status: memorySuggestionStatusValidator,
    promotedMemoryId: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace_updated_at", ["workspaceId", "updatedAt"])
    .index("by_workspace_status_updated_at", [
      "workspaceId",
      "status",
      "updatedAt",
    ])
    .index("by_event", ["eventId"])
    .index("by_workspace_promoted_memory_updated_at", [
      "workspaceId",
      "promotedMemoryId",
      "updatedAt",
    ])
    .index("by_workspace_run_updated_at", ["workspaceId", "runId", "updatedAt"])
    .index("by_workspace_identity_hash", ["workspaceId", "identityHash"]),

  /**
   * Durable evaluator workflow tracking for memory distillation and
   * performance updates derived from pipeline outcomes.
   */
  memoryEvaluatorRuns: defineTable({
    workspaceId: v.id("workspaces"),
    eventId: v.id("memoryWorkflowEvents"),
    eventKey: v.string(),
    eventType: memoryWorkflowEventTypeValidator,
    sourceType: memorySourceTypeValidator,
    sourceId: v.string(),
    workflowId: v.optional(v.string()),
    status: memoryEvaluatorRunStatusValidator,
    promptVersion: v.optional(v.string()),
    model: v.optional(v.string()),
    summary: v.optional(v.string()),
    ignoredReason: v.optional(v.string()),
    error: v.optional(v.string()),
    promotedMemoryIds: v.optional(v.array(v.string())),
    suggestionIds: v.optional(v.array(v.string())),
    promotedMemoryCount: v.number(),
    suggestedMemoryCount: v.number(),
    queryPerformanceUpdateCount: v.number(),
    retrievalStats: v.optional(
      v.object({
        relevantMemories: v.number(),
        semanticMatches: v.number(),
        matchedQueries: v.number(),
      })
    ),
    startedAt: v.optional(v.number()),
    planAppliedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace_status_updated_at", [
      "workspaceId",
      "status",
      "updatedAt",
    ])
    .index("by_workspace_updated_at", ["workspaceId", "updatedAt"])
    .index("by_event", ["eventId"])
    .index("by_workflow", ["workflowId"]),

  /**
   * Usage snapshots emitted by agent usage handlers.
   * Flexible provider metadata is preserved for debugging and cost analysis.
   */
  agentUsageEvents: defineTable({
    userId: v.optional(v.string()),
    workspaceId: v.optional(v.id("workspaces")),
    threadId: v.optional(v.string()),
    agentName: v.optional(v.string()),
    model: v.optional(v.string()),
    provider: v.optional(v.string()),
    usage: agentUsageSnapshotValidator,
    providerMetadata: v.optional(v.any()),
    errorMessage: v.optional(v.string()),
    recordedAt: v.number(),
  })
    .index("by_thread_recorded_at", ["threadId", "recordedAt"])
    .index("by_user_recorded_at", ["userId", "recordedAt"])
    .index("by_workspace_recorded_at", ["workspaceId", "recordedAt"]),

  /**
   * Sanitized raw request/response payloads from agent model calls.
   * This is intended for debugging prompt/model behavior, not analytics reads.
   */
  agentRawResponses: defineTable({
    userId: v.optional(v.string()),
    threadId: v.optional(v.string()),
    agentName: v.optional(v.string()),
    request: v.optional(v.any()),
    response: v.optional(v.any()),
    providerMetadata: v.optional(v.any()),
    recordedAt: v.number(),
  })
    .index("by_thread_recorded_at", ["threadId", "recordedAt"])
    .index("by_user_recorded_at", ["userId", "recordedAt"]),

  // ============================================================================
  // Outreach System Tables
  // ============================================================================

  /**
   * Outreach plans for prospects.
   * One active plan per prospect at a time.
   */
  outreachPlans: defineTable({
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    status: outreachPlanStatusValidator,
    // Strategy generated by the agent
    strategy: outreachStrategyValidator,
    // Agent thread for plan refinement
    threadId: v.optional(v.string()),
    // SocialAPI User Tweets Monitor ID for response detection
    activeMonitorId: v.optional(v.string()),
    // Workflow ID for sendEvent (to resume after human approval)
    workflowId: v.optional(v.string()),
    // Invalidates delayed work from an older execution without changing the
    // content version used for immutable plan revisions.
    executionGeneration: v.optional(v.number()),
    // Set while an agent revision waits for plan-level approval; automatic
    // recovery must not resume the plan until resumePlan clears it.
    revisionApprovalPending: v.optional(v.boolean()),
    // Plan versioning
    version: v.number(),
    currentRevisionId: v.optional(v.id("outreachPlanRevisions")),
    updatedAt: v.number(),
    // Set when plan is paused because the prospect was archived; cleared on unarchive restore
    archiveHold: v.optional(outreachPlanArchiveHoldValidator),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect", ["prospectId"])
    .index("by_prospect_and_status", ["prospectId", "status"])
    .index("by_status", ["status"])
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_user", ["userId"]),

  /** Immutable snapshots of every generated or refined outreach plan version. */
  outreachPlanRevisions: defineTable({
    planId: v.id("outreachPlans"),
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    version: v.number(),
    previousVersion: v.optional(v.number()),
    status: outreachPlanStatusValidator,
    strategy: outreachStrategyValidator,
    threadId: v.optional(v.string()),
    tasks: v.array(outreachPlanRevisionTaskSnapshotValidator),
    trigger: outreachPlanRevisionTriggerValidator,
    sourceEventKey: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_plan_and_version", ["planId", "version"])
    .index("by_prospect_and_created_at", ["prospectId", "createdAt"])
    .index("by_source_event_key", ["sourceEventKey"]),

  /**
   * Normalized inbound interactions that drive idempotent adaptive replanning.
   * Raw provider payloads stay in provider/conversation storage.
   */
  outreachInteractionEvents: defineTable({
    eventKey: v.string(),
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    basePlanVersion: v.optional(v.number()),
    executionGeneration: v.optional(v.number()),
    channel: outreachInteractionChannelValidator,
    responseMessageId: v.string(),
    responseText: v.optional(v.string()),
    conversationId: v.optional(v.string()),
    status: outreachInteractionEventStatusValidator,
    workflowId: v.optional(v.string()),
    attemptCount: v.number(),
    decisionOutcome: v.optional(adaptiveOutreachOutcomeValidator),
    decisionSummary: v.optional(v.string()),
    appliedPlanVersion: v.optional(v.number()),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_event_key", ["eventKey"])
    .index("by_workspace", ["workspaceId"])
    .index("by_plan_and_status", ["planId", "status"])
    .index("by_prospect_and_created_at", ["prospectId", "createdAt"]),

  /**
   * Durable confirmation and progress state for starting workspace draft plans.
   * The same execution path serves the workspace autonomy toggle and chat tool.
   */
  workspacePlanStartRuns: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    source: workspacePlanStartSourceValidator,
    sourceThreadId: v.optional(v.string()),
    status: workspacePlanStartStatusValidator,
    autonomyMode: workspaceAgentAutonomyModeValidator,
    snapshotAt: v.number(),
    planStartCursor: v.optional(v.string()),
    targetPlanCount: v.number(),
    targetPlanCountIsCapped: v.boolean(),
    startedPlanCount: v.number(),
    skippedPlanCount: v.number(),
    releasedTaskCount: v.number(),
    planStartCompleted: v.boolean(),
    approvalReleaseCompleted: v.boolean(),
    confirmedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread_and_status", ["sourceThreadId", "status"])
    .index("by_workspace_and_status", ["workspaceId", "status"])
    .index("by_workspace_and_updated_at", ["workspaceId", "updatedAt"]),

  /** Durable, inspectable state for each automatic plan-generation attempt. */
  autoPlanRuns: defineTable({
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    status: autoPlanRunStatusValidator,
    attemptCount: v.number(),
    workId: v.optional(v.string()),
    planId: v.optional(v.id("outreachPlans")),
    threadId: v.optional(v.string()),
    errorCode: v.optional(autoPlanFailureCodeValidator),
    errorMessage: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    recoveryRetriedAt: v.optional(v.number()),
    recoveryExhaustedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_prospect", ["prospectId"])
    .index("by_workspace_and_status", ["workspaceId", "status"])
    .index("by_status_error_and_recovery", [
      "status",
      "errorCode",
      "recoveryRetriedAt",
    ]),

  /**
   * One durable workspace-issued plan operation.
   *
   * Tagged, all-prospect, and fit-score-targeted requests share this table and
   * the same execution path. Large scopes are selected before confirmation.
   */
  planBatchRuns: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    sourceThreadId: v.string(),
    sourceMessageId: v.optional(v.string()),
    sourcePrompt: v.optional(v.string()),
    responsePromptMessageId: v.optional(v.string()),
    referenceKey: v.optional(v.string()),
    sourcePlanBatchRunId: v.optional(v.id("planBatchRuns")),
    workflowId: v.optional(v.string()),
    operation: planBatchOperationValidator,
    scopeKind: planBatchScopeKindValidator,
    instruction: v.string(),
    fitScoreMin: v.optional(v.number()),
    fitScoreMax: v.optional(v.number()),
    attachments: v.array(planBatchAttachmentValidator),
    confirmationRequired: v.boolean(),
    status: planBatchRunStatusValidator,
    selectionCursor: v.optional(v.string()),
    targetCount: v.number(),
    eligibleCount: v.number(),
    queuedCount: v.number(),
    runningCount: v.number(),
    succeededCount: v.number(),
    createdCount: v.optional(v.number()),
    updatedCount: v.optional(v.number()),
    failedCount: v.number(),
    skippedCount: v.number(),
    selectionSkippedCount: v.number(),
    finishedCount: v.number(),
    errorMessage: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    agentResponseStartedAt: v.optional(v.number()),
    agentResponseCompletedAt: v.optional(v.number()),
    agentResponseError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_source_message_id", ["sourceMessageId"])
    .index("by_response_prompt_message_id", ["responsePromptMessageId"])
    .index("by_thread_and_reference_key", ["sourceThreadId", "referenceKey"])
    .index("by_thread_and_updated_at", ["sourceThreadId", "updatedAt"])
    .index("by_workspace_and_updated_at", ["workspaceId", "updatedAt"])
    .index("by_user_and_status", ["userId", "status"]),

  /** Per-prospect work and audit state for a durable plan batch. */
  planBatchItems: defineTable({
    runId: v.id("planBatchRuns"),
    prospectId: v.id("prospects"),
    prospectName: v.optional(v.string()),
    operation: planBatchItemOperationValidator,
    targetInstruction: v.optional(v.string()),
    status: planBatchItemStatusValidator,
    skipReason: v.optional(v.string()),
    baselinePlanId: v.optional(v.id("outreachPlans")),
    baselinePlanVersion: v.optional(v.number()),
    // Written atomically by plan create/refine mutations. This proves that
    // this exact batch item applied the resulting plan change across retries.
    appliedPlanId: v.optional(v.id("outreachPlans")),
    appliedPlanVersion: v.optional(v.number()),
    appliedAt: v.optional(v.number()),
    planId: v.optional(v.id("outreachPlans")),
    threadId: v.optional(v.string()),
    workId: v.optional(v.string()),
    // Directly enqueued items use this to cancel work in the right pool.
    // Existing items without it use the original outreach-plan pool.
    directWorkPool: v.optional(planBatchDirectWorkPoolValidator),
    attemptCount: v.number(),
    errorMessage: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_run_and_status", ["runId", "status"])
    .index("by_run_and_prospect", ["runId", "prospectId"])
    .index("by_direct_work_pool_and_status", ["directWorkPool", "status"]),

  /** Successful grounding stages reused across workpool and recovery retries. */
  autoPlanGroundingCache: defineTable({
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    platformProfile: v.optional(v.any()),
    platformProfileCompletedAt: v.optional(v.number()),
    recentPosts: v.optional(v.any()),
    recentPostsCompletedAt: v.optional(v.number()),
    websiteResearch: v.optional(v.any()),
    websiteResearchCompletedAt: v.optional(v.number()),
    webResearch: v.optional(v.any()),
    webResearchCompletedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_prospect", ["prospectId"]),

  /**
   * Individual tasks within an outreach plan.
   */
  outreachTasks: defineTable({
    planId: v.id("outreachPlans"),
    order: v.number(),
    type: outreachTaskTypeValidator,
    description: v.string(),
    status: outreachTaskStatusValidator,
    // Timing configuration
    timing: outreachTaskTimingValidator,
    // Target tweet for comment tasks
    targetTweetId: v.optional(v.string()),
    // Parent comment when replying inside a LinkedIn comment thread
    targetCommentId: v.optional(v.string()),
    // Reaction used by cross-platform react tasks. X supports only "like".
    reactionType: v.optional(outreachReactionTypeValidator),
    // Version that introduced this task. Legacy rows may omit it.
    planVersion: v.optional(v.number()),
    // Obsolete tasks remain auditable but are excluded from the active view.
    supersededAt: v.optional(v.number()),
    supersededByVersion: v.optional(v.number()),
    // Content for comment tasks
    content: v.optional(v.string()),
    // Original agent-generated draft preserved for style learning edit diffs
    originalDraftContent: v.optional(v.string()),
    // Optional media edits attached during approval before posting
    mediaUrls: v.optional(v.array(v.string())),
    mediaUploadIds: v.optional(v.array(v.id("mediaUploads"))),
    mediaDescriptions: v.optional(v.array(v.string())),
    mediaKinds: v.optional(v.array(twitterMediaKindValidator)),
    // Snapshot for deterministic panel hydration/reopen
    approvalContext: v.optional(outreachTaskApprovalContextValidator),
    // Event-driven approval state for idempotent resume signaling
    approvalEventId: v.optional(v.string()),
    approvalRequestedAt: v.optional(v.number()),
    approvedAt: v.optional(v.number()),
    approvalNonce: v.optional(v.number()),
    // Tracks whether a deterministic workflow status message was already bridged
    statusBridgeState: v.optional(v.string()),
    statusBridgeSentAt: v.optional(v.number()),
    // Execution tracking
    scheduledAt: v.optional(v.number()),
    executedAt: v.optional(v.number()),
    // Result data (e.g., posted tweet ID)
    resultData: v.optional(v.any()),
    // Error message if failed
    errorMessage: v.optional(v.string()),
  })
    .index("by_plan", ["planId"])
    .index("by_plan_status", ["planId", "status"])
    .index("by_plan_order", ["planId", "order"])
    .index("by_target_tweet", ["targetTweetId"]),

  /**
   * Durable reconciliation state for outreach actions observed outside the
   * original API write path (manual X replies and LinkedIn comment replies).
   */
  outreachRecoveryMonitors: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    prospectId: v.id("prospects"),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    kind: outreachRecoveryKindValidator,
    stage: outreachRecoveryStageValidator,
    status: outreachRecoveryStatusValidator,
    sourcePostId: v.string(),
    outboundArtifactId: v.optional(v.string()),
    outboundParentArtifactId: v.optional(v.string()),
    expectedText: v.optional(v.string()),
    baselineArtifactIdsJson: v.optional(v.string()),
    startedAt: v.number(),
    // Twitter manual-reply monitors stay active while their task is waiting
    // for the user's reply. Other recovery kinds still use this as a deadline.
    expiresAt: v.optional(v.number()),
    attemptCount: v.number(),
    lastCheckedAt: v.optional(v.number()),
    nextCheckAt: v.optional(v.number()),
    lastErrorMessage: v.optional(v.string()),
    detectedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_task_and_kind", ["taskId", "kind"])
    .index("by_plan", ["planId"])
    .index("by_prospect_and_status", ["prospectId", "status"])
    .index("by_user_and_status", ["userId", "status"])
    .index("by_kind_and_status", ["kind", "status"])
    .index("by_user_kind_status_source_post", [
      "userId",
      "kind",
      "status",
      "sourcePostId",
    ])
    .index("by_status_and_next_check", ["status", "nextCheckAt"]),

  /**
   * Activity log for prospects (timeline).
   */
  prospectActivityLog: defineTable({
    prospectId: v.id("prospects"),
    workspaceId: v.id("workspaces"),
    type: prospectActivityTypeValidator,
    title: v.string(),
    description: v.optional(v.string()),
    // Additional metadata (e.g., plan ID, task ID)
    metadata: v.optional(prospectActivityMetadataValidator),
  })
    .index("by_prospect", ["prospectId"])
    .index("by_prospect_type", ["prospectId", "type"])
    .index("by_workspace", ["workspaceId"]),

  /**
   * Durable app-owned Twitter action requests for direct and risky actions.
   */
  agentActionRequests: defineTable({
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    prospectId: v.optional(v.id("prospects")),
    workspaceId: v.optional(v.id("workspaces")),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    provider: twitterActionProviderValidator,
    actionKey: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    toolSlug: v.string(),
    toolVersion: v.string(),
    riskLevel: twitterActionRiskLevelValidator,
    approvalMode: twitterActionApprovalModeValidator,
    uiArtifactType: twitterActionUiArtifactTypeValidator,
    entityType: twitterActionEntityTypeValidator,
    requiresConnectedAccount: v.boolean(),
    status: twitterActionRequestStatusValidator,
    argumentsSnapshot: twitterActionArgumentsSnapshotValidator,
    sourcePostRef: v.optional(twitterPostRefValidator),
    sourcePostSummary: v.optional(twitterPostSummaryValidator),
    draftContent: v.optional(v.string()),
    // Original agent-generated draft preserved for style learning edit diffs
    originalDraftContent: v.optional(v.string()),
    resultSummary: v.optional(twitterActionResultSummaryValidator),
    errorSummary: v.optional(twitterActionErrorSummaryValidator),
    // Legacy fields (pre-migration) - allow existing docs to validate
    errorData: v.optional(
      v.object({
        classification: v.string(),
        message: v.string(),
        retryable: v.boolean(),
      })
    ),
    sourcePostData: v.optional(v.any()),
    sourcePostId: v.optional(v.string()),
    approvedAt: v.optional(v.number()),
    executedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_user_status", ["userId", "status"])
    .index("by_workspace", ["workspaceId"])
    .index("by_thread_status", ["threadId", "status"])
    .index("by_prospect_status", ["prospectId", "status"])
    .index("by_plan", ["planId"]),

  prospectInteractions: defineTable({
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    platform: prospectPlatformValidator,
    interactionType: v.optional(v.string()),
    sourcePostId: v.string(),
    replyPostId: v.string(),
    threadId: v.string(),
    sourcePostRef: v.optional(twitterPostRefValidator),
    sourcePostSummary: v.optional(twitterPostSummaryValidator),
    replyPostRef: v.optional(twitterPostRefValidator),
    replyPostSummary: v.optional(twitterPostSummaryValidator),
    sourcePostData: v.optional(v.any()),
    sourceUrl: v.optional(v.string()),
    replyText: v.optional(v.string()),
    status: v.optional(twitterInteractionStatusValidator),
    direction: v.optional(twitterInteractionDirectionValidator),
    origin: twitterInteractionOriginValidator,
    discoveredVia: twitterInteractionDiscoverySourceValidator,
    repliedAt: v.number(),
    discoveredAt: v.optional(v.number()),
    lastSeenAt: v.optional(v.number()),
    lastHydratedAt: v.optional(v.number()),
    lastHydrationErrorMessage: v.optional(v.string()),
    participants: v.optional(v.array(twitterConversationParticipantValidator)),
    updatedAt: v.number(),
  })
    .index("by_user_prospect_reply", ["userId", "prospectId", "replyPostId"])
    .index("by_user_prospect_replied", ["userId", "prospectId", "repliedAt"])
    .index("by_user_source_post", ["userId", "sourcePostId"])
    .index("by_prospect_replied", ["prospectId", "repliedAt"]),

  prospectInteractionSyncStates: defineTable({
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    platform: v.literal("twitter"),
    trackingStartedAt: v.number(),
    lastAttemptAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastSeenPostId: v.optional(v.string()),
    lastSeenCreatedAt: v.optional(v.number()),
    nextAllowedSyncAt: v.optional(v.number()),
    failureCount: v.optional(v.number()),
    lastErrorMessage: v.optional(v.string()),
  })
    .index("by_user_prospect", ["userId", "prospectId"])
    .index("by_prospect", ["prospectId"]),

  /**
   * Per-user engagement on a post (likes, retweets, commented) after confirmed X writes.
   * Avoids feed-time X list-pagination for viewer state.
   */
  twitterUserPostEngagements: defineTable({
    userId: v.id("users"),
    postId: v.string(),
    /** Post author (for merging follow state with twitterUserFollowings). */
    authorId: v.optional(v.string()),
    liked: v.boolean(),
    retweeted: v.boolean(),
    commented: v.boolean(),
    likeCount: v.optional(v.number()),
    repeatCount: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_user_post", ["userId", "postId"])
    .index("by_user_updated", ["userId", "updatedAt"]),

  /**
   * Per-user engagement on a LinkedIn post after confirmed LinkedIn writes.
   * Stored by multiple stable post keys so LinkdAPI/Unipile ids can both rehydrate.
   */
  linkedinUserPostEngagements: defineTable({
    userId: v.id("users"),
    postKey: v.string(),
    prospectId: v.optional(v.id("prospects")),
    viewerReaction: v.union(v.string(), v.null()),
    reactionCount: v.optional(v.number()),
    commented: v.boolean(),
    updatedAt: v.number(),
  })
    .index("by_user_post", ["userId", "postKey"])
    .index("by_prospect", ["prospectId"])
    .index("by_user_updated", ["userId", "updatedAt"]),

  /** Follow relationship after confirmed follow/unfollow via X API. */
  twitterUserFollowings: defineTable({
    userId: v.id("users"),
    targetUserId: v.string(),
    following: v.boolean(),
    updatedAt: v.number(),
  }).index("by_user_target", ["userId", "targetUserId"]),

  /**
   * Unified notifications for the outreach system.
   */
  outreachNotifications: defineTable({
    userId: v.id("users"),
    workspaceId: v.id("workspaces"),
    type: notificationTypeValidator,
    title: v.string(),
    message: v.string(),
    status: notificationStatusValidator,
    targetHref: v.optional(v.string()),
    actionLabel: v.optional(v.string()),
    notificationKey: v.optional(v.string()),
    contextPlatform: v.optional(prospectPlatformValidator),
    // Optional references
    prospectId: v.optional(v.id("prospects")),
    planId: v.optional(v.id("outreachPlans")),
    taskId: v.optional(v.id("outreachTasks")),
    actionRequestId: v.optional(v.id("agentActionRequests")),
    exportId: v.optional(v.id("prospectExports")),
    // Denormalized prospect data for efficient display
    prospectAvatarUrl: v.optional(v.string()),
    prospectDisplayName: v.optional(v.string()),
    prospectType: v.optional(prospectTypeValidator),
    prospectPlatform: v.optional(prospectPlatformValidator),
    prospectScreenName: v.optional(v.string()),
    replyCount: v.optional(v.number()),
    // For ask_human: tool call and thread context
    toolCallId: v.optional(v.string()),
    threadId: v.optional(v.string()),
    approvalEventId: v.optional(v.string()),
    // Timestamps
    eventVersion: v.optional(v.number()),
    eventUpdatedAt: v.optional(v.number()),
    seenAt: v.optional(v.number()),
    dismissedAt: v.optional(v.number()),
  })
    .index("by_user_status", ["userId", "status"])
    .index("by_user_workspace_event_updated_at", [
      "userId",
      "workspaceId",
      "eventUpdatedAt",
    ])
    .index("by_user_workspace_status_event_updated_at", [
      "userId",
      "workspaceId",
      "status",
      "eventUpdatedAt",
    ])
    .index("by_user_workspace_key", [
      "userId",
      "workspaceId",
      "notificationKey",
    ])
    .index("by_workspace", ["workspaceId"])
    .index("by_plan", ["planId"])
    .index("by_task", ["taskId"])
    .index("by_action_request", ["actionRequestId"]),

  /**
   * Terminal results for retried background actions.
   *
   * The action-retrier component stores its own run state, but callers that
   * must not stay alive polling (durable workflows) need a place to read the
   * final result after the fact. `recordRetriedActionCompletion` writes rows
   * via the retrier's `onComplete` hook; workflow steps poll
   * `getRetriedActionResult` between free sleep steps instead of billing a
   * live action while the underlying action runs.
   */
  retriedActionResults: defineTable({
    runId: v.string(),
    outcome: v.union(
      v.literal("success"),
      v.literal("failed"),
      v.literal("canceled")
    ),
    returnValue: v.optional(v.any()),
    error: v.optional(v.string()),
    completedAt: v.number(),
  })
    .index("by_run_id", ["runId"])
    .index("by_completed_at", ["completedAt"]),

  /**
   * OpenRouter Batch API job tracking. Results are purged by OpenRouter after
   * 30 days, so all outcomes and usage metrics are ingested into Convex here.
   */
  aiBatchJobs: defineTable({
    externalBatchId: v.string(),
    model: v.string(),
    endpoint: v.literal("/v1/chat/completions"),
    status: aiBatchJobStatusValidator,
    ingestionStatus: aiBatchIngestionStatusValidator,
    ingestionClaimToken: v.optional(v.string()),
    itemCount: v.number(),
    estimatedCostUsd: v.number(),
    actualCostUsd: v.optional(v.number()),
    lastWebhookEventId: v.optional(v.string()),
    error: v.optional(v.string()),
    submittedAt: v.number(),
    completedAt: v.optional(v.number()),
    lastPolledAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_external_batch_id", ["externalBatchId"])
    .index("by_ingestion_status_updated_at", ["ingestionStatus", "updatedAt"]),

  /**
   * Individual queued/submitted/completed items grouped into OpenRouter Batch
   * API jobs by (model, endpoint).
   */
  aiBatchItems: defineTable({
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.optional(v.string()),
    workloadKind: aiBatchWorkloadKindValidator,
    agentName: v.string(),
    model: v.string(),
    endpoint: v.literal("/v1/chat/completions"),
    customId: v.string(),
    status: aiBatchItemStatusValidator,
    batchJobId: v.optional(v.id("aiBatchJobs")),
    requestBody: v.any(),
    contextMeta: v.any(),
    estimatedCostUsd: v.number(),
    actualCostUsd: v.optional(v.number()),
    usage: v.optional(v.any()),
    resultText: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_model_created_at", ["status", "model", "createdAt"])
    .index("by_status_updated_at", ["status", "updatedAt"])
    .index("by_batch_job_id", ["batchJobId"])
    .index("by_custom_id", ["customId"])
    .index("by_workspace_created_at", ["workspaceId", "createdAt"]),
});
