"use node";

import { toConnectionStatus } from "./lib/linkedinConnectionStateCore";
import {
  isLinkedInCompanyIdentity,
  normalizeLinkedInCompanyId,
  resolveLinkedInCompanyLookupArgs,
} from "./lib/linkedinProspectIdentityCore";

import { ConvexError, v, type Infer } from "convex/values";
import { throwAppError, type AppErrorPayload } from "./lib/appError";
import { action, internalAction } from "./lib/functionBuilders";
import { api, components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import {
  createHostedAuthLink,
  createUnipileWebhook,
  deleteUnipileWebhook,
  deleteLinkedInAccount,
  getLinkedInPost,
  getLinkedInFailure,
  getLinkedInOwnProfile,
  getLinkedInMessageAttachment,
  getLinkedInUserProfile,
  listLinkedInAccounts,
  listUnipileWebhooks,
  listLinkedInPostComments,
  listLinkedInChatMessagesPage,
  listLinkedInChatsForAttendeeOrEmpty,
  reactToLinkedInPost,
  commentOnLinkedInPost,
  sendLinkedInChatMessage,
  setLinkedInChatReadStatus,
  setLinkedInMessageReaction,
  sendLinkedInInvitation,
  startLinkedInChat,
  type LinkedInOwnProfile,
  type LinkedInUserProfile,
  type LinkedInUnipileComment,
  type LinkedInUnipileAccount,
  type UnipileChat,
  normalizeLinkedInReactionType,
} from "./lib/unipileClient";
import { planUnipileWebhookReconciliation } from "./lib/unipileWebhookReconciliationCore";
import {
  evaluateLinkedInMessageAccess,
  type LinkedInRelationshipStatus,
} from "./lib/linkedinOutreachPlanCore";
import {
  assertCacheableProviderMedia,
  buildPlatformConversationMediaCacheKey,
  PLATFORM_CONVERSATION_MEDIA_CACHE_TTL_MS,
  resolveUnipileMediaMessageId,
  sanitizeProviderMediaFileName,
} from "./lib/platformConversationMediaCore";
import {
  applyConversationHistorySince,
  buildConversationHistoryPageMetadata,
  getProviderPageCursor,
  selectDeterministicLinkedInChat,
  shouldPersistRecentConversationHistoryPage,
  type ConversationHistoryPageMetadata,
} from "./lib/conversationHistoryPaginationCore";
import { getTwitterActionCatalogEntry } from "./lib/twitterActionCatalog";
import type {
  LinkedInConversationAttachmentSummary,
  LinkedInConversationEligibility,
  LinkedInConversationMessage,
  LinkedInConversationPanelContext,
} from "../shared/lib/linkedin/conversation";
import { LINKEDIN_DM_TEXT_MAX } from "../shared/lib/linkedin/conversation";
import type {
  LinkedInCommentPage,
  LinkedInCommentSort,
  LinkedInPostComment,
  LinkedInPostThreadContext,
} from "../shared/lib/linkedin/comments";
import type {
  LinkedInProfileData,
  LinkedInProfileSupplementalData,
} from "../shared/lib/linkedin/profile";
import { LINKEDIN_PROFILE_POSTS_UNAVAILABLE_MESSAGE } from "../shared/lib/linkedin/profilePosts";
import {
  normalizeLinkedInReadUrn,
  resolveLinkedInPostReference,
} from "../shared/lib/linkedin/comments";
import {
  getLinkedInResharedPost,
  normalizeLinkedInPost,
} from "../shared/lib/linkedin/post";
import { extractLinkedInUsername } from "../shared/lib/utils/url/socialProfiles";
import { logger } from "../shared/lib/logger";
import type {
  UnifiedAuthor,
  UnifiedPost,
  UnifiedPostActivity,
} from "../shared/lib/platforms/types";
import type { LinkedInProfile as LinkdApiLinkedInProfile } from "./integrations/linkedin/getProfile";
import type { LinkedInContactInfo } from "./integrations/linkedin/getProfile";
import type { LinkedInCompany } from "./integrations/linkedin/getCompany";

type PlatformConversationMediaUrlResult = {
  url: string;
  contentType: string;
  fileName?: string;
  size: number;
  encrypted: boolean;
  expiresAt: number;
};

type LinkedInProfilePostsPageResult = Infer<
  typeof linkedinProfilePostsPageResultValidator
>;

function getUnavailableLinkedInProfilePostsPage(
  context: string,
  error: unknown
): LinkedInProfilePostsPageResult {
  console.warn("[LinkedIn] Profile posts unavailable", {
    context,
    error: stringifyUnknownError(error),
  });
  return {
    posts: [],
    nextCursor: null,
    error: LINKEDIN_PROFILE_POSTS_UNAVAILABLE_MESSAGE,
  };
}

import type { LinkedInProfilePost } from "./integrations/linkedin/getProfilePosts";
import { requestLinkdApiData } from "./integrations/linkedin/linkdapiClient";
import { extractAvatarUrl } from "./lib/prospectIdentityCore";
import { isTregLinkedInProvider } from "./integrations/linkedin/providerConfig";
import { fetchTregLinkedInCompanyPosts } from "./integrations/linkedin/tregOperations";
import { resolveLinkedInProspectProfileIdentifiers } from "./integrations/linkedin/profileIdentity";
import {
  buildTelHref,
  normalizeEmailAddress,
  normalizePhoneNumber,
  type ProspectContactSource,
} from "../shared/lib/utils/contact/contactUtils";
import {
  buildStyleSourceKey,
  getNextStyleSourceVersion,
} from "./lib/styleSourceCore";
import {
  linkedinMessageReactionResultValidator,
  linkedinMessageReactionValidator,
  linkedinDmPostPreviewArgsValidator,
  linkedinProfileIdentityValidator,
  linkedinProfilePostsPageResultValidator,
  outboundMessageMediaMetadataValidator,
  platformConversationMediaUrlValidator,
  twitterMediaKindValidator,
  unifiedPostValidator,
} from "./validators";
import { stringifyUnknownError } from "./lib/errorHelpers";
import type { LinkedInMessageReactionResult } from "../shared/lib/linkedin/messageReaction";
import {
  getLinkedInMessageReactionFailureResult,
  resolveLinkedInMessageReactionTarget,
} from "./lib/linkedinMessageReactionCore";
import {
  getMediaCapabilityErrorMessage,
  type ResolvedOutreachMedia,
} from "./lib/mediaCapabilityCore";
import type { LinkedInProfileIdentity } from "../shared/lib/linkedin/profile";
import {
  getWebhookArray,
  getWebhookMessageDirection,
  getWebhookParticipantProviderId,
  getWebhookString,
} from "./lib/linkedinWebhookCore";
import { getNestedRecord } from "./lib/typeGuards";
import {
  hydrateLinkedInConversationReplyPreviews,
  normalizeLinkedInWebhookMessageMetadata,
  normalizeUnipileConversationMessages,
} from "./lib/linkedinConversationNormalizationCore";
import {
  getCurrentUTCTimestamp,
  parseIsoToTimestamp,
} from "../shared/lib/utils/time/timeUtils";
import { inferAttachmentMediaKind } from "../shared/lib/utils/media/inferAttachmentMediaKind";

async function getAccessibleDefaultWorkspaceForUserAction(
  ctx: any,
  userId: Id<"users">
) {
  return await ctx.runQuery(
    internal.workspaces.getAccessibleDefaultWorkspaceInternal,
    {
      userId,
    }
  );
}

const ACCOUNT_SYNC_STALE_MS = 60_000;
const ACCOUNT_BACKGROUND_SYNC_COOLDOWN_MS = 15_000;
const LINKEDIN_WEBHOOK_PATH = "/unipile-webhook";
type LinkedInPanelWarningCode = NonNullable<
  LinkedInConversationPanelContext["warning"]
>["code"];
const internalLinkedInStore: any = (internal as any).linkedinStore;
const internalLinkedInApi: any = (internal as any).linkedin;
const internalProspectsApi: any = (internal as any).prospects;

export type LinkedInConnectionStatus = {
  isConnected: boolean;
  status:
    | "connected"
    | "connecting"
    | "reconnect_required"
    | "action_required"
    | "restricted"
    | "disconnected";
  accountId?: string;
  providerId?: string;
  entityUrn?: string;
  username?: string;
  publicIdentifier?: string;
  displayName?: string;
  headline?: string;
  profileImageUrl?: string;
  publicProfileUrl?: string;
  missingScopes?: string[];
  premiumFeatures?: string[];
  connectedAt?: number;
  styleSyncIssue?: {
    key: string;
    lastError?: string;
    hasExistingStyle?: boolean;
  };
};

type LinkedInStoredAccount = Doc<"linkedinAccounts">;
type LinkedInProspectRelationship = {
  status: "connected" | "pending" | "not_connected" | "unknown";
  hasExistingConversation: boolean;
};
type LinkedInPostMutationTarget = {
  prospect: Doc<"prospects"> | null;
  sourcePost: unknown;
  storedAccount: LinkedInStoredAccount;
  post: Awaited<ReturnType<typeof getLinkedInPost>> | null;
  resolvedPostId: string;
  resolvedSocialId: string;
};

type SendLinkedInPostCommentResult = {
  success: true;
  commentId?: string;
  resolvedPostId: string;
  resolvedSocialId: string;
  postedAt: string;
};

type SendLinkedInMessageResult = {
  success: true;
  conversationId?: string;
  messageId?: string;
  quotedMessageId?: string;
  messages: LinkedInConversationMessage[];
};

type LinkedInReactionResult = {
  success: true;
  resolvedPostId: string;
  resolvedSocialId: string;
  reactionType: string;
  viewerReaction?: string;
  reactionCount?: number;
};

type LinkedInCommentReactionResult = LinkedInReactionResult & {
  commentId: string;
};

type InviteLinkedInProspectResult = {
  success: true;
  targetUserId: string;
  postedTextPreview?: string;
};

type LinkedInThreadContext = {
  userId: Id<"users">;
  threadId: string;
  prospectId?: Id<"prospects">;
  workspaceId?: Id<"workspaces">;
  prospect?: any;
};

type SubmitLinkedInActionResult = {
  success: boolean;
  executed: boolean;
  pendingApproval: boolean;
  actionKey:
    | "linkedin_send_message"
    | "linkedin_send_message_existing_conversation"
    | "linkedin_invite_user"
    | "linkedin_react_to_post"
    | "linkedin_comment_on_post";
  actionRequestId?: string;
  prospectId?: string;
  title: string;
  message: string;
  approvalMode?: string;
  riskLevel?: string;
  targetTweetId?: string;
  sourcePostData?: unknown;
  sourceContext?: string;
  draftContent?: string;
  replacedExisting?: boolean;
  requiresReplacementConfirmation?: boolean;
  error?: string;
};

async function syncLinkedInAccountHealthNotification(
  ctx: any,
  args: { userId: Id<"users">; status: LinkedInConnectionStatus }
) {
  const defaultWorkspace = await getAccessibleDefaultWorkspaceForUserAction(
    ctx,
    args.userId
  );
  const shouldNotify =
    args.status.status === "reconnect_required" ||
    args.status.status === "action_required" ||
    args.status.status === "restricted" ||
    args.status.status === "disconnected";

  await ctx.runMutation(internal.outreach.syncAccountHealthNotification, {
    userId: args.userId,
    workspaceId: defaultWorkspace?._id,
    platform: "linkedin",
    shouldNotify,
    title:
      args.status.status === "disconnected"
        ? "LinkedIn account disconnected"
        : args.status.status === "restricted"
          ? "LinkedIn account restricted"
          : args.status.status === "action_required"
            ? "LinkedIn account needs attention"
            : "Reconnect LinkedIn account",
    message:
      args.status.status === "disconnected"
        ? "Your LinkedIn account disconnected unexpectedly. Reconnect to restore messaging access."
        : args.status.status === "restricted"
          ? "This LinkedIn account is currently restricted. Reconnect or review the account status."
          : args.status.status === "action_required"
            ? "LinkedIn needs additional permissions or account action before messaging can continue."
            : "Reconnect LinkedIn to restore messaging access.",
  });
}

async function getCurrentUserId(ctx: any): Promise<Id<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("Not authenticated");
  }

  const user = await ctx.runQuery(api.users.getUserByWorkosId, {
    workosUserId: identity.subject,
  });

  if (!user) {
    throw new Error("User not found");
  }

  return user._id as Id<"users">;
}

async function getCurrentUserIdOptional(ctx: any): Promise<Id<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    return null;
  }

  const user = await ctx.runQuery(api.users.getUserByWorkosId, {
    workosUserId: identity.subject,
  });

  return user ? (user._id as Id<"users">) : null;
}

function toMs(timestamp?: string | number | null) {
  if (typeof timestamp === "number") {
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  if (!timestamp) {
    return 0;
  }
  return parseIsoToTimestamp(timestamp) ?? 0;
}

function logLinkedInWriteTiming(
  action: string,
  startedAt: number,
  details?: Record<string, unknown>
) {
  logger.info("[linkedin/write]", {
    action,
    durationMs: Date.now() - startedAt,
    ...details,
  });
}

function getLinkedInProspectPostId(post: unknown): string | undefined {
  if (!post || typeof post !== "object") {
    return undefined;
  }

  const record = post as Record<string, unknown>;
  if (typeof record.id === "string" && record.id.trim().length > 0) {
    return record.id.trim();
  }
  if (typeof record.urn === "string" && record.urn.trim().length > 0) {
    return record.urn.trim();
  }
  if (typeof record.postID === "string" && record.postID.trim().length > 0) {
    return record.postID.trim();
  }
  if (record.raw && typeof record.raw === "object") {
    return getLinkedInProspectPostId(record.raw);
  }
  return undefined;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getStringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function getLinkedInPostCanReact(postData: unknown): boolean | undefined {
  if (!isObjectRecord(postData)) {
    return undefined;
  }

  const raw = isObjectRecord(postData.raw) ? postData.raw : postData;
  const permissions = isObjectRecord(raw.permissions) ? raw.permissions : null;
  const canReact = permissions?.can_react;
  return typeof canReact === "boolean" ? canReact : undefined;
}

function getLinkedInPostCanComment(postData: unknown): boolean | undefined {
  if (!isObjectRecord(postData)) {
    return undefined;
  }

  const raw = isObjectRecord(postData.raw) ? postData.raw : postData;
  const permissions = isObjectRecord(raw.permissions) ? raw.permissions : null;
  const canComment = permissions?.can_post_comments;
  return typeof canComment === "boolean" ? canComment : undefined;
}

function getLinkedInPostCanShare(postData: unknown): boolean | undefined {
  if (!isObjectRecord(postData)) {
    return undefined;
  }

  const raw = isObjectRecord(postData.raw) ? postData.raw : postData;
  const permissions = isObjectRecord(raw.permissions) ? raw.permissions : null;
  const canShare = permissions?.can_share;
  return typeof canShare === "boolean" ? canShare : undefined;
}

function getViewerProfileIdentifiers(account: any | null) {
  return new Set(
    [
      account?.providerId,
      account?.entityUrn,
      account?.objectUrn,
      account?.publicIdentifier,
      account?.username,
      normalizeLinkedInReadUrn(account?.providerId),
      normalizeLinkedInReadUrn(account?.entityUrn),
      normalizeLinkedInReadUrn(account?.objectUrn),
    ].filter(
      (value): value is string => typeof value === "string" && value.length > 0
    )
  );
}

function toUnifiedLinkedInPost(
  postData: unknown,
  fallbackPostId?: string,
  fallbackSocialId?: string
): UnifiedPost | null {
  const record = isObjectRecord(postData) ? postData : null;
  if (!record) {
    return null;
  }

  const post = record as unknown as UnifiedPost;
  if (post.platform === "linkedin" && typeof post.id === "string") {
    const normalizedPost = normalizeLinkedInPost(record, {
      fallbackId: fallbackPostId ?? post.id,
      fallbackUrl: post.url,
    });
    return {
      ...post,
      id: fallbackPostId ?? post.id,
      media: post.media ?? normalizedPost?.media,
      raw: isObjectRecord(post.raw)
        ? {
            ...post.raw,
            ...(fallbackSocialId ? { social_id: fallbackSocialId } : {}),
          }
        : post.raw,
    };
  }

  const raw = isObjectRecord(record.raw) ? record.raw : record;
  const metricsRecord = isObjectRecord(raw.engagements)
    ? raw.engagements
    : isObjectRecord(raw.metrics)
      ? raw.metrics
      : null;
  const authorRecord = isObjectRecord(raw.author) ? raw.author : null;
  const resolved = resolveLinkedInPostReference({
    explicitPostId: fallbackPostId,
    postData: record,
  });
  const normalizedPost = normalizeLinkedInPost(record, {
    fallbackId: resolved.resolvedPostId ?? fallbackPostId,
    fallbackUrl: resolved.permalink,
  });

  return {
    id: resolved.resolvedPostId ?? fallbackPostId ?? "",
    platform: "linkedin",
    url:
      getStringValue(record.url) ||
      getStringValue(raw.postURL) ||
      resolved.permalink,
    author: {
      id:
        getStringValue(authorRecord?.id) ||
        getStringValue(authorRecord?.urn) ||
        undefined,
      handle: getStringValue(authorRecord?.public_identifier),
      name: getStringValue(authorRecord?.name) || "LinkedIn user",
      avatarUrl:
        getStringValue(authorRecord?.profile_picture_url) ||
        getStringValue(authorRecord?.profilePictureURL),
      profileUrl:
        getStringValue(authorRecord?.profile_url) ||
        getStringValue(authorRecord?.url),
      headline: getStringValue(authorRecord?.headline),
      type:
        typeof authorRecord?.is_company === "boolean" && authorRecord.is_company
          ? "COMPANY"
          : getStringValue(authorRecord?.type),
    },
    text:
      getStringValue(record.text) ||
      getStringValue(raw.text) ||
      getStringValue((raw as Record<string, unknown>).comment) ||
      "",
    createdAt:
      typeof record.createdAt === "number"
        ? record.createdAt
        : typeof raw.date === "string"
          ? Date.parse(raw.date)
          : typeof raw.parsed_datetime === "string"
            ? Date.parse(raw.parsed_datetime)
            : typeof raw.createdAt === "number"
              ? raw.createdAt
              : typeof raw.postedAt === "object" &&
                  raw.postedAt &&
                  typeof (raw.postedAt as Record<string, unknown>).timestamp ===
                    "number"
                ? ((raw.postedAt as Record<string, unknown>)
                    .timestamp as number)
                : getCurrentUTCTimestamp(),
    metrics: {
      reactions:
        typeof metricsRecord?.totalReactions === "number"
          ? (metricsRecord.totalReactions as number)
          : typeof raw.reaction_counter === "number"
            ? (raw.reaction_counter as number)
            : undefined,
      comments:
        typeof metricsRecord?.commentsCount === "number"
          ? (metricsRecord.commentsCount as number)
          : typeof raw.comment_counter === "number"
            ? (raw.comment_counter as number)
            : undefined,
      reposts:
        typeof metricsRecord?.repostsCount === "number"
          ? (metricsRecord.repostsCount as number)
          : typeof raw.repost_counter === "number"
            ? (raw.repost_counter as number)
            : undefined,
    },
    media: normalizedPost?.media,
    raw: {
      ...raw,
      ...(fallbackSocialId ? { social_id: fallbackSocialId } : {}),
    },
  };
}

function buildThreadEligibility(args: {
  enabled: boolean;
  reasonCode: LinkedInPostThreadContext["eligibility"]["reasonCode"];
  reasonLabel: string;
}): LinkedInPostThreadContext["eligibility"] {
  return {
    enabled: args.enabled,
    reasonCode: args.reasonCode,
    reasonLabel: args.reasonLabel,
  };
}

function normalizeLinkedInUnipileComment(args: {
  comment: LinkedInUnipileComment;
  viewerIds: Set<string>;
}): LinkedInPostComment | null {
  const id = getStringValue(args.comment.id);
  const postId = getStringValue(args.comment.post_id);
  if (!id || !postId) {
    return null;
  }

  const authorId = getStringValue(args.comment.author_details?.id);
  const authorName =
    getStringValue(args.comment.author) ||
    getStringValue(authorId) ||
    "LinkedIn user";

  return {
    id,
    postId,
    threadId: getStringValue(args.comment.thread_id),
    text: getStringValue(args.comment.text) || "",
    createdAt: getStringValue(args.comment.date),
    reactionCount:
      typeof args.comment.reaction_counter === "number"
        ? args.comment.reaction_counter
        : 0,
    replyCount:
      typeof args.comment.reply_counter === "number"
        ? args.comment.reply_counter
        : 0,
    viewerReacted: getStringValue(args.comment.user_reacted),
    author: {
      id: authorId,
      name: authorName,
      headline: getStringValue(args.comment.author_details?.headline),
      profileUrl: getStringValue(args.comment.author_details?.profile_url),
      avatarUrl: getStringValue(
        args.comment.author_details?.profile_picture_url
      ),
      networkDistance:
        args.comment.author_details?.network_distance ?? undefined,
      isViewer:
        (authorId && args.viewerIds.has(authorId)) ||
        args.viewerIds.has(authorName),
    },
    canReply: true,
    canReact: true,
    source: "unipile",
  };
}

function normalizeLinkdApiComment(args: {
  comment: Record<string, unknown>;
  resolvedPostId: string;
  viewerIds: Set<string>;
}): LinkedInPostComment | null {
  const authorRecord = isObjectRecord(args.comment.author)
    ? args.comment.author
    : null;
  const commentId =
    getStringValue(args.comment.id) ||
    getStringValue(args.comment.permalink) ||
    getStringValue(args.comment.url);
  if (!commentId) {
    return null;
  }

  const authorId =
    getStringValue(authorRecord?.id) ||
    getStringValue(authorRecord?.urn) ||
    undefined;
  const authorName = getStringValue(authorRecord?.name) || "LinkedIn user";

  const engagementsRecord = isObjectRecord(args.comment.engagements)
    ? args.comment.engagements
    : null;

  return {
    id: commentId,
    postId: args.resolvedPostId,
    text:
      getStringValue(args.comment.comment) ||
      getStringValue(args.comment.text) ||
      "",
    createdAt:
      typeof args.comment.createdAt === "number"
        ? new Date(args.comment.createdAt).toISOString()
        : undefined,
    edited:
      typeof args.comment.edited === "boolean"
        ? args.comment.edited
        : undefined,
    reactionCount:
      typeof engagementsRecord?.totalReactions === "number"
        ? (engagementsRecord.totalReactions as number)
        : 0,
    replyCount:
      typeof engagementsRecord?.commentsCount === "number"
        ? (engagementsRecord.commentsCount as number)
        : 0,
    author: {
      id: authorId,
      name: authorName,
      headline: getStringValue(authorRecord?.headline),
      profileUrl: getStringValue(authorRecord?.url),
      avatarUrl: getStringValue(authorRecord?.profilePictureURL),
      isViewer:
        (authorId && args.viewerIds.has(authorId)) ||
        args.viewerIds.has(authorName),
    },
    canReply: false,
    canReact: false,
    source: "linkdapi",
    permalink: getStringValue(args.comment.permalink),
  };
}

function normalizeLinkedInCommentPage(args: {
  items: LinkedInPostComment[];
  cursor: string | null;
  totalItems?: number | null;
  sort: LinkedInCommentSort;
  source: LinkedInCommentPage["source"];
}): LinkedInCommentPage {
  return {
    items: args.items,
    cursor: args.cursor,
    totalItems: args.totalItems,
    sort: args.sort,
    source: args.source,
  };
}

function getLinkedInProspectLabel(prospect: {
  displayName?: unknown;
  screenName?: unknown;
  name?: unknown;
}): string | undefined {
  if (typeof prospect.displayName === "string" && prospect.displayName.trim()) {
    return prospect.displayName.trim();
  }
  if (typeof prospect.screenName === "string" && prospect.screenName.trim()) {
    return prospect.screenName.trim();
  }
  const legacyName = (prospect as { name?: unknown }).name;
  return typeof legacyName === "string" && legacyName.trim()
    ? legacyName.trim()
    : undefined;
}

function findSourceLinkedInPostInProspect(
  prospect: any | null,
  targetPostId?: string
) {
  if (!prospect) {
    return undefined;
  }

  const candidatePosts: unknown[] = [];
  if (prospect.data) {
    candidatePosts.push(prospect.data);
  }
  if (Array.isArray(prospect.evidencePosts)) {
    candidatePosts.push(...prospect.evidencePosts);
  }

  if (!targetPostId) {
    return candidatePosts[0];
  }

  return candidatePosts.find((post) => {
    return getLinkedInProspectPostId(post) === targetPostId;
  });
}

async function resolveLinkedInThreadContext(
  ctx: any,
  threadId: string
): Promise<LinkedInThreadContext> {
  const thread = await ctx.runQuery(components.agent.threads.getThread, {
    threadId,
  });
  const userId = thread?.userId as Id<"users"> | undefined;
  if (!userId) {
    throw new Error("User not found for thread");
  }

  const threadProspectContext = await ctx.runQuery(
    internal.prospectThreads.getThreadProspectContext,
    { threadId }
  );
  const threadWorkspaceContext = await ctx.runQuery(
    internal.workspaceThreads.getThreadWorkspaceContext,
    { threadId }
  );

  const prospectId = threadProspectContext?.prospectId;
  const workspaceId =
    threadProspectContext?.workspaceId ?? threadWorkspaceContext?.workspaceId;
  const prospect = prospectId
    ? await ctx.runQuery(internal.prospects.getProspectInternal, { prospectId })
    : null;

  return {
    userId,
    threadId,
    prospectId,
    workspaceId,
    prospect,
  };
}

function normalizeLinkedInStatus(args: {
  remoteAccount?: LinkedInUnipileAccount | null;
  failureClassification?: string;
}) {
  if (!args.remoteAccount) {
    return "disconnected" as const;
  }

  if (args.failureClassification === "reauth_required") {
    return "reconnect_required" as const;
  }
  if (args.failureClassification === "action_required") {
    return "action_required" as const;
  }
  if (args.failureClassification === "feature_not_subscribed") {
    return "restricted" as const;
  }

  const statuses = new Set(
    (args.remoteAccount.sources ?? []).map((source) => source.status)
  );
  if (statuses.has("CONNECTING")) {
    return "connecting" as const;
  }
  if (statuses.has("CREDENTIALS")) {
    return "reconnect_required" as const;
  }
  if (statuses.has("PERMISSIONS")) {
    return "action_required" as const;
  }
  if (statuses.has("ERROR") || statuses.has("STOPPED")) {
    return "restricted" as const;
  }
  return "connected" as const;
}

async function attachLinkedInStyleSyncIssue(
  ctx: any,
  args: { userId: Id<"users">; status: LinkedInConnectionStatus }
): Promise<LinkedInConnectionStatus> {
  if (args.status.status !== "connected") {
    return args.status;
  }

  const storedAccount = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId: args.userId }
  );
  const sourceVersion =
    typeof storedAccount?.styleSourceVersion === "number"
      ? storedAccount.styleSourceVersion
      : undefined;
  const sourceExternalUserId =
    typeof storedAccount?.providerId === "string"
      ? storedAccount.providerId
      : typeof storedAccount?.accountId === "string"
        ? storedAccount.accountId
        : undefined;
  const issue = await ctx.runQuery(
    internal.workspaceStyleProfiles.getLatestUserStyleSyncIssue,
    {
      userId: args.userId,
      platform: "linkedin",
      sourceVersion,
      sourceExternalUserId,
    }
  );

  if (!issue) {
    return args.status;
  }

  return {
    ...args.status,
    styleSyncIssue: {
      key: issue.key,
      lastError: issue.lastError,
      hasExistingStyle: issue.hasExistingStyle,
    },
  };
}

function isLinkedInAccountSnapshotStale(
  account: {
    lastSyncedAt?: number;
  } | null
) {
  if (!account || typeof account.lastSyncedAt !== "number") {
    return true;
  }

  return (
    getCurrentUTCTimestamp() - account.lastSyncedAt >= ACCOUNT_SYNC_STALE_MS
  );
}

async function scheduleLinkedInAccountRefreshIfStale(
  ctx: any,
  args: {
    userId: Id<"users">;
    storedAccount: LinkedInStoredAccount | null;
  }
) {
  const { storedAccount } = args;
  if (!storedAccount || storedAccount.status !== "connected") {
    return false;
  }

  if (!isLinkedInAccountSnapshotStale(storedAccount)) {
    return false;
  }

  const now = Date.now();
  if (
    typeof storedAccount.lastSyncAttemptAt === "number" &&
    now - storedAccount.lastSyncAttemptAt < ACCOUNT_BACKGROUND_SYNC_COOLDOWN_MS
  ) {
    return false;
  }

  await ctx.runMutation(internalLinkedInStore.patchLinkedInAccountInternal, {
    userId: args.userId,
    patch: {
      lastSyncAttemptAt: now,
      updatedAt: now,
    },
  });
  await ctx.scheduler.runAfter(
    0,
    internalLinkedInApi.refreshLinkedInAccountBackgroundInternal,
    {
      userId: args.userId,
    }
  );
  return true;
}

async function selectRemoteAccountForUser(
  ctx: any,
  userId: Id<"users">,
  remoteAccounts: LinkedInUnipileAccount[],
  storedAccount: any | null
) {
  if (storedAccount?.accountId) {
    const existingRemote = remoteAccounts.find(
      (account) => account.id === storedAccount.accountId
    );
    if (existingRemote) {
      return existingRemote;
    }
  }

  const sorted = [...remoteAccounts].sort(
    (left, right) => toMs(right.created_at) - toMs(left.created_at)
  );

  for (const remoteAccount of sorted) {
    const claimed = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountByAccountIdInternal,
      {
        accountId: remoteAccount.id,
      }
    );
    if (!claimed || claimed.userId === userId) {
      return remoteAccount;
    }
  }

  // Every remote account belongs to another local user. Never fall back to an
  // arbitrary account: doing so would cross-wire a user's LinkedIn history.
  return null;
}

function getLinkedInDisplayName(profile?: LinkedInOwnProfile | null) {
  const parts = [profile?.first_name, profile?.last_name]
    .filter(
      (value): value is string =>
        typeof value === "string" && value.trim().length > 0
    )
    .map((value) => value.trim());
  return parts.length > 0 ? parts.join(" ") : undefined;
}

async function persistLinkedInAccountSnapshot(
  ctx: any,
  args: {
    userId: Id<"users">;
    remoteAccount: LinkedInUnipileAccount;
    ownProfile?: LinkedInOwnProfile | null;
    failureClassification?: string;
    failureMessage?: string;
  }
) {
  const existing = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId: args.userId }
  );
  const status = normalizeLinkedInStatus(args);
  const profile = args.ownProfile;
  const now = Date.now();
  const sourceExternalUserId =
    profile?.provider_id ??
    args.remoteAccount.connection_params?.im?.id ??
    args.remoteAccount.id;
  const styleSourceKey = buildStyleSourceKey("linkedin", sourceExternalUserId);
  const styleSourceVersion = getNextStyleSourceVersion({
    previousAccount: existing,
    nextSourceKey: styleSourceKey,
    now,
  });
  const styleSourceSwitchedAt =
    existing?.styleSourceVersion === styleSourceVersion
      ? existing?.styleSourceSwitchedAt
      : now;
  const organizations = [
    ...(profile?.organizations ?? []).map((organization) => ({
      id: organization.id,
      name: organization.name,
      organizationId: organization.id,
      mailboxId: organization.mailbox_id,
      messagingEnabled: true,
    })),
    ...((args.remoteAccount.connection_params?.im?.organizations ?? []).map(
      (organization) => ({
        id: organization.organization_urn,
        name: organization.name,
        organizationId: organization.organization_urn,
        mailboxId: organization.mailbox_urn,
        messagingEnabled: organization.messaging_enabled,
      })
    ) ?? []),
  ];

  await ctx.runMutation(internalLinkedInStore.upsertLinkedInAccountInternal, {
    userId: args.userId,
    accountId: args.remoteAccount.id,
    styleSourceKey,
    styleSourceVersion,
    styleSourceSwitchedAt,
    status,
    publicIdentifier:
      profile?.public_identifier ??
      args.remoteAccount.connection_params?.im?.publicIdentifier,
    username:
      profile?.public_identifier ??
      args.remoteAccount.connection_params?.im?.username,
    providerId:
      profile?.provider_id ?? args.remoteAccount.connection_params?.im?.id,
    entityUrn: profile?.entity_urn,
    objectUrn: profile?.object_urn,
    displayName: getLinkedInDisplayName(profile) ?? args.remoteAccount.name,
    headline: profile?.headline,
    location: profile?.location,
    email: profile?.email,
    profileImageUrl: profile?.profile_picture_url ?? undefined,
    publicProfileUrl: profile?.public_profile_url,
    premium: profile?.premium,
    openProfile: profile?.open_profile,
    sourceStatuses: args.remoteAccount.sources?.map((source) => ({
      id: source.id,
      status: source.status,
    })),
    organizationMailboxes: organizations,
    premiumFeatures: args.remoteAccount.connection_params?.im?.premiumFeatures,
    recruiterState: profile?.recruiter ?? undefined,
    salesNavigatorState: profile?.sales_navigator ?? undefined,
    lastSyncedAt: now,
    lastSyncAttemptAt: now,
    lastSyncError: args.failureMessage,
    now,
  });
}

function getProspectLinkedInIdentity(prospect: any) {
  const socialLinkedIn =
    prospect?.socialProfiles?.linkedin &&
    typeof prospect.socialProfiles.linkedin === "object"
      ? (prospect.socialProfiles.linkedin as Record<string, unknown>)
      : null;
  const author =
    prospect?.data?.author && typeof prospect.data.author === "object"
      ? (prospect.data.author as Record<string, unknown>)
      : null;
  const profileUrl =
    (typeof socialLinkedIn?.url === "string" && socialLinkedIn.url) ||
    (typeof author?.url === "string" && author.url) ||
    undefined;
  const username =
    (typeof socialLinkedIn?.username === "string" && socialLinkedIn.username) ||
    (profileUrl ? extractLinkedInUsername(profileUrl) : undefined);
  const providerId =
    (typeof prospect?.linkedinUserUrn === "string" &&
      prospect.linkedinUserUrn) ||
    (typeof socialLinkedIn?.urn === "string" && socialLinkedIn.urn) ||
    (typeof author?.urn === "string" && author.urn) ||
    undefined;

  const entityType = isLinkedInCompanyIdentity({
    providerId,
    profileUrl,
    prospectType:
      typeof prospect?.prospectType === "string"
        ? prospect.prospectType
        : undefined,
    authorType: typeof author?.type === "string" ? author.type : undefined,
  })
    ? ("company" as const)
    : ("person" as const);

  return {
    entityType,
    displayName:
      (typeof prospect?.displayName === "string" && prospect.displayName) ||
      (typeof author?.name === "string" && author.name) ||
      (entityType === "company" ? "LinkedIn company" : "LinkedIn user"),
    title:
      (typeof prospect?.title === "string" && prospect.title) ||
      (typeof author?.headline === "string" && author.headline) ||
      undefined,
    avatarUrl:
      (typeof prospect?.avatarUrl === "string" && prospect.avatarUrl) ||
      extractAvatarUrl(prospect?.data),
    profileUrl,
    username,
    providerId,
  };
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function toOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function addUniqueLinkedInIdentifier(values: string[], value?: string | null) {
  const identifier = toOptionalString(value);
  if (!identifier || values.includes(identifier)) {
    return;
  }
  values.push(identifier);
}

function getLinkedInUserLookupIdentifiers(args: {
  username?: string;
  providerId?: string;
}) {
  const identifiers: string[] = [];
  addUniqueLinkedInIdentifier(identifiers, args.username);
  addUniqueLinkedInIdentifier(
    identifiers,
    normalizeLinkedInReadUrn(args.providerId)
  );
  addUniqueLinkedInIdentifier(identifiers, args.providerId);
  return identifiers;
}

async function getLinkedInUserProfileWithFallback(args: {
  accountId: string;
  identifiers: string[];
  sections?: string[];
}) {
  for (const identifier of args.identifiers) {
    try {
      const liveProfile = await getLinkedInUserProfile({
        accountId: args.accountId,
        identifier,
        sections: args.sections,
      });
      if (liveProfile) {
        return liveProfile;
      }
    } catch (error) {
      const failure = getLinkedInFailure(error);
      // A lookup identifier can legitimately miss or be rejected (for example a
      // stale vanity username); try the remaining provider identifiers. Real provider
      // failures (auth, rate limit, network) must reach the caller so they are
      // not mistaken for an unknown relationship.
      if (
        failure.classification === "target_not_found" ||
        failure.classification === "unprocessable"
      ) {
        continue;
      }
      throw error;
    }
  }
  return null;
}

async function requestLinkdApi<T>(
  ctx: ActionCtx,
  path: string,
  query: Record<string, string | undefined>
): Promise<T | null> {
  try {
    return await requestLinkdApiData<T>(ctx, {
      path,
      query,
      consumer: `linkedin.panel:${path}:${Object.values(query).find(Boolean) ?? "unknown"}`,
    });
  } catch {
    return null;
  }
}

type LinkdApiProfileOverview = {
  followerCount?: number;
  connectionsCount?: number;
  backgroundImageURL?: string;
  fullName?: string;
  publicIdentifier?: string;
  headline?: string;
  location?: {
    fullLocation?: string;
  };
  premium?: boolean;
  creator?: boolean;
};

type LinkdApiFeaturedPost = {
  url?: string;
  imageUrl?: string;
  type?: string;
  title?: string;
  text?: string;
};

function normalizeEducationEntry(
  entry: unknown
): LinkedInProfileData["education"][number] | null {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  const record = entry as Record<string, unknown>;
  const school =
    toOptionalString(record.schoolName) ??
    toOptionalString(record.school) ??
    toOptionalString(record.name);
  if (!school) {
    return null;
  }

  const startYear =
    toOptionalNumber(record.startYear) ??
    toOptionalNumber(
      (record.start as Record<string, unknown> | undefined)?.year
    );
  const endYear =
    toOptionalNumber(record.endYear) ??
    toOptionalNumber((record.end as Record<string, unknown> | undefined)?.year);

  return {
    school,
    schoolLogo:
      toOptionalString(record.schoolLogo) ??
      toOptionalString(record.logoUrl) ??
      toOptionalString(record.logo),
    degree: toOptionalString(record.degree),
    fieldOfStudy:
      toOptionalString(record.fieldOfStudy) ?? toOptionalString(record.field),
    start: startYear ? { year: startYear } : undefined,
    end: endYear ? { year: endYear } : undefined,
  };
}

function mergeLinkedInActivityActor(
  activity: UnifiedPostActivity,
  fallbackActor?: UnifiedAuthor
): UnifiedPostActivity {
  return {
    ...activity,
    actor: {
      ...fallbackActor,
      ...activity.actor,
    },
  };
}

function toUnifiedLinkedInProfilePost(
  post: LinkedInProfilePost,
  fallbackActivityActor?: UnifiedAuthor
): UnifiedPost {
  const normalized = normalizeLinkedInPost(post);
  if (!normalized) {
    throw new Error(`Unable to normalize LinkedIn profile post ${post.urn}`);
  }

  const resharedPost = getLinkedInResharedPost(post);
  if (resharedPost && normalized.text.trim().length === 0) {
    const activity = normalized.activity ?? {
      type: "repost" as const,
      actor: normalized.author,
    };
    return {
      ...resharedPost,
      activity: mergeLinkedInActivityActor(activity, fallbackActivityActor),
    };
  }

  return {
    ...normalized,
    activity: normalized.activity
      ? mergeLinkedInActivityActor(normalized.activity, fallbackActivityActor)
      : undefined,
  };
}

function toLinkedInActivityActor(identity: {
  displayName?: string;
  title?: string;
  headline?: string;
  avatarUrl?: string;
  profileUrl?: string;
  providerId?: string;
  username?: string;
  entityType?: "person" | "company";
}): UnifiedAuthor {
  return {
    id: identity.providerId,
    handle: identity.username,
    name: identity.displayName,
    avatarUrl: identity.avatarUrl,
    profileUrl: identity.profileUrl,
    headline: identity.headline ?? identity.title,
    type: identity.entityType === "company" ? "COMPANY" : "PERSON",
  };
}

function toLiveProfileConnectionStatus(
  liveProfile?: LinkedInUserProfile | null
): LinkedInProfileData["connectionStatus"] | undefined {
  if (!liveProfile) {
    return undefined;
  }

  if (liveProfile.is_relationship === true) {
    return "connected";
  }

  return liveProfile.invitation?.status === "PENDING"
    ? "pending"
    : "not_connected";
}

function buildLinkedInProfileData(args: {
  prospectIdentity: ReturnType<typeof getProspectLinkedInIdentity>;
  profile: LinkdApiLinkedInProfile;
  contactInfo?: LinkedInContactInfo;
  company?: LinkedInCompany;
  overview?: LinkdApiProfileOverview | null;
  featuredPosts?: LinkdApiFeaturedPost[];
  liveProfile?: LinkedInUserProfile | null;
  viewerConnectionStatus: LinkedInConnectionStatus;
  recentPosts: UnifiedPost[];
  recentPostsCursor?: string | null;
}): LinkedInProfileData {
  const positions = Array.isArray(args.profile.fullPositions)
    ? args.profile.fullPositions
    : Array.isArray(args.profile.position)
      ? args.profile.position
      : [];
  const currentPosition = positions.find((position) => !position.end?.year);
  const connectionStatus = toLiveProfileConnectionStatus(args.liveProfile);
  const backgroundImageUrl =
    toOptionalString(args.liveProfile?.background_picture_url) ??
    toOptionalString(args.overview?.backgroundImageURL) ??
    (Array.isArray((args.profile as any).backgroundImage)
      ? (
          (args.profile as any).backgroundImage as Array<
            Record<string, unknown>
          >
        )
          .map((item) => ({
            url: toOptionalString(item.url),
            width: toOptionalNumber(item.width) ?? 0,
          }))
          .filter((item): item is { url: string; width: number } =>
            Boolean(item.url)
          )
          .sort((left, right) => right.width - left.width)[0]?.url
      : undefined);

  return {
    entityType: "person",
    username:
      args.profile.username ||
      args.liveProfile?.public_identifier ||
      args.overview?.publicIdentifier ||
      args.prospectIdentity.username ||
      "linkedin-user",
    firstName: args.profile.firstName || "",
    lastName: args.profile.lastName || "",
    displayName:
      [args.profile.firstName, args.profile.lastName]
        .filter(Boolean)
        .join(" ") ||
      toOptionalString(args.overview?.fullName) ||
      args.prospectIdentity.displayName,
    headline:
      args.profile.headline ||
      toOptionalString(args.overview?.headline) ||
      toOptionalString(args.liveProfile?.headline) ||
      args.prospectIdentity.title ||
      "",
    summary:
      toOptionalString(args.liveProfile?.summary) ??
      toOptionalString(args.profile.summary),
    profilePictureUrl:
      toOptionalString(args.liveProfile?.profile_picture_url_large) ??
      toOptionalString(args.liveProfile?.profile_picture_url) ??
      toOptionalString(args.profile.profilePicture) ??
      args.prospectIdentity.avatarUrl,
    backgroundImageUrl,
    profileUrl:
      toOptionalString(args.liveProfile?.public_profile_url) ??
      args.prospectIdentity.profileUrl ??
      (args.profile.username
        ? `https://www.linkedin.com/in/${args.profile.username}`
        : undefined),
    urn: toOptionalString(args.profile.urn),
    isCreator:
      args.liveProfile?.is_creator ??
      args.overview?.creator ??
      args.profile.isCreator,
    isPremium:
      args.liveProfile?.is_premium ??
      args.overview?.premium ??
      args.profile.isPremium,
    location:
      toOptionalString(args.liveProfile?.location) ??
      toOptionalString(args.overview?.location?.fullLocation) ??
      toOptionalString(args.profile.geo?.full),
    followerCount:
      toOptionalNumber(args.liveProfile?.follower_count) ??
      toOptionalNumber(args.overview?.followerCount),
    connectionCount:
      toOptionalNumber(args.liveProfile?.connections_count) ??
      toOptionalNumber(args.overview?.connectionsCount),
    connectionStatus,
    relationshipStatusKnown: Boolean(args.liveProfile),
    viewerAccountConnected: args.viewerConnectionStatus.isConnected,
    viewerAccountStatus: args.viewerConnectionStatus.status,
    contact: args.contactInfo
      ? {
          emailAddress: args.contactInfo.emailAddress,
          websites: Array.isArray(args.contactInfo.websites)
            ? args.contactInfo.websites
            : [],
        }
      : undefined,
    positions: positions.map((position) => ({
      title: position.title,
      companyName: position.companyName,
      companyId:
        typeof position.companyId === "number"
          ? String(position.companyId)
          : undefined,
      companyLogo: toOptionalString(position.companyLogo),
      companyUrl: toOptionalString(position.companyURL),
      location: toOptionalString(position.location),
      description: toOptionalString(position.description),
      employmentType: toOptionalString(position.employmentType),
      start: position.start?.year
        ? {
            year: position.start.year,
            month: position.start.month || undefined,
          }
        : undefined,
      end: position.end?.year
        ? {
            year: position.end.year,
            month: position.end.month || undefined,
          }
        : undefined,
      isCurrent: !position.end?.year,
    })),
    education: Array.isArray(args.profile.educations)
      ? args.profile.educations
          .map((entry) => normalizeEducationEntry(entry))
          .filter(
            (
              entry
            ): entry is NonNullable<
              ReturnType<typeof normalizeEducationEntry>
            > => entry !== null
          )
      : [],
    skills: Array.isArray(args.profile.skills)
      ? args.profile.skills.map((skill) => ({
          name: skill.name,
          passedAssessment: skill.passedSkillAssessment,
        }))
      : [],
    languages: Array.isArray(args.profile.languages)
      ? args.profile.languages.map((language) => ({
          name: language.name,
          proficiency: language.proficiency,
        }))
      : [],
    featuredPosts: Array.isArray(args.featuredPosts)
      ? args.featuredPosts
          .map((item) => ({
            url: toOptionalString(item.url) ?? "",
            text: toOptionalString(item.text),
            title: toOptionalString(item.title),
            imageUrl: toOptionalString(item.imageUrl),
            type: toOptionalString(item.type),
          }))
          .filter((item) => item.url.length > 0)
      : undefined,
    currentCompany:
      args.company || currentPosition
        ? {
            name:
              args.company?.name ?? currentPosition?.companyName ?? "Company",
            description:
              toOptionalString(args.company?.description) ??
              toOptionalString(currentPosition?.description),
            website:
              toOptionalString(args.company?.website) ??
              toOptionalString(currentPosition?.companyURL),
            logoUrl:
              toOptionalString(args.company?.images?.logo) ??
              toOptionalString(currentPosition?.companyLogo),
            staffCount: toOptionalNumber(args.company?.staffCount),
            industry:
              Array.isArray(args.company?.industriesV2) &&
              args.company.industriesV2.length > 0
                ? args.company.industriesV2[0]
                : toOptionalString(currentPosition?.companyIndustry),
            headquarter: toOptionalString(args.company?.headquarter?.city),
            specialities: Array.isArray(args.company?.specialities)
              ? args.company.specialities
              : undefined,
            founded: toOptionalNumber(args.company?.founded?.year),
          }
        : undefined,
    recentPosts: args.recentPosts,
    recentPostsCursor: args.recentPostsCursor ?? null,
  };
}

function buildLinkedInCompanyProfileData(args: {
  company: LinkedInCompany;
  identity: LinkedInProfileIdentity;
  viewerConnectionStatus: LinkedInConnectionStatus;
}): LinkedInProfileData {
  const company = args.company;
  const industry = Array.isArray(company.industriesV2)
    ? company.industriesV2[0]
    : undefined;

  return {
    entityType: "company",
    username: company.universalName || args.identity.username || company.id,
    firstName: company.name,
    lastName: "",
    displayName:
      company.name || args.identity.displayName || "LinkedIn company",
    headline: industry || args.identity.headline || "Company",
    summary: toOptionalString(company.description),
    profilePictureUrl:
      toOptionalString(company.images?.logo) ?? args.identity.avatarUrl,
    backgroundImageUrl: toOptionalString(company.images?.cover),
    profileUrl:
      toOptionalString(company.linkedinUrl) ?? args.identity.profileUrl,
    urn: company.id,
    followerCount: toOptionalNumber(company.followerCount),
    relationshipStatusKnown: false,
    viewerAccountConnected: args.viewerConnectionStatus.isConnected,
    viewerAccountStatus: args.viewerConnectionStatus.status,
    positions: [],
    education: [],
    skills: [],
    currentCompany: {
      name: company.name || args.identity.displayName || "LinkedIn company",
      description: toOptionalString(company.description),
      website: toOptionalString(company.website),
      logoUrl: toOptionalString(company.images?.logo),
      staffCount: toOptionalNumber(company.staffCount),
      industry,
      headquarter: toOptionalString(company.headquarter?.city),
      specialities: Array.isArray(company.specialities)
        ? company.specialities
        : undefined,
      founded: toOptionalNumber(company.founded?.year),
    },
    recentPosts: [],
    recentPostsCursor: null,
  };
}

type LinkedInConversationHistoryPage = {
  messages: LinkedInConversationMessage[];
  history: ConversationHistoryPageMetadata;
  oldestLoadedAt?: number;
};

async function loadLinkedInConversationHistoryPage(args: {
  chatId: string;
  cursor?: string;
  limit?: number;
  sinceMs?: number;
}): Promise<LinkedInConversationHistoryPage> {
  const page = await listLinkedInChatMessagesPage({
    chatId: args.chatId,
    cursor: args.cursor,
    limit: args.limit,
  });
  const normalized = normalizeUnipileConversationMessages(page.items).sort(
    (left, right) => toMs(left.createdAt) - toMs(right.createdAt)
  );
  const { items: messages, reachedSince } = applyConversationHistorySince(
    normalized,
    args.sinceMs
  );
  const history = buildConversationHistoryPageMetadata({
    providerCursor: getProviderPageCursor(page),
    reachedSince,
    platform: "linkedin",
  });
  const oldestLoadedAt = messages.reduce<number | undefined>(
    (oldest, message) => {
      const createdAtMs = toMs(message.createdAt);
      if (createdAtMs <= 0) {
        return oldest;
      }
      return typeof oldest === "number"
        ? Math.min(oldest, createdAtMs)
        : createdAtMs;
    },
    undefined
  );

  return { messages, history, oldestLoadedAt };
}

function toStoredMessages(messages: LinkedInConversationMessage[]) {
  return messages.map((message) => ({
    messageId: message.id,
    providerMessageId: message.providerMessageId,
    direction: message.direction,
    senderUserId: message.senderUserId,
    senderAttendeeId: message.senderAttendeeId,
    text: message.text,
    createdAt: message.createdAt,
    createdAtMs: toMs(message.createdAt),
    attachments: message.attachments,
    readAt: message.readAt ? toMs(message.readAt) : undefined,
    deliveredAt: message.deliveredAt ? toMs(message.deliveredAt) : undefined,
    quotedMessageId: message.quotedMessageId,
    quotedMessage: message.quotedMessage,
    sharedPost: message.sharedPost,
    reactions: message.reactions,
    editedAt: message.editedAt ? toMs(message.editedAt) : undefined,
    deletedAt: message.deletedAt ? toMs(message.deletedAt) : undefined,
    seenBy: message.seenBy?.map((receipt) => ({
      userId: receipt.userId,
      attendeeId: receipt.attendeeId,
      senderName: receipt.senderName,
      seenAt: receipt.seenAt ? toMs(receipt.seenAt) : undefined,
    })),
    sourceEventType: message.sourceEventType as
      | "dm.sent"
      | "dm.received"
      | "dm.read"
      | "chat.sent"
      | "chat.received"
      | "chat.conversation_join"
      | "message_received"
      | "message_sent"
      | "message_read"
      | "message_reaction"
      | "message_edited"
      | "message_deleted"
      | "message_delivered"
      | "new_relation"
      | undefined,
    eventMetadata: message.eventMetadata,
    messageType: message.messageType,
    isEvent: message.isEvent,
  }));
}

function toCachedMessages(snapshot: any): LinkedInConversationMessage[] {
  const messages = Array.isArray(snapshot?.messages) ? snapshot.messages : [];
  return messages.map((message: any) => ({
    id: message.messageId,
    providerMessageId: message.providerMessageId,
    conversationId: message.conversationId,
    senderUserId: message.senderUserId,
    senderAttendeeId: message.senderAttendeeId,
    text: message.text ?? "",
    createdAt: message.createdAt,
    direction: message.direction,
    attachments: message.attachments,
    readAt:
      typeof message.readAt === "number"
        ? new Date(message.readAt).toISOString()
        : undefined,
    deliveredAt:
      typeof message.deliveredAt === "number"
        ? new Date(message.deliveredAt).toISOString()
        : undefined,
    quotedMessageId: message.quotedMessageId,
    quotedMessage: message.quotedMessage,
    sharedPost: message.sharedPost,
    reactions: message.reactions,
    editedAt:
      typeof message.editedAt === "number"
        ? new Date(message.editedAt).toISOString()
        : undefined,
    deletedAt:
      typeof message.deletedAt === "number"
        ? new Date(message.deletedAt).toISOString()
        : undefined,
    seenBy: Array.isArray(message.seenBy)
      ? message.seenBy.map((receipt: any) => ({
          userId: receipt.userId,
          attendeeId: receipt.attendeeId,
          senderName: receipt.senderName,
          seenAt:
            typeof receipt.seenAt === "number"
              ? new Date(receipt.seenAt).toISOString()
              : undefined,
        }))
      : undefined,
    sourceEventType: message.sourceEventType,
    eventMetadata: message.eventMetadata,
    messageType: message.messageType,
    isEvent: message.isEvent,
  }));
}

function getWebhookParticipantName(
  payload: unknown,
  participantProviderId?: string
): string | undefined {
  const sender = getNestedRecord(payload, "sender");
  const senderProviderId = getWebhookString(
    sender,
    "attendee_provider_id",
    "provider_id",
    "id"
  );
  if (!participantProviderId || senderProviderId === participantProviderId) {
    const senderName = getWebhookString(sender, "name", "attendee_name");
    if (senderName) {
      return senderName;
    }
  }

  const attendees = getWebhookArray(payload, "attendees");
  for (const attendee of attendees) {
    const attendeeProviderId = getWebhookString(
      attendee,
      "attendee_provider_id",
      "provider_id",
      "id"
    );
    if (participantProviderId && attendeeProviderId !== participantProviderId) {
      continue;
    }
    const name = getWebhookString(attendee, "name", "attendee_name");
    if (name) {
      return name;
    }
  }

  return participantProviderId
    ? undefined
    : getWebhookString(payload, "attendee_name");
}

function getWebhookParticipantAvatarUrl(
  payload: unknown,
  participantProviderId?: string
): string | undefined {
  const sender = getNestedRecord(payload, "sender");
  const senderProviderId = getWebhookString(
    sender,
    "attendee_provider_id",
    "provider_id",
    "id"
  );
  if (!participantProviderId || senderProviderId === participantProviderId) {
    const senderAvatar = getWebhookString(sender, "picture_url");
    if (senderAvatar) {
      return senderAvatar;
    }
  }

  for (const attendee of getWebhookArray(payload, "attendees")) {
    const attendeeProviderId = getWebhookString(
      attendee,
      "attendee_provider_id",
      "provider_id",
      "id"
    );
    if (participantProviderId && attendeeProviderId !== participantProviderId) {
      continue;
    }
    const avatar = getWebhookString(attendee, "picture_url");
    if (avatar) {
      return avatar;
    }
  }

  return undefined;
}

function getWebhookParticipantProfileUrl(
  payload: unknown,
  participantProviderId?: string
): string | undefined {
  const sender = getNestedRecord(payload, "sender");
  const senderProviderId = getWebhookString(
    sender,
    "attendee_provider_id",
    "provider_id",
    "id"
  );
  if (!participantProviderId || senderProviderId === participantProviderId) {
    const senderProfileUrl = getWebhookString(sender, "profile_url");
    if (senderProfileUrl) {
      return senderProfileUrl;
    }
  }

  for (const attendee of getWebhookArray(payload, "attendees")) {
    const attendeeProviderId = getWebhookString(
      attendee,
      "attendee_provider_id",
      "provider_id",
      "id"
    );
    if (participantProviderId && attendeeProviderId !== participantProviderId) {
      continue;
    }
    const profileUrl = getWebhookString(attendee, "profile_url");
    if (profileUrl) {
      return profileUrl;
    }
  }

  return undefined;
}

async function persistConversationSnapshot(
  ctx: any,
  args: {
    userId: Id<"users">;
    prospect: any;
    accountId: string;
    chat?: UnipileChat | null;
    prospectIdentity: ReturnType<typeof getProspectLinkedInIdentity>;
    eligibility: LinkedInConversationEligibility;
    messages: LinkedInConversationMessage[];
    warningCode?: LinkedInPanelWarningCode;
    warningMessage?: string;
    history?: ConversationHistoryPageMetadata;
    historyOldestLoadedAt?: number;
  }
) {
  const chat = args.chat;
  const conversationId = chat?.id ?? args.eligibility.conversationId;
  if (!conversationId) {
    return;
  }

  await ctx.runMutation(
    internal.platformConversations.upsertConversationSnapshotInternal,
    {
      userId: args.userId,
      workspaceId: args.prospect.workspaceId,
      prospectId: args.prospect._id,
      platform: "linkedin",
      conversationId,
      accountId: args.accountId,
      sourceId: chat?.provider_id,
      participantUserId: undefined,
      participantAttendeeId: undefined,
      participantProviderId:
        chat?.attendee_provider_id ?? args.prospectIdentity.providerId,
      participantUsername: args.prospectIdentity.username,
      participantName: args.prospectIdentity.displayName,
      participantHeadline: args.prospectIdentity.title,
      participantAvatarUrl: args.prospectIdentity.avatarUrl,
      participantProfileUrl: args.prospectIdentity.profileUrl,
      participantVerified: undefined,
      eligibilityEnabled: args.eligibility.enabled,
      eligibilityReasonCode: args.eligibility.reasonCode,
      eligibilityReasonLabel: args.eligibility.reasonLabel,
      disabledFeatures: chat?.disabledFeatures,
      readOnly:
        typeof chat?.read_only === "number" ? chat.read_only !== 0 : undefined,
      contentType: chat?.content_type,
      lastSyncedAt: getCurrentUTCTimestamp(),
      lastSyncAttemptAt: getCurrentUTCTimestamp(),
      lastSyncSuccessAt: getCurrentUTCTimestamp(),
      lastSyncErrorCode: args.warningCode,
      lastSyncErrorMessage: args.warningMessage,
      historyNextCursor: args.history?.nextCursor,
      historyHasMore: args.history?.hasMore,
      historyBoundary: args.history?.boundary,
      historyOldestLoadedAt: args.historyOldestLoadedAt,
      messages: toStoredMessages(args.messages),
    }
  );
}

function buildEligibility(args: {
  status: LinkedInConnectionStatus;
  providerId?: string;
  conversationId?: string;
  relationshipStatus?: LinkedInRelationshipStatus;
}): LinkedInConversationEligibility {
  if (!args.status.isConnected) {
    return {
      enabled: false,
      reasonCode:
        args.status.status === "action_required"
          ? "action_required"
          : args.status.status === "reconnect_required"
            ? "missing_connection"
            : args.status.status === "restricted"
              ? "restricted"
              : "missing_connection",
      reasonLabel:
        args.status.status === "action_required"
          ? "Complete the LinkedIn account action required in Connected accounts."
          : args.status.status === "restricted"
            ? "This LinkedIn account is currently restricted."
            : "Connect LinkedIn to message this prospect.",
      conversationId: args.conversationId,
    };
  }

  if (!args.providerId) {
    return {
      enabled: false,
      reasonCode: "unknown",
      reasonLabel:
        "This LinkedIn prospect is missing a stable profile identifier.",
      conversationId: args.conversationId,
    };
  }

  if (args.relationshipStatus !== undefined) {
    const access = evaluateLinkedInMessageAccess({
      relationshipStatus: args.relationshipStatus,
      hasExistingConversation: Boolean(args.conversationId),
    });
    if (!access.eligible) {
      return {
        enabled: false,
        reasonCode: access.reason === "unknown" ? "unknown" : "not_allowed",
        reasonLabel:
          access.reason === "pending"
            ? "A LinkedIn connection request is pending. Messaging becomes available after it is accepted."
            : access.reason === "not_connected"
              ? "Connect with this person on LinkedIn before sending a message."
              : "LinkedIn messaging eligibility could not be verified. Try again before sending.",
        conversationId: args.conversationId,
      };
    }
  }

  return {
    enabled: true,
    reasonCode: "eligible",
    reasonLabel: "Message available on LinkedIn.",
    conversationId: args.conversationId,
  };
}

function buildLinkedInPanelFailureWarning(
  failure: ReturnType<typeof getLinkedInFailure>
): LinkedInConversationPanelContext["warning"] {
  if (
    failure.classification !== "rate_limited" &&
    failure.classification !== "feature_not_subscribed" &&
    failure.classification !== "action_required" &&
    failure.classification !== "reauth_required"
  ) {
    return undefined;
  }
  return {
    code:
      failure.classification === "rate_limited"
        ? "rate_limited"
        : failure.classification === "feature_not_subscribed"
          ? "feature_not_subscribed"
          : failure.classification === "action_required"
            ? "action_required"
            : "credentials_required",
    message: failure.message,
  };
}

/**
 * Definitive "this account cannot message this person" result. Stays a
 * ConvexError so the UI shows the reason, and carries the outreach failure
 * class so connect-first recovery can react to it.
 */
class LinkedInMessageAccessError extends ConvexError<AppErrorPayload> {
  classification: "not_connected" | "unknown";
  /** The user's own connection request is still waiting to be accepted. */
  invitationPending: boolean;

  constructor(
    message: string,
    classification: LinkedInMessageAccessError["classification"],
    invitationPending: boolean
  ) {
    super({ code: "FORBIDDEN", message });
    this.classification = classification;
    this.invitationPending = invitationPending;
  }
}

/**
 * A cached conversation grants message access only to the prospect it belongs
 * to and through the LinkedIn account it was synced from. Rows without an
 * account id predate account tracking and stay usable.
 */
function getUsableCachedConversationId(
  conversation:
    | Pick<
        Doc<"platformConversations">,
        "conversationId" | "accountId" | "prospectId" | "platform"
      >
    | null
    | undefined,
  args: { accountId: string; prospectId: Id<"prospects"> }
): string | undefined {
  if (
    !conversation ||
    conversation.platform !== "linkedin" ||
    conversation.prospectId !== args.prospectId ||
    (conversation.accountId && conversation.accountId !== args.accountId)
  ) {
    return undefined;
  }
  return conversation.conversationId;
}

async function resolveLiveLinkedInMessageAccess(args: {
  accountId: string;
  prospectIdentity: ReturnType<typeof getProspectLinkedInIdentity>;
  conversationId?: string;
}): Promise<{
  relationshipStatus?: LinkedInRelationshipStatus;
  sentInvitationPending?: boolean;
}> {
  if (args.conversationId) {
    return {};
  }
  const identifiers = getLinkedInUserLookupIdentifiers(args.prospectIdentity);
  if (identifiers.length === 0) {
    return {};
  }
  const liveProfile = await getLinkedInUserProfileWithFallback({
    accountId: args.accountId,
    identifiers,
    sections: ["*_preview"],
  });
  const connectionStatus = toLiveProfileConnectionStatus(liveProfile);
  const relationshipStatus: LinkedInRelationshipStatus =
    connectionStatus === "connected" ||
    connectionStatus === "pending" ||
    connectionStatus === "not_connected"
      ? connectionStatus
      : "unknown";
  return {
    relationshipStatus,
    sentInvitationPending:
      relationshipStatus === "pending" &&
      liveProfile?.invitation?.type !== "RECEIVED",
  };
}

function buildBasePanelContext(args: {
  prospect: any;
  prospectIdentity: ReturnType<typeof getProspectLinkedInIdentity>;
  connectionStatus: LinkedInConnectionStatus;
  cachedSnapshot: any;
  draftText?: string;
  draftAttachments?: LinkedInConversationAttachmentSummary[];
  actionRequestId?: string;
}): LinkedInConversationPanelContext {
  return {
    platform: "linkedin",
    conversationId: args.cachedSnapshot?.conversation?.conversationId,
    accountId: args.cachedSnapshot?.conversation?.accountId,
    participantUserId: args.cachedSnapshot?.conversation?.participantUserId,
    participantAttendeeId:
      args.cachedSnapshot?.conversation?.participantAttendeeId,
    participantProviderId:
      args.cachedSnapshot?.conversation?.participantProviderId,
    participantUsername: args.cachedSnapshot?.conversation?.participantUsername,
    participantHeadline: args.cachedSnapshot?.conversation?.participantHeadline,
    prospect: {
      prospectId: String(args.prospect._id),
      displayName: args.prospectIdentity.displayName,
      title: args.prospectIdentity.title,
      avatarUrl: args.prospectIdentity.avatarUrl,
      profileUrl: args.prospectIdentity.profileUrl,
      username: args.prospectIdentity.username,
      urn: args.prospectIdentity.providerId,
    },
    eligibility:
      args.cachedSnapshot?.conversation?.eligibilityReasonCode &&
      typeof args.cachedSnapshot?.conversation?.eligibilityEnabled === "boolean"
        ? {
            enabled: args.cachedSnapshot.conversation.eligibilityEnabled,
            reasonCode: args.cachedSnapshot.conversation.eligibilityReasonCode,
            reasonLabel:
              args.cachedSnapshot.conversation.eligibilityReasonLabel ??
              "Messaging eligibility unavailable right now.",
            conversationId: args.cachedSnapshot.conversation.conversationId,
          }
        : buildEligibility({
            status: args.connectionStatus,
            providerId: args.prospectIdentity.providerId,
            conversationId: args.cachedSnapshot?.conversation?.conversationId,
          }),
    messages: toCachedMessages(args.cachedSnapshot),
    history: {
      nextCursor:
        args.cachedSnapshot?.conversation?.historyHasMore === true
          ? args.cachedSnapshot?.conversation?.historyNextCursor
          : undefined,
      hasMore: args.cachedSnapshot?.conversation?.historyHasMore === true,
      boundary: args.cachedSnapshot?.conversation?.historyBoundary,
    },
    disabledFeatures: args.cachedSnapshot?.conversation?.disabledFeatures,
    draftText: args.draftText,
    draftAttachments: args.draftAttachments,
    actionRequestId: args.actionRequestId,
    warning:
      args.cachedSnapshot?.conversation?.lastSyncErrorCode &&
      args.cachedSnapshot?.conversation?.lastSyncErrorMessage
        ? {
            code: args.cachedSnapshot.conversation.lastSyncErrorCode,
            message: args.cachedSnapshot.conversation.lastSyncErrorMessage,
          }
        : undefined,
  };
}

async function getOwnedLinkedInProspectForUser(
  ctx: any,
  userId: Id<"users">,
  prospectId: Id<"prospects">
): Promise<Doc<"prospects"> | null> {
  const prospect: Doc<"prospects"> | null = await ctx.runQuery(
    internal.prospects.getProspectInternal,
    {
      prospectId,
    }
  );
  if (
    !prospect ||
    prospect.userId !== userId ||
    prospect.platform !== "linkedin"
  ) {
    return null;
  }
  return prospect;
}

async function ensureUnipileWebhooks() {
  const requestUrl = `${process.env.CONVEX_SITE_URL?.trim()?.replace(/\/$/, "") ?? ""}${LINKEDIN_WEBHOOK_PATH}`;
  if (!requestUrl.startsWith("http")) {
    throw new Error(
      "CONVEX_SITE_URL is required to register Unipile webhooks."
    );
  }
  return requestUrl;
}

export const ensureUnipileWebhooksInternal = internalAction({
  args: {},
  handler: async (ctx) => {
    const requestUrl = await ensureUnipileWebhooks();
    const secret = process.env.UNIPILE_WEBHOOK_SECRET?.trim();

    const desired: Array<{
      source: "messaging" | "users" | "account_status";
      events: string[];
    }> = [
      {
        source: "messaging",
        events: [
          // Unipile v1 emits both inbound and outbound messages as
          // `message_received`; direction comes from account_info/sender.
          "message_received",
          "message_read",
          "message_reaction",
          "message_edited",
          "message_deleted",
          "message_delivered",
        ],
      },
      {
        source: "users",
        events: ["new_relation"],
      },
      {
        source: "account_status",
        events: [
          "creation_success",
          "creation_fail",
          "deleted",
          "reconnected",
          "sync_success",
          "stopped",
          "ok",
          "connecting",
          "error",
          "credentials",
          "permissions",
        ],
      },
    ];

    const remoteWebhooks = (await listUnipileWebhooks()).map((webhook) => ({
      id: webhook.id,
      source: webhook.source,
      requestUrl: webhook.request_url,
      enabled: webhook.enabled,
      events: webhook.events ?? [],
    }));

    for (const config of desired) {
      const existing = await ctx.runQuery(
        internalLinkedInStore.getUnipileWebhookBySourceInternal,
        {
          source: config.source,
        }
      );
      const plan = planUnipileWebhookReconciliation(remoteWebhooks, {
        source: config.source,
        events: config.events,
        requestUrl,
        storedWebhookId: existing?.webhookId,
      });

      const webhookId = plan.createReplacement
        ? (
            await createUnipileWebhook({
              source: config.source,
              events: config.events,
              requestUrl,
              secretHeader: secret,
            })
          ).webhook_id
        : plan.keepWebhookId;

      if (!webhookId) {
        throw new Error(
          `Unable to reconcile the ${config.source} Unipile webhook.`
        );
      }

      await ctx.runMutation(
        internalLinkedInStore.upsertUnipileWebhookInternal,
        {
          source: config.source,
          webhookId,
          requestUrl,
          enabled: true,
          events: config.events as any,
          updatedAt: getCurrentUTCTimestamp(),
          lastValidatedAt: getCurrentUTCTimestamp(),
        }
      );

      await Promise.all(
        plan.deleteWebhookIds.map((duplicateWebhookId) =>
          deleteUnipileWebhook(duplicateWebhookId)
        )
      );
    }

    return { success: true as const };
  },
});

async function syncLinkedInAccountForUser(
  ctx: any,
  userId: Id<"users">
): Promise<LinkedInConnectionStatus> {
  const storedAccount = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId }
  );

  try {
    const remoteAccounts = await listLinkedInAccounts();
    const remoteAccount = await selectRemoteAccountForUser(
      ctx,
      userId,
      remoteAccounts,
      storedAccount
    );

    if (!remoteAccount) {
      if (storedAccount) {
        await ctx.runMutation(
          internalLinkedInStore.deleteLinkedInAccountInternal,
          {
            userId,
          }
        );
      }
      return {
        isConnected: false,
        status: "disconnected",
      };
    }

    let ownProfile: LinkedInOwnProfile | null = null;
    let failureClassification: string | undefined;
    let failureMessage: string | undefined;

    try {
      ownProfile = await getLinkedInOwnProfile(remoteAccount.id);
    } catch (error) {
      const failure = getLinkedInFailure(error);
      failureClassification = failure.classification;
      failureMessage = failure.message;
    }

    await persistLinkedInAccountSnapshot(ctx, {
      userId,
      remoteAccount,
      ownProfile,
      failureClassification,
      failureMessage,
    });

    const refreshed = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );

    if (refreshed?.status === "connected") {
      await ctx.runAction(
        internalLinkedInApi.ensureUnipileWebhooksInternal,
        {}
      );
    }

    return toConnectionStatus(refreshed);
  } catch (error) {
    const failure = getLinkedInFailure(error);
    if (storedAccount) {
      await ctx.runMutation(
        internalLinkedInStore.patchLinkedInAccountInternal,
        {
          userId,
          patch: {
            status:
              failure.classification === "reauth_required"
                ? "reconnect_required"
                : failure.classification === "action_required"
                  ? "action_required"
                  : failure.classification === "feature_not_subscribed"
                    ? "restricted"
                    : storedAccount.status,
            lastSyncAttemptAt: getCurrentUTCTimestamp(),
            lastSyncError: failure.message,
            updatedAt: Date.now(),
          },
        }
      );
      const refreshed = await ctx.runQuery(
        internalLinkedInStore.getLinkedInAccountForUserInternal,
        { userId }
      );
      return toConnectionStatus(refreshed);
    }

    logger.warn("Failed to sync LinkedIn account state", {
      userId,
      error: failure.message,
      classification: failure.classification,
    });
    return {
      isConnected: false,
      status: "disconnected",
    };
  }
}

export const refreshLinkedInAccountBackgroundInternal = internalAction({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    try {
      const status = await syncLinkedInAccountForUser(ctx, args.userId);
      await syncLinkedInAccountHealthNotification(ctx, {
        userId: args.userId,
        status,
      });
      return { success: true as const, status };
    } catch (error) {
      logger.warn("Failed background LinkedIn account refresh", {
        userId: args.userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false as const };
    }
  },
});

export const scheduleLinkedInStyleBackfillIfNeededInternal = internalAction({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    return await scheduleLinkedInStyleBackfillIfNeeded(ctx, args.userId);
  },
});

export const disconnectLinkedInAccountBackgroundInternal = internalAction({
  args: {
    accountId: v.string(),
  },
  handler: async (_ctx, args) => {
    try {
      await deleteLinkedInAccount(args.accountId);
      return { success: true as const };
    } catch (error) {
      const failure = getLinkedInFailure(error);
      if (failure.classification !== "target_not_found") {
        logger.warn("Failed remote LinkedIn account deletion", {
          accountId: args.accountId,
          error: failure.message,
          classification: failure.classification,
        });
      }
      return {
        success: failure.classification === "target_not_found",
        classification: failure.classification,
      };
    }
  },
});

async function getLinkedInConnectionStatusForUser(
  ctx: any,
  userId: Id<"users">,
  options?: { forceRefresh?: boolean }
) {
  if (options?.forceRefresh) {
    const status = await syncLinkedInAccountForUser(ctx, userId);
    return await attachLinkedInStyleSyncIssue(ctx, { userId, status });
  }

  const storedAccount = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId }
  );
  await scheduleLinkedInAccountRefreshIfStale(ctx, {
    userId,
    storedAccount,
  });
  const status = toConnectionStatus(storedAccount);
  return await attachLinkedInStyleSyncIssue(ctx, { userId, status });
}

async function scheduleLinkedInStyleBackfillIfNeeded(
  ctx: any,
  userId: Id<"users">,
  storedAccount?: {
    styleSourceKey?: string;
    styleSourceVersion?: number;
    providerId?: string;
  } | null
) {
  const account =
    storedAccount ??
    (await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      {
        userId,
      }
    ));
  const sourceVersion =
    typeof account?.styleSourceVersion === "number"
      ? account.styleSourceVersion
      : null;
  const sourceExternalUserId = account?.providerId ?? null;

  if (!account || !sourceVersion || !sourceExternalUserId) {
    return { scheduled: false as const, reason: "missing_source" as const };
  }

  const workspaces = await ctx.runQuery(
    internal.workspaces.getUserWorkspacesInternal,
    {
      userId,
    }
  );
  if (workspaces.length === 0) {
    return { scheduled: false as const, reason: "no_workspaces" as const };
  }

  const existingProfiles = await Promise.all(
    workspaces.map((workspace: { _id: Id<"workspaces"> }) =>
      ctx.runQuery(internal.workspaceStyleProfiles.getWorkspaceStyleProfile, {
        workspaceId: workspace._id,
        platform: "linkedin",
      })
    )
  );

  const needsBackfill = existingProfiles.some((profile) => {
    if (!profile) {
      return true;
    }

    return !(
      profile.sourceVersion === sourceVersion &&
      profile.sourceExternalUserId === sourceExternalUserId &&
      (profile.status === "collecting" ||
        profile.status === "analyzing" ||
        profile.status === "ready")
    );
  });

  if (!needsBackfill) {
    return { scheduled: false as const, reason: "already_current" as const };
  }

  await ctx.runMutation(internal.styleAnalysis.updateUserWorkspaceStyleStatus, {
    userId,
    platform: "linkedin",
    status: "collecting",
    sourceKey: account.styleSourceKey,
    sourceVersion,
    sourceExternalUserId,
    lastError: undefined,
    waitingForSamples: false,
    resetStatusUpdatedAt: true,
  });
  await ctx.scheduler.runAfter(
    0,
    internal.styleAnalysisActions.backfillLinkedInProfilePosts,
    { userId }
  );

  return { scheduled: true as const, reason: "scheduled" as const };
}

function buildDraftAttachments(
  mediaUrls?: string[],
  mediaKinds?: Array<"image" | "video" | "gif" | "file">,
  mediaFileNames?: string[]
): LinkedInConversationAttachmentSummary[] | undefined {
  if (!Array.isArray(mediaUrls) || mediaUrls.length === 0) {
    return undefined;
  }
  return mediaUrls
    .filter(
      (url): url is string => typeof url === "string" && url.trim().length > 0
    )
    .map((url, index) => {
      const kind = mediaKinds?.[index] ?? inferAttachmentMediaKind({ url });
      return {
        type: kind ?? "file",
        url,
        previewUrl: url,
        fileName: mediaFileNames?.[index],
        ...(kind === "gif" ? { isGif: true } : {}),
      };
    });
}

function preserveCachedAttachmentMetadata(
  message: LinkedInConversationMessage,
  cachedMessage?: LinkedInConversationMessage
): LinkedInConversationMessage {
  if (!message.attachments?.length || !cachedMessage?.attachments?.length) {
    return message;
  }
  return {
    ...message,
    attachments: message.attachments.map((attachment, index) => {
      const cachedAttachment = cachedMessage.attachments?.[index];
      if (!cachedAttachment) return attachment;
      const providerTypeIsGeneric =
        !attachment.type ||
        attachment.type === "attachment" ||
        attachment.type === "file";
      return {
        ...attachment,
        type:
          providerTypeIsGeneric && cachedAttachment.type
            ? cachedAttachment.type
            : attachment.type,
        fileName: cachedAttachment.fileName ?? attachment.fileName,
        altText: attachment.altText ?? cachedAttachment.altText,
        mimeType: attachment.mimeType ?? cachedAttachment.mimeType,
        isGif: attachment.isGif ?? cachedAttachment.isGif,
      };
    }),
  };
}

type LinkedInOutboundAttachmentMetadata = {
  providerMessageId: string;
  mediaDescriptions?: string[];
  mediaKinds?: Array<"image" | "video" | "gif" | "file">;
  mediaFileNames?: string[];
  mediaMetadata?: Array<{
    width?: number;
    height?: number;
    durationMs?: number;
    mimeType?: string;
    fileSize?: number;
  }>;
};

function applyOutboundAttachmentMetadata(
  message: LinkedInConversationMessage,
  metadata?: LinkedInOutboundAttachmentMetadata
): LinkedInConversationMessage {
  if (!metadata || !message.attachments?.length) return message;
  return {
    ...message,
    attachments: message.attachments.map((attachment, index) => {
      const kind = metadata.mediaKinds?.[index];
      const mediaMetadata = metadata.mediaMetadata?.[index];
      const providerTypeIsGeneric =
        !attachment.type ||
        attachment.type === "attachment" ||
        attachment.type === "file";
      return {
        ...attachment,
        type:
          kind && providerTypeIsGeneric
            ? kind === "gif"
              ? "image"
              : kind
            : attachment.type,
        fileName: metadata.mediaFileNames?.[index] ?? attachment.fileName,
        altText: metadata.mediaDescriptions?.[index] ?? attachment.altText,
        isGif: kind === "gif" ? true : attachment.isGif,
        width: mediaMetadata?.width ?? attachment.width,
        height: mediaMetadata?.height ?? attachment.height,
        durationMs: mediaMetadata?.durationMs ?? attachment.durationMs,
        mimeType: mediaMetadata?.mimeType ?? attachment.mimeType,
        fileSize: mediaMetadata?.fileSize ?? attachment.fileSize,
      };
    }),
  };
}

function getLinkedInActionUnavailableMessage(status: LinkedInConnectionStatus) {
  switch (status.status) {
    case "action_required":
      return "Complete the LinkedIn account action required in Connected accounts.";
    case "reconnect_required":
      return "Reconnect LinkedIn in Connected accounts before using LinkedIn actions.";
    case "restricted":
      return "This LinkedIn account is currently restricted.";
    case "connecting":
      return "LinkedIn is still connecting. Try again in a moment.";
    default:
      return "Connect LinkedIn before using LinkedIn actions.";
  }
}

function getLinkedInActionTitle(args: {
  actionKey:
    | "linkedin_send_message"
    | "linkedin_send_message_existing_conversation"
    | "linkedin_invite_user"
    | "linkedin_react_to_post"
    | "linkedin_comment_on_post";
  targetLabel?: string;
}) {
  const suffix = args.targetLabel ? ` ${args.targetLabel}` : "";
  switch (args.actionKey) {
    case "linkedin_send_message":
    case "linkedin_send_message_existing_conversation":
      return args.targetLabel
        ? `Approve LinkedIn message to ${args.targetLabel}`
        : "Approve LinkedIn message";
    case "linkedin_invite_user":
      return args.targetLabel
        ? `Approve LinkedIn invite to ${args.targetLabel}`
        : "Approve LinkedIn invite";
    case "linkedin_react_to_post":
      return `Approve LinkedIn reaction${suffix}`;
    case "linkedin_comment_on_post":
      return `Approve LinkedIn comment${suffix}`;
  }
}

function buildLinkedInActionDescription(args: {
  actionKey:
    | "linkedin_send_message"
    | "linkedin_send_message_existing_conversation"
    | "linkedin_invite_user"
    | "linkedin_react_to_post"
    | "linkedin_comment_on_post";
  text?: string;
  context?: string;
}) {
  const trimmedText = args.text?.trim();
  if (
    args.actionKey === "linkedin_send_message" ||
    args.actionKey === "linkedin_send_message_existing_conversation" ||
    args.actionKey === "linkedin_invite_user" ||
    args.actionKey === "linkedin_comment_on_post"
  ) {
    return trimmedText || args.context;
  }

  return args.context;
}

function getLinkedInActionDraftValidationError(args: {
  actionKey:
    | "linkedin_send_message"
    | "linkedin_send_message_existing_conversation"
    | "linkedin_invite_user"
    | "linkedin_react_to_post"
    | "linkedin_comment_on_post";
  text?: string;
  mediaUrls?: string[];
}) {
  const trimmedText = args.text?.trim() ?? "";
  const mediaUrls = (args.mediaUrls ?? []).filter(
    (url): url is string => typeof url === "string" && url.trim().length > 0
  );

  if (
    args.actionKey === "linkedin_send_message" ||
    args.actionKey === "linkedin_send_message_existing_conversation"
  ) {
    if (!trimmedText && mediaUrls.length === 0) {
      return "LinkedIn message requires text or at least one attachment.";
    }
    if (trimmedText.length > LINKEDIN_DM_TEXT_MAX) {
      return `LinkedIn DM text exceeds limit (${trimmedText.length} characters, max ${LINKEDIN_DM_TEXT_MAX}).`;
    }
  }

  if (args.actionKey === "linkedin_comment_on_post" && !trimmedText) {
    return "Comment text is required";
  }

  return null;
}

async function getConnectedLinkedInAccountOrThrow(
  ctx: any,
  userId: Id<"users">
): Promise<LinkedInStoredAccount> {
  const storedAccount: LinkedInStoredAccount | null = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId }
  );
  const status = toConnectionStatus(storedAccount);
  if (!status.isConnected || !storedAccount?.accountId) {
    throwAppError(
      "ACCOUNT_NOT_CONNECTED",
      getLinkedInActionUnavailableMessage(status)
    );
  }

  return storedAccount;
}

async function sendLinkedInMessageForUser(
  ctx: any,
  args: {
    userId: Id<"users">;
    prospectId: Id<"prospects">;
    conversationId?: string;
    text: string;
    mediaUrls?: string[];
    mediaKinds?: Array<"image" | "video" | "gif" | "file">;
    mediaFileNames?: string[];
    mediaMetadata?: Array<{
      width?: number;
      height?: number;
      durationMs?: number;
      mimeType?: string;
      fileSize?: number;
    }>;
    quoteId?: string;
    actionRequestId?: Id<"agentActionRequests">;
    /** Called after local preparation, right before the provider write. */
    onDispatch?: () => void;
  }
): Promise<SendLinkedInMessageResult> {
  const startedAt = getCurrentUTCTimestamp();
  const prospect = await getOwnedLinkedInProspectForUser(
    ctx,
    args.userId,
    args.prospectId
  );
  if (!prospect) {
    throw new Error("Profile not found.");
  }

  const storedAccount = await getConnectedLinkedInAccountOrThrow(
    ctx,
    args.userId
  );
  const trimmedText = args.text.trim();
  const quoteId = args.quoteId?.trim() || undefined;
  const mediaUrls = (args.mediaUrls ?? []).filter(
    (url): url is string => typeof url === "string" && url.trim().length > 0
  );
  const voiceMessageIndexes = (args.mediaMetadata ?? []).flatMap(
    (metadata, index) =>
      metadata.mimeType?.toLowerCase().startsWith("audio/") ? [index] : []
  );
  if (voiceMessageIndexes.length > 0 && mediaUrls.length !== 1) {
    throwAppError("INVALID_INPUT", "Send a LinkedIn voice note by itself.");
  }
  if (voiceMessageIndexes.length === 1) {
    const voiceMetadata = args.mediaMetadata?.[voiceMessageIndexes[0]];
    if (trimmedText) {
      throwAppError("INVALID_INPUT", "Send a LinkedIn voice note by itself.");
    }
    if (
      voiceMetadata?.mimeType?.trim().toLowerCase() !== "audio/x-m4a" ||
      !voiceMetadata.durationMs ||
      voiceMetadata.durationMs > 60_000
    ) {
      throwAppError(
        "INVALID_INPUT",
        "LinkedIn voice notes must be valid M4A audio up to 1 minute."
      );
    }
  }
  let voiceMessageUrl: string | undefined;
  if (voiceMessageIndexes.length === 1) {
    const candidate = args.mediaUrls?.[voiceMessageIndexes[0]]?.trim();
    if (!candidate) {
      throwAppError("INVALID_INPUT", "LinkedIn voice note media is missing.");
    }
    voiceMessageUrl = candidate;
  }
  if (!trimmedText && mediaUrls.length === 0) {
    throwAppError(
      "INVALID_INPUT",
      "LinkedIn message requires text or at least one attachment."
    );
  }

  const prospectIdentity = getProspectLinkedInIdentity(prospect);
  const cachedSnapshot: any = await ctx.runQuery(
    internal.platformConversations.getConversationSnapshotInternal,
    {
      userId: args.userId,
      platform: "linkedin",
      prospectId: args.prospectId,
    }
  );
  const requestedConversation: Doc<"platformConversations"> | null =
    args.conversationId
      ? await ctx.runQuery(
          internal.platformConversations
            .getConversationByUserAndConversationIdInternal,
          { userId: args.userId, conversationId: args.conversationId }
        )
      : null;
  const conversationOwner = {
    accountId: storedAccount.accountId,
    prospectId: args.prospectId,
  };
  let effectiveConversationId: string | undefined =
    getUsableCachedConversationId(requestedConversation, conversationOwner) ??
    getUsableCachedConversationId(
      cachedSnapshot?.conversation,
      conversationOwner
    );

  if (!effectiveConversationId && prospectIdentity.providerId) {
    const existingChats = await listLinkedInChatsForAttendeeOrEmpty({
      attendeeId: prospectIdentity.providerId,
      accountId: storedAccount.accountId,
      limit: 1,
    });
    effectiveConversationId = existingChats[0]?.id;
  }

  // Use only this conversation's history. The snapshot can hold another one,
  // and these messages are saved back under the conversation sent to.
  const conversationSnapshot: any = !effectiveConversationId
    ? null
    : cachedSnapshot?.conversation?.conversationId === effectiveConversationId
      ? cachedSnapshot
      : await ctx.runQuery(
          internal.platformConversations.getConversationSnapshotInternal,
          {
            userId: args.userId,
            platform: "linkedin",
            conversationId: effectiveConversationId,
          }
        );
  const cachedMessages = toCachedMessages(conversationSnapshot);
  const quotedMessage = quoteId
    ? cachedMessages.find((message) => message.id === quoteId)
    : undefined;

  const liveMessageAccess = await resolveLiveLinkedInMessageAccess({
    accountId: storedAccount.accountId,
    prospectIdentity,
    conversationId: effectiveConversationId,
  });
  const eligibility = buildEligibility({
    status: toConnectionStatus(storedAccount),
    providerId: prospectIdentity.providerId,
    conversationId: effectiveConversationId,
    ...liveMessageAccess,
  });
  const access = evaluateLinkedInMessageAccess({
    relationshipStatus: liveMessageAccess.relationshipStatus,
    hasExistingConversation: Boolean(effectiveConversationId),
  });
  if (!eligibility.enabled) {
    throw new LinkedInMessageAccessError(
      eligibility.reasonLabel,
      !access.eligible &&
        (access.reason === "not_connected" || access.reason === "pending")
        ? "not_connected"
        : "unknown",
      liveMessageAccess.sentInvitationPending === true
    );
  }

  let result:
    | { chat_id?: string | null; message_id?: string | null }
    | { message_id?: string | null };

  if (effectiveConversationId) {
    result = await sendLinkedInChatMessage({
      chatId: effectiveConversationId,
      accountId: storedAccount.accountId,
      text: trimmedText || undefined,
      quoteId,
      quoteProviderId: quotedMessage?.providerMessageId,
      mediaUrls,
      voiceMessageUrl,
      onDispatch: args.onDispatch,
    });
  } else {
    if (quoteId) {
      throw new Error(
        "A LinkedIn reply requires an existing conversation and quoted message."
      );
    }
    if (!prospectIdentity.providerId) {
      throw new Error(
        "This LinkedIn profile is missing a provider id needed to start a new conversation."
      );
    }
    result = await startLinkedInChat({
      accountId: storedAccount.accountId,
      attendeeProviderId: prospectIdentity.providerId,
      text: trimmedText || undefined,
      mediaUrls,
      voiceMessageUrl,
      onDispatch: args.onDispatch,
    });
    effectiveConversationId =
      "chat_id" in result ? (result.chat_id ?? undefined) : undefined;
  }

  const createdMessageId =
    "message_id" in result ? (result.message_id ?? undefined) : undefined;
  const optimisticMessage =
    effectiveConversationId && createdMessageId
      ? {
          id: createdMessageId,
          conversationId: effectiveConversationId,
          text: trimmedText,
          createdAt: new Date(getCurrentUTCTimestamp()).toISOString(),
          direction: "sent" as const,
          quotedMessageId: quoteId,
          quotedMessage: quotedMessage
            ? {
                id: quotedMessage.id,
                text: quotedMessage.text,
                direction: quotedMessage.direction,
                attachmentType: quotedMessage.attachments?.[0]?.type,
                attachments: quotedMessage.attachments,
                sharedPost: quotedMessage.sharedPost,
              }
            : undefined,
          attachments: buildDraftAttachments(
            mediaUrls,
            args.mediaKinds,
            args.mediaFileNames
          )?.map((attachment, index) => ({
            ...attachment,
            ...(args.mediaMetadata?.[index]?.mimeType?.startsWith("audio/")
              ? {
                  type: "audio",
                  isVoiceNote: true,
                  mimeType: args.mediaMetadata[index]?.mimeType,
                  durationMs: args.mediaMetadata[index]?.durationMs,
                }
              : {}),
          })),
        }
      : null;
  const messages = optimisticMessage
    ? [...cachedMessages, optimisticMessage]
    : cachedMessages;

  await persistConversationSnapshot(ctx, {
    userId: args.userId,
    prospect,
    accountId: storedAccount.accountId,
    chat: effectiveConversationId
      ? ({
          id: effectiveConversationId,
          account_id: storedAccount.accountId,
          account_type: "LINKEDIN",
          attendee_provider_id: prospectIdentity.providerId,
        } as UnipileChat)
      : null,
    prospectIdentity,
    eligibility: buildEligibility({
      status: toConnectionStatus(storedAccount),
      providerId: prospectIdentity.providerId,
      conversationId: effectiveConversationId,
    }),
    messages,
  });

  if (args.actionRequestId) {
    const request = await ctx.runQuery(
      internal.socialActions.getActionRequestInternal,
      {
        actionRequestId: args.actionRequestId,
      }
    );
    if (request) {
      await ctx.runMutation(
        internal.socialActions.completeActionRequestInternal,
        {
          actionRequestId: args.actionRequestId,
          resultSummary: {
            actionKey: request.actionKey,
            toolSlug: request.toolSlug,
            toolVersion: request.toolVersion,
            completedAt: getCurrentUTCTimestamp(),
            targetUserId: prospectIdentity.providerId,
            postedTextPreview: trimmedText || undefined,
          },
        }
      );

      await ctx.runMutation(
        internal.socialActions.createActionRequestNotificationInternal,
        {
          actionRequestId: args.actionRequestId,
          type: "social_action_completed",
          message: trimmedText || request.title,
        }
      );
    }
  }

  if (!args.actionRequestId) {
    await ctx.runMutation(internal.outreach.createOutreachSentNotification, {
      userId: args.userId,
      workspaceId: prospect.workspaceId,
      prospectId: args.prospectId,
      title: "Message sent on LinkedIn",
      message: trimmedText || "LinkedIn message sent.",
      notificationKey: `outreach-sent:linkedin:${args.prospectId}:${createdMessageId ?? getCurrentUTCTimestamp()}`,
      targetHref: `/agent?prospectId=${encodeURIComponent(String(args.prospectId))}`,
      contextPlatform: "linkedin",
    });
  }

  await ctx.runMutation(
    internal.outreach.markProspectContactedFromSuccessfulOutreach,
    {
      prospectId: args.prospectId,
      workspaceId: prospect.workspaceId,
      description: "Sent a LinkedIn message.",
    }
  );

  logLinkedInWriteTiming("send_message", startedAt, {
    usedExistingConversation:
      access.eligible && access.basis === "existing_conversation",
    resolvedConversationId: effectiveConversationId,
    hasMedia: mediaUrls.length > 0,
  });
  return {
    success: true as const,
    conversationId: effectiveConversationId,
    messageId: createdMessageId,
    quotedMessageId: quoteId,
    messages,
  };
}

async function resolveProspectLinkedInPanelContext(
  ctx: any,
  userId: Id<"users">,
  prospectId: Id<"prospects">,
  options?: {
    draftText?: string;
    draftAttachments?: LinkedInConversationAttachmentSummary[];
    actionRequestId?: string;
  }
): Promise<LinkedInConversationPanelContext | null> {
  const prospect = await getOwnedLinkedInProspectForUser(
    ctx,
    userId,
    prospectId
  );
  if (!prospect) {
    return null;
  }

  const prospectIdentity = getProspectLinkedInIdentity(prospect);
  const storedAccount = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId }
  );
  await scheduleLinkedInAccountRefreshIfStale(ctx, {
    userId,
    storedAccount,
  });
  const connectionStatus = toConnectionStatus(storedAccount);
  const cachedSnapshot = await ctx.runQuery(
    internal.platformConversations.getConversationSnapshotInternal,
    {
      userId,
      platform: "linkedin",
      prospectId,
    }
  );

  const baseContext = buildBasePanelContext({
    prospect,
    prospectIdentity,
    connectionStatus,
    cachedSnapshot,
    draftText: options?.draftText,
    draftAttachments: options?.draftAttachments,
    actionRequestId: options?.actionRequestId,
  });

  if (!connectionStatus.isConnected || !storedAccount?.accountId) {
    return baseContext;
  }
  if (!prospectIdentity.providerId) {
    return baseContext;
  }

  try {
    const chats = await listLinkedInChatsForAttendeeOrEmpty({
      attendeeId: prospectIdentity.providerId,
      accountId: storedAccount.accountId,
      limit: 25,
    });
    const chat = selectDeterministicLinkedInChat(
      chats,
      prospectIdentity.providerId
    );
    if (!chat) {
      // Match the send path: a cached conversation, or a chat the provider
      // returned for this attendee without its optional provider id, can be
      // replied to whatever the current relationship is.
      const knownConversationId =
        getUsableCachedConversationId(cachedSnapshot?.conversation, {
          accountId: storedAccount.accountId,
          prospectId,
        }) ?? chats[0]?.id;
      try {
        const liveMessageAccess = await resolveLiveLinkedInMessageAccess({
          accountId: storedAccount.accountId,
          prospectIdentity,
          conversationId: knownConversationId,
        });
        return {
          ...baseContext,
          accountId: storedAccount.accountId,
          eligibility: buildEligibility({
            status: connectionStatus,
            providerId: prospectIdentity.providerId,
            conversationId: knownConversationId,
            ...liveMessageAccess,
          }),
        };
      } catch (relationshipError) {
        const failure = getLinkedInFailure(relationshipError);
        return {
          ...baseContext,
          accountId: storedAccount.accountId,
          eligibility: buildEligibility({
            status: connectionStatus,
            providerId: prospectIdentity.providerId,
            relationshipStatus: "unknown",
          }),
          warning: buildLinkedInPanelFailureWarning(failure),
        };
      }
    }

    const page = await loadLinkedInConversationHistoryPage({
      chatId: chat.id,
    });
    const outboundMetadata = (await ctx.runQuery(
      internal.outboundMessageOperations.listSentMetadataInternal,
      {
        userId,
        prospectId: prospect._id,
        platform: "linkedin",
      }
    )) as LinkedInOutboundAttachmentMetadata[];
    const outboundMetadataByMessageId = new Map(
      outboundMetadata.map((operation) => [
        operation.providerMessageId,
        operation,
      ])
    );
    const cachedMessageById = new Map(
      toCachedMessages(cachedSnapshot).map((message) => [message.id, message])
    );
    const messages = hydrateLinkedInConversationReplyPreviews(
      page.messages.map((message) => {
        const cachedMessage = cachedMessageById.get(message.id);
        const messageWithCachedMetadata = preserveCachedAttachmentMetadata(
          message,
          cachedMessage
        );
        const messageWithAttachmentMetadata = applyOutboundAttachmentMetadata(
          messageWithCachedMetadata,
          outboundMetadataByMessageId.get(message.id) ??
            (message.providerMessageId
              ? outboundMetadataByMessageId.get(message.providerMessageId)
              : undefined)
        );
        if (!cachedMessage) return messageWithAttachmentMetadata;
        return {
          ...messageWithAttachmentMetadata,
          quotedMessageId:
            message.quotedMessageId ?? cachedMessage.quotedMessageId,
          quotedMessage: message.quotedMessage ?? cachedMessage.quotedMessage,
        };
      })
    );

    const eligibility = buildEligibility({
      status: connectionStatus,
      providerId: prospectIdentity.providerId,
      conversationId: chat.id,
    });

    await persistConversationSnapshot(ctx, {
      userId,
      prospect,
      accountId: storedAccount.accountId,
      chat,
      prospectIdentity,
      eligibility,
      messages,
      history: page.history,
      historyOldestLoadedAt: page.oldestLoadedAt,
    });

    return {
      ...baseContext,
      conversationId: chat.id,
      accountId: storedAccount.accountId,
      participantProviderId:
        chat.attendee_provider_id ?? prospectIdentity.providerId,
      participantHeadline: prospectIdentity.title,
      disabledFeatures: chat.disabledFeatures,
      eligibility,
      messages,
      history: page.history,
    };
  } catch (error) {
    const failure = getLinkedInFailure(error);
    return {
      ...baseContext,
      warning: buildLinkedInPanelFailureWarning(failure),
    };
  }
}

/**
 * Fetch one bounded LinkedIn provider page. A latest read may discover the
 * prospect chat when no snapshot exists; continuation cursors remain scoped to
 * an already-resolved cached conversation.
 */
async function getProspectLinkedInHistoryPageForUser(
  ctx: any,
  userId: Id<"users">,
  prospectId: Id<"prospects">,
  args: { cursor?: string; limit?: number; sinceMs?: number }
): Promise<{
  conversationId: string;
  messages: LinkedInConversationMessage[];
  history: ConversationHistoryPageMetadata;
} | null> {
  const prospect = await getOwnedLinkedInProspectForUser(
    ctx,
    userId,
    prospectId
  );
  if (!prospect) {
    return null;
  }

  const storedAccount = await ctx.runQuery(
    internalLinkedInStore.getLinkedInAccountForUserInternal,
    { userId }
  );
  const connectionStatus = toConnectionStatus(storedAccount);
  if (!connectionStatus.isConnected || !storedAccount?.accountId) {
    return null;
  }

  const cachedSnapshot: {
    conversation?: {
      conversationId?: string;
      sourceId?: string;
      participantProviderId?: string;
    } | null;
  } | null = await ctx.runQuery(
    internal.platformConversations.getConversationSnapshotInternal,
    { userId, platform: "linkedin", prospectId }
  );
  const prospectIdentity = getProspectLinkedInIdentity(prospect);
  if (!prospectIdentity.providerId) {
    return null;
  }
  let conversation = cachedSnapshot?.conversation;
  let resolvedChat: UnipileChat | null = null;
  if (!conversation?.conversationId) {
    // Provider cursors are only safe for an already-resolved panel snapshot.
    // A fresh backend-owned Agent read may discover the latest matching chat.
    if (args.cursor) {
      return null;
    }
    const chats = await listLinkedInChatsForAttendeeOrEmpty({
      attendeeId: prospectIdentity.providerId,
      accountId: storedAccount.accountId,
      limit: 25,
    });
    resolvedChat = selectDeterministicLinkedInChat(
      chats,
      prospectIdentity.providerId ?? ""
    );
    if (!resolvedChat) {
      return null;
    }
    conversation = {
      conversationId: resolvedChat.id,
      sourceId: resolvedChat.provider_id,
      participantProviderId:
        resolvedChat.attendee_provider_id ?? prospectIdentity.providerId,
    };
  }

  const conversationId = conversation.conversationId;
  if (!conversationId) {
    return null;
  }
  const page = await loadLinkedInConversationHistoryPage({
    chatId: conversationId,
    cursor: args.cursor,
    limit: args.limit,
    sinceMs: args.sinceMs,
  });
  const eligibility = buildEligibility({
    status: connectionStatus,
    providerId: prospectIdentity.providerId,
    conversationId,
  });
  if (shouldPersistRecentConversationHistoryPage(args)) {
    await persistConversationSnapshot(ctx, {
      userId,
      prospect,
      accountId: storedAccount.accountId,
      chat:
        resolvedChat ??
        ({
          id: conversationId,
          account_id: storedAccount.accountId,
          account_type: "LINKEDIN",
          provider_id: conversation.sourceId,
          attendee_provider_id:
            conversation.participantProviderId ?? prospectIdentity.providerId,
        } as UnipileChat),
      prospectIdentity,
      eligibility,
      messages: page.messages,
      history: page.history,
      historyOldestLoadedAt: page.oldestLoadedAt,
    });
  }

  return {
    conversationId,
    messages: page.messages,
    history: page.history,
  };
}

export const getLinkedInConnectionStatus = action({
  args: {},
  handler: async (ctx): Promise<LinkedInConnectionStatus> => {
    const userId = await getCurrentUserId(ctx);
    return await getLinkedInConnectionStatusForUser(ctx, userId);
  },
});

export const syncLinkedInConnection = action({
  args: {},
  handler: async (ctx): Promise<LinkedInConnectionStatus> => {
    const startedAt = Date.now();
    const userId = await getCurrentUserId(ctx);
    const status = await syncLinkedInAccountForUser(ctx, userId);
    const statusWithIssue = await attachLinkedInStyleSyncIssue(ctx, {
      userId,
      status,
    });
    await syncLinkedInAccountHealthNotification(ctx, {
      userId,
      status: statusWithIssue,
    });
    if (statusWithIssue.status === "connected") {
      await ctx.scheduler.runAfter(
        0,
        internalLinkedInApi.scheduleLinkedInStyleBackfillIfNeededInternal,
        { userId }
      );
    }
    logLinkedInWriteTiming("sync_connection", startedAt, {
      status: statusWithIssue.status,
    });
    return statusWithIssue;
  },
});

function appendStatusParam(url: string, status: "success" | "failure") {
  const target = new URL(url);
  target.searchParams.set("linkedin_status", status);
  return target.toString();
}

export const getLinkedInConnectLink = action({
  args: {
    callbackUrl: v.string(),
  },
  handler: async (ctx, args): Promise<{ redirectUrl: string }> => {
    const userId = await getCurrentUserId(ctx);
    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );

    const hosted = await createHostedAuthLink({
      type: storedAccount?.accountId ? "reconnect" : "create",
      reconnectAccountId: storedAccount?.accountId,
      successRedirectUrl: appendStatusParam(args.callbackUrl, "success"),
      failureRedirectUrl: appendStatusParam(args.callbackUrl, "failure"),
      notifyUrl: `${process.env.CONVEX_SITE_URL?.trim()?.replace(/\/$/, "") ?? ""}${LINKEDIN_WEBHOOK_PATH}`,
      name: `user:${userId}`,
    });

    return { redirectUrl: hosted.url };
  },
});

export const retryLinkedInStyleSync = action({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    const account = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );
    const sourceVersion =
      typeof account?.styleSourceVersion === "number"
        ? account.styleSourceVersion
        : null;
    const sourceExternalUserId = account?.providerId ?? account?.accountId;
    if (
      !account ||
      account.status !== "connected" ||
      !sourceVersion ||
      !sourceExternalUserId
    ) {
      throwAppError(
        "ACCOUNT_NOT_CONNECTED",
        "Connect your LinkedIn account before retrying style sync."
      );
    }

    await ctx.runMutation(
      internal.styleAnalysis.updateUserWorkspaceStyleStatus,
      {
        userId,
        platform: "linkedin",
        status: "collecting",
        sourceKey: account.styleSourceKey,
        sourceVersion,
        sourceExternalUserId,
        lastError: undefined,
        waitingForSamples: false,
        resetStatusUpdatedAt: true,
      }
    );
    await ctx.scheduler.runAfter(
      0,
      internal.styleAnalysisActions.backfillLinkedInProfilePosts,
      { userId }
    );

    return { scheduled: true as const };
  },
});

export const disconnectLinkedIn = action({
  args: {},
  handler: async (ctx) => {
    const startedAt = Date.now();
    const userId = await getCurrentUserId(ctx);
    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );

    if (storedAccount?.accountId) {
      await ctx.scheduler.runAfter(
        0,
        internalLinkedInApi.disconnectLinkedInAccountBackgroundInternal,
        {
          accountId: storedAccount.accountId,
        }
      );
    }

    await ctx.runMutation(internalLinkedInStore.deleteLinkedInAccountInternal, {
      userId,
    });
    if (
      typeof storedAccount?.styleSourceVersion === "number" &&
      typeof storedAccount.providerId === "string"
    ) {
      await ctx.runMutation(internal.styleAnalysis.resetStyleSourceData, {
        userId,
        platform: "linkedin",
        sourceVersion: storedAccount.styleSourceVersion,
        sourceExternalUserId: storedAccount.providerId,
      });
    }

    logLinkedInWriteTiming("disconnect_connection", startedAt, {
      hadStoredAccount: Boolean(storedAccount?.accountId),
    });
    return { success: true as const };
  },
});

export const getProspectLinkedInMessageState = action({
  args: {
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const panelContext = await resolveProspectLinkedInPanelContext(
      ctx,
      userId,
      args.prospectId
    );
    if (!panelContext) {
      return null;
    }
    return {
      prospect: panelContext.prospect,
      conversationId: panelContext.conversationId,
      eligibility: panelContext.eligibility,
      messageCount: panelContext.messages.length,
      latestMessageAt:
        panelContext.messages.length > 0
          ? panelContext.messages[panelContext.messages.length - 1]?.createdAt
          : undefined,
    };
  },
});

export const getProspectLinkedInMessageStateInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, args) => {
    const panelContext = await resolveProspectLinkedInPanelContext(
      ctx,
      args.userId,
      args.prospectId
    );
    if (!panelContext) {
      return null;
    }
    return {
      prospect: panelContext.prospect,
      conversationId: panelContext.conversationId,
      eligibility: panelContext.eligibility,
      messageCount: panelContext.messages.length,
      latestMessageAt:
        panelContext.messages.length > 0
          ? panelContext.messages[panelContext.messages.length - 1]?.createdAt
          : undefined,
    };
  },
});

export const getLinkedInConversationPanelContext = action({
  args: {
    prospectId: v.id("prospects"),
    actionRequestId: v.optional(v.id("agentActionRequests")),
  },
  handler: async (
    ctx,
    args
  ): Promise<LinkedInConversationPanelContext | null> => {
    const userId = await getCurrentUserId(ctx);
    let draftText: string | undefined;
    let draftAttachments: LinkedInConversationAttachmentSummary[] | undefined;
    let actionRequestId: string | undefined;

    if (args.actionRequestId) {
      const request = await ctx.runQuery(
        internal.socialActions.getActionRequestInternal,
        {
          actionRequestId: args.actionRequestId,
        }
      );
      if (!request || request.userId !== userId) {
        return null;
      }
      draftText = request.draftContent;
      draftAttachments = buildDraftAttachments(
        Array.isArray((request.argumentsSnapshot as any)?.mediaUrls)
          ? ((request.argumentsSnapshot as any).mediaUrls as string[])
          : undefined
      );
      actionRequestId = String(request._id);
    }

    return await resolveProspectLinkedInPanelContext(
      ctx,
      userId,
      args.prospectId,
      {
        draftText,
        draftAttachments,
        actionRequestId,
      }
    );
  },
});

/**
 * Return one bounded older LinkedIn provider page. `cursor` is opaque and may
 * only continue the cached conversation for this owned prospect.
 */
export const getLinkedInConversationHistoryPage = action({
  args: {
    prospectId: v.id("prospects"),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
    sinceMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    return await getProspectLinkedInHistoryPageForUser(
      ctx,
      userId,
      args.prospectId,
      {
        cursor: args.cursor,
        limit: args.limit,
        sinceMs: args.sinceMs,
      }
    );
  },
});

/** Syncs the opened owned conversation's read state to LinkedIn via v1. */
export const markLinkedInConversationRead = action({
  args: {
    prospectId: v.id("prospects"),
  },
  returns: v.object({ success: v.literal(true) }),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      throw new Error("LinkedIn profile not found or not authorized.");
    }
    const [account, snapshot]: [LinkedInStoredAccount, any] = await Promise.all(
      [
        getConnectedLinkedInAccountOrThrow(ctx, userId),
        ctx.runQuery(
          internal.platformConversations.getConversationSnapshotInternal,
          {
            userId,
            platform: "linkedin",
            prospectId: args.prospectId,
            messageLimit: 1,
          }
        ),
      ]
    );
    const conversationId = snapshot?.conversation?.conversationId;
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      throw new Error("LinkedIn conversation is not available.");
    }
    if (snapshot.conversation.accountId !== account.accountId) {
      throw new Error("LinkedIn conversation account does not match.");
    }
    await setLinkedInChatReadStatus({
      chatId: conversationId,
      accountId: account.accountId,
      read: true,
    });
    return { success: true as const };
  },
});

/** Same page contract for trusted agent/workflow callers. */
export const getLinkedInConversationHistoryPageInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
    sinceMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return await getProspectLinkedInHistoryPageForUser(
      ctx,
      args.userId,
      args.prospectId,
      {
        cursor: args.cursor,
        limit: args.limit,
        sinceMs: args.sinceMs,
      }
    );
  },
});

export const getLinkedInProfile = action({
  args: {
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, args): Promise<LinkedInProfileData | null> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return null;
    }

    const prospectIdentity = getProspectLinkedInIdentity(prospect);

    if (prospectIdentity.entityType === "company") {
      const lookupArgs = resolveLinkedInCompanyLookupArgs({
        providerId: prospectIdentity.providerId,
        username: prospectIdentity.username,
      });
      if (!lookupArgs.id && !lookupArgs.name) {
        throw new Error(
          "This profile is missing the LinkedIn identity needed to load a company."
        );
      }

      const storedAccountPromise = ctx.runQuery(
        internalLinkedInStore.getLinkedInAccountForUserInternal,
        { userId }
      );
      const companyResult = await ctx.runAction(
        internal.integrations.linkedin.getCompany.getCompany,
        lookupArgs
      );
      if (!companyResult.success || !companyResult.company) {
        throw new Error(
          companyResult.error || "Could not load LinkedIn company."
        );
      }

      const storedAccount = await storedAccountPromise;
      return buildLinkedInCompanyProfileData({
        company: companyResult.company,
        identity: {
          entityType: "company",
          displayName: prospectIdentity.displayName,
          headline: prospectIdentity.title,
          avatarUrl: prospectIdentity.avatarUrl,
          profileUrl: prospectIdentity.profileUrl,
          username: prospectIdentity.username,
          providerId: prospectIdentity.providerId,
        },
        viewerConnectionStatus: toConnectionStatus(storedAccount),
      });
    }

    if (!prospectIdentity.username && !prospectIdentity.providerId) {
      throw new Error(
        "This profile is missing the LinkedIn identity needed to load a profile."
      );
    }

    const storedAccountPromise = ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );

    const profileResult = await ctx.runAction(
      internal.integrations.linkedin.getProfile.getProfile,
      {
        username: prospectIdentity.username,
        urn: prospectIdentity.providerId,
        includeContactInfo: false,
      }
    );
    if (!profileResult.success || !profileResult.profile) {
      throw new Error(
        profileResult.error || "Could not load LinkedIn profile."
      );
    }

    const storedAccount = await storedAccountPromise;

    return buildLinkedInProfileData({
      prospectIdentity,
      profile: profileResult.profile,
      contactInfo: profileResult.contactInfo,
      overview: profileResult.overview,
      viewerConnectionStatus: toConnectionStatus(storedAccount),
      recentPosts: [],
      recentPostsCursor: null,
    });
  },
});

export const getLinkedInIdentityProfile = action({
  args: {
    identity: linkedinProfileIdentityValidator,
  },
  handler: async (ctx, args): Promise<LinkedInProfileData | null> => {
    const userId = await getCurrentUserId(ctx);
    const identity = args.identity;
    const storedAccountPromise = ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );

    if (identity.entityType === "company") {
      const lookupArgs = resolveLinkedInCompanyLookupArgs({
        providerId: identity.providerId,
        username: identity.username,
      });
      const companyResult = await ctx.runAction(
        internal.integrations.linkedin.getCompany.getCompany,
        lookupArgs
      );
      if (!companyResult.success || !companyResult.company) {
        throw new Error(
          companyResult.error || "Could not load LinkedIn company."
        );
      }

      const storedAccount = await storedAccountPromise;
      return buildLinkedInCompanyProfileData({
        company: companyResult.company,
        identity,
        viewerConnectionStatus: toConnectionStatus(storedAccount),
      });
    }

    const username =
      identity.username ??
      (identity.profileUrl
        ? extractLinkedInUsername(identity.profileUrl)
        : undefined);
    const profileResult = await ctx.runAction(
      internal.integrations.linkedin.getProfile.getProfile,
      {
        username,
        urn: identity.providerId,
        includeContactInfo: false,
      }
    );
    if (!profileResult.success || !profileResult.profile) {
      throw new Error(
        profileResult.error || "Could not load LinkedIn profile."
      );
    }

    const storedAccount = await storedAccountPromise;
    return buildLinkedInProfileData({
      prospectIdentity: {
        entityType: "person" as const,
        displayName: identity.displayName ?? "LinkedIn user",
        title: identity.headline,
        avatarUrl: identity.avatarUrl,
        profileUrl: identity.profileUrl,
        username,
        providerId: identity.providerId,
      },
      profile: profileResult.profile,
      contactInfo: profileResult.contactInfo,
      overview: profileResult.overview,
      viewerConnectionStatus: toConnectionStatus(storedAccount),
      recentPosts: [],
      recentPostsCursor: null,
    });
  },
});

export const getLinkedInProfileRelationship = action({
  args: {
    prospectId: v.id("prospects"),
  },
  handler: async (ctx, args): Promise<Partial<LinkedInProfileData> | null> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return null;
    }

    const prospectIdentity = getProspectLinkedInIdentity(prospect);
    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );
    const viewerConnectionStatus = toConnectionStatus(storedAccount);

    if (prospectIdentity.entityType === "company") {
      return {
        relationshipStatusKnown: false,
        viewerAccountConnected: viewerConnectionStatus.isConnected,
        viewerAccountStatus: viewerConnectionStatus.status,
      };
    }

    if (!storedAccount?.accountId) {
      return {
        relationshipStatusKnown: false,
        viewerAccountConnected: viewerConnectionStatus.isConnected,
        viewerAccountStatus: viewerConnectionStatus.status,
      };
    }

    const identifiers = getLinkedInUserLookupIdentifiers(prospectIdentity);
    if (identifiers.length === 0) {
      return {
        relationshipStatusKnown: false,
        viewerAccountConnected: viewerConnectionStatus.isConnected,
        viewerAccountStatus: viewerConnectionStatus.status,
      };
    }

    // Display-only read: a failed lookup shows the relationship as not known.
    const liveProfile = await getLinkedInUserProfileWithFallback({
      accountId: storedAccount.accountId,
      identifiers,
      sections: ["*_preview"],
    }).catch(() => null);

    return {
      relationshipStatusKnown: Boolean(liveProfile),
      viewerAccountConnected: viewerConnectionStatus.isConnected,
      viewerAccountStatus: viewerConnectionStatus.status,
      connectionStatus: toLiveProfileConnectionStatus(liveProfile),
      summary: toOptionalString(liveProfile?.summary),
      profilePictureUrl:
        toOptionalString(liveProfile?.profile_picture_url_large) ??
        toOptionalString(liveProfile?.profile_picture_url),
      backgroundImageUrl: toOptionalString(liveProfile?.background_picture_url),
      profileUrl: toOptionalString(liveProfile?.public_profile_url),
      isCreator: liveProfile?.is_creator,
      isPremium: liveProfile?.is_premium,
      location: toOptionalString(liveProfile?.location),
      followerCount: toOptionalNumber(liveProfile?.follower_count),
      connectionCount: toOptionalNumber(liveProfile?.connections_count),
    };
  },
});

export const getLinkedInProfileSupplemental = action({
  args: {
    prospectId: v.id("prospects"),
    profileUrn: v.optional(v.string()),
    username: v.optional(v.string()),
    providerId: v.optional(v.string()),
    currentCompanyId: v.optional(v.string()),
    currentCompanyName: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args
  ): Promise<LinkedInProfileSupplementalData | null> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return null;
    }

    if (
      getProspectLinkedInIdentity(prospect).entityType === "company" ||
      isLinkedInCompanyIdentity({
        providerId: args.profileUrn ?? args.providerId,
      })
    ) {
      return {
        relationshipStatusKnown: false,
      };
    }

    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );
    const identifiers = getLinkedInUserLookupIdentifiers({
      username: args.username,
      providerId: args.providerId,
    });

    const useTreg = isTregLinkedInProvider();
    const hasCachedContactInfo =
      prospect.contactInfoFetchedAt !== undefined ||
      Boolean(prospect.email && prospect.phone);

    const [
      companyResult,
      contactInfoResult,
      overviewResult,
      featuredPostsResult,
      liveProfile,
    ] = await Promise.all([
      args.currentCompanyId || args.currentCompanyName
        ? ctx
            .runAction(internal.integrations.linkedin.getCompany.getCompany, {
              id: args.currentCompanyId,
              name: args.currentCompanyName,
            })
            .catch(() => null)
        : Promise.resolve(null),
      !useTreg && !hasCachedContactInfo && args.username
        ? requestLinkdApi<LinkedInContactInfo>(
            ctx,
            "/api/v1/profile/contact-info",
            {
              username: args.username,
            }
          ).catch(() => null)
        : Promise.resolve(null),
      !useTreg && args.username
        ? requestLinkdApi<LinkdApiProfileOverview>(
            ctx,
            "/api/v1/profile/overview",
            {
              username: args.username,
            }
          ).catch(() => null)
        : Promise.resolve(null),
      !useTreg && args.profileUrn
        ? requestLinkdApi<LinkdApiFeaturedPost[]>(
            ctx,
            "/api/v1/posts/featured",
            {
              urn: args.profileUrn,
            }
          ).catch(() => null)
        : Promise.resolve(null),
      storedAccount?.accountId && identifiers.length > 0
        ? getLinkedInUserProfileWithFallback({
            accountId: storedAccount.accountId,
            identifiers,
            sections: ["*_preview"],
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const resolvedContactInfo =
      contactInfoResult ??
      (prospect.email || prospect.phone
        ? {
            emailAddress: prospect.email ?? null,
            phoneNumber: prospect.phone ?? null,
            websites: prospect.websiteUrl
              ? [{ url: prospect.websiteUrl, category: "OTHER" }]
              : [],
          }
        : null);

    if (contactInfoResult && prospect.contactInfoFetchedAt === undefined) {
      const normalizedEmail = contactInfoResult.emailAddress
        ? normalizeEmailAddress(contactInfoResult.emailAddress)
        : undefined;
      const normalizedRawPhone = contactInfoResult.phoneNumber
        ? normalizePhoneNumber(contactInfoResult.phoneNumber)
        : undefined;
      const normalizedPhone =
        normalizedRawPhone && buildTelHref(normalizedRawPhone).length >= 7
          ? normalizedRawPhone
          : undefined;
      const firstWebsite = contactInfoResult.websites
        ?.find(
          (site) => typeof site.url === "string" && site.url.trim().length > 0
        )
        ?.url?.trim();
      const profileUrl =
        prospect.socialProfiles?.linkedin?.url ??
        (args.username
          ? `https://www.linkedin.com/in/${args.username}`
          : undefined);
      await ctx
        .runMutation(internal.prospects.saveProspectContactInfoInternal, {
          prospectId: prospect._id,
          email: normalizedEmail,
          emailSource: normalizedEmail
            ? {
                sourceType: "linkedin_contact_info",
                sourceLabel: "LinkedIn contact info",
                confidence: 0.99,
                sourceUrl: profileUrl,
              }
            : undefined,
          phone: normalizedPhone,
          phoneSource: normalizedPhone
            ? {
                sourceType: "linkedin_contact_info",
                sourceLabel: "LinkedIn contact info",
                confidence: 0.99,
                sourceUrl: profileUrl,
              }
            : undefined,
          websiteUrl: firstWebsite,
          fetchedAt: getCurrentUTCTimestamp(),
        })
        .catch(() => null);
    }

    const connectionStatus = liveProfile
      ? liveProfile.is_relationship === true
        ? "connected"
        : liveProfile.invitation?.status === "PENDING"
          ? "pending"
          : "not_connected"
      : undefined;
    const company =
      companyResult && companyResult.success
        ? companyResult.company
        : undefined;

    const backgroundImageUrl =
      toOptionalString(liveProfile?.background_picture_url) ??
      toOptionalString(overviewResult?.backgroundImageURL);
    const connectionCount =
      toOptionalNumber(liveProfile?.connections_count) ??
      toOptionalNumber(overviewResult?.connectionsCount);
    const followerCount =
      toOptionalNumber(liveProfile?.follower_count) ??
      toOptionalNumber(overviewResult?.followerCount);
    const isCreator = liveProfile?.is_creator ?? overviewResult?.creator;
    const isPremium = liveProfile?.is_premium ?? overviewResult?.premium;
    const contactSource: "provider" | "cached" | undefined = contactInfoResult
      ? "provider"
      : resolvedContactInfo
        ? "cached"
        : undefined;
    const contact = resolvedContactInfo
      ? {
          emailAddress: resolvedContactInfo.emailAddress,
          websites: Array.isArray(resolvedContactInfo.websites)
            ? resolvedContactInfo.websites
            : [],
        }
      : undefined;
    const currentCompany = company
      ? {
          name: company.name ?? args.currentCompanyName ?? "Company",
          description: toOptionalString(company.description),
          website: toOptionalString(company.website),
          logoUrl: toOptionalString(company.images?.logo),
          staffCount: toOptionalNumber(company.staffCount),
          industry:
            Array.isArray(company.industriesV2) &&
            company.industriesV2.length > 0
              ? company.industriesV2[0]
              : undefined,
          headquarter: toOptionalString(company.headquarter?.city),
          specialities: Array.isArray(company.specialities)
            ? company.specialities
            : undefined,
          founded: toOptionalNumber(company.founded?.year),
        }
      : undefined;
    const featuredPosts = Array.isArray(featuredPostsResult)
      ? featuredPostsResult
          .map((item) => ({
            url: toOptionalString(item.url) ?? "",
            text: toOptionalString(item.text),
            title: toOptionalString(item.title),
            imageUrl: toOptionalString(item.imageUrl),
            type: toOptionalString(item.type),
          }))
          .filter((item) => item.url.length > 0)
      : undefined;

    return {
      ...(backgroundImageUrl !== undefined ? { backgroundImageUrl } : {}),
      ...(connectionCount !== undefined ? { connectionCount } : {}),
      ...(connectionStatus !== undefined ? { connectionStatus } : {}),
      ...(contact !== undefined
        ? {
            contact,
            ...(contactSource !== undefined ? { contactSource } : {}),
          }
        : {}),
      relationshipStatusKnown: Boolean(liveProfile),
      ...(currentCompany !== undefined ? { currentCompany } : {}),
      ...(featuredPosts !== undefined ? { featuredPosts } : {}),
      ...(followerCount !== undefined ? { followerCount } : {}),
      ...(isCreator !== undefined ? { isCreator } : {}),
      ...(isPremium !== undefined ? { isPremium } : {}),
    };
  },
});

export type LinkedInProspectContactInfoResult = {
  cached: boolean;
  found: boolean;
  email?: string;
  emailSource?: ProspectContactSource;
  phone?: string;
  phoneSource?: ProspectContactSource;
  websiteUrl?: string;
  contactInfoFetchedAt?: number;
  error?: string;
};

/**
 * Fetch LinkedIn contact info on demand (contact-only call, never re-fetching
 * `/profile/full`) and cache the result on the prospect document.
 */
async function fetchAndCacheLinkedInProspectContactInfo(
  ctx: ActionCtx,
  prospect: Doc<"prospects">,
  options?: { force?: boolean }
): Promise<LinkedInProspectContactInfoResult> {
  if (
    !options?.force &&
    (prospect.contactInfoFetchedAt !== undefined ||
      (Boolean(prospect.email) && Boolean(prospect.phone)))
  ) {
    return {
      cached: true,
      found: Boolean(prospect.email || prospect.phone),
      email: prospect.email,
      emailSource: prospect.emailSource,
      phone: prospect.phone,
      phoneSource: prospect.phoneSource,
      websiteUrl: prospect.websiteUrl,
      contactInfoFetchedAt: prospect.contactInfoFetchedAt,
    };
  }

  const identifiers = resolveLinkedInProspectProfileIdentifiers(
    prospect as unknown as Record<string, unknown>
  );
  const profileUrl =
    prospect.socialProfiles?.linkedin?.url ??
    (identifiers.username
      ? `https://www.linkedin.com/in/${identifiers.username}`
      : undefined);

  if (!identifiers.username && !identifiers.profileUrn && !profileUrl) {
    return {
      cached: false,
      found: Boolean(prospect.email || prospect.phone),
      email: prospect.email,
      emailSource: prospect.emailSource,
      phone: prospect.phone,
      phoneSource: prospect.phoneSource,
      websiteUrl: prospect.websiteUrl,
      contactInfoFetchedAt: prospect.contactInfoFetchedAt,
      error:
        "This profile is missing LinkedIn details needed to check contact info.",
    };
  }

  const contactResult = await ctx.runAction(
    internal.integrations.linkedin.getProfile.getContactInfo,
    {
      username: identifiers.username,
      urn: identifiers.profileUrn,
      profileUrl,
    }
  );

  if (!contactResult.success) {
    return {
      cached: false,
      found: Boolean(prospect.email || prospect.phone),
      email: prospect.email,
      emailSource: prospect.emailSource,
      phone: prospect.phone,
      phoneSource: prospect.phoneSource,
      websiteUrl: prospect.websiteUrl,
      contactInfoFetchedAt: prospect.contactInfoFetchedAt,
      error: contactResult.error || "Could not check contact info right now.",
    };
  }

  const normalizedEmail = contactResult.contactInfo?.emailAddress
    ? normalizeEmailAddress(contactResult.contactInfo.emailAddress)
    : undefined;
  const normalizedRawPhone = contactResult.contactInfo?.phoneNumber
    ? normalizePhoneNumber(contactResult.contactInfo.phoneNumber)
    : undefined;
  const normalizedPhone =
    normalizedRawPhone && buildTelHref(normalizedRawPhone).length >= 7
      ? normalizedRawPhone
      : undefined;
  const firstWebsite = contactResult.contactInfo?.websites
    ?.find((site) => typeof site.url === "string" && site.url.trim().length > 0)
    ?.url?.trim();

  // Treg asks contact data vendors, so the details are not from the person's
  // LinkedIn page and nobody has checked them.
  const contactSource: ProspectContactSource = isTregLinkedInProvider()
    ? {
        sourceType: "contact_lookup",
        sourceLabel: "Contact database",
        confidence: 0.5,
      }
    : {
        sourceType: "linkedin_contact_info",
        sourceLabel: "LinkedIn contact info",
        confidence: 0.99,
        sourceUrl: profileUrl,
      };
  const emailSource = normalizedEmail ? contactSource : undefined;
  const phoneSource = normalizedPhone ? contactSource : undefined;
  // Left empty when 1 lookup failed, so the person is not saved as checked and
  // outreach can still look for a missing email.
  const fetchedAt = contactResult.contactInfo?.incomplete
    ? undefined
    : getCurrentUTCTimestamp();

  await ctx.runMutation(internal.prospects.saveProspectContactInfoInternal, {
    prospectId: prospect._id,
    email: normalizedEmail,
    emailSource,
    phone: normalizedPhone,
    phoneSource,
    websiteUrl: firstWebsite,
    fetchedAt,
  });

  const resolvedEmail = normalizedEmail ?? prospect.email;
  const resolvedPhone = normalizedPhone ?? prospect.phone;

  return {
    cached: false,
    found: Boolean(resolvedEmail || resolvedPhone),
    email: resolvedEmail,
    emailSource: normalizedEmail ? emailSource : prospect.emailSource,
    phone: resolvedPhone,
    phoneSource: normalizedPhone ? phoneSource : prospect.phoneSource,
    websiteUrl: prospect.websiteUrl ?? firstWebsite,
    contactInfoFetchedAt: fetchedAt,
  };
}

/**
 * Internal lazy contact-info lookup used when starting LinkedIn outreach.
 * Uses a standalone contact-only provider call and caches results on the prospect.
 */
export const fetchLinkedInProspectContactInfoInternal = internalAction({
  args: {
    prospectId: v.id("prospects"),
    force: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args
  ): Promise<LinkedInProspectContactInfoResult | null> => {
    const prospect = await ctx.runQuery(
      internal.prospects.getProspectInternal,
      {
        prospectId: args.prospectId,
      }
    );
    if (!prospect || prospect.platform !== "linkedin") {
      return null;
    }

    return await fetchAndCacheLinkedInProspectContactInfo(ctx, prospect, {
      force: args.force,
    });
  },
});

/**
 * On-demand LinkedIn contact-info lookup for the prospect profile panel.
 * Authenticates ownership, runs a contact-only fetch (never `/profile/full`),
 * and caches the result on the prospect document.
 */
export const getProspectContactInfo = action({
  args: {
    prospectId: v.id("prospects"),
    force: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args
  ): Promise<LinkedInProspectContactInfoResult | null> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return null;
    }

    return await fetchAndCacheLinkedInProspectContactInfo(ctx, prospect, {
      force: args.force,
    });
  },
});

export const getLinkedInProfilePostsPage = action({
  args: {
    prospectId: v.id("prospects"),
    profileUrn: v.string(),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: linkedinProfilePostsPageResultValidator,
  handler: async (ctx, args): Promise<LinkedInProfilePostsPageResult> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return { posts: [], nextCursor: null };
    }
    const prospectIdentity = getProspectLinkedInIdentity(prospect);
    const activityActor = toLinkedInActivityActor(prospectIdentity);

    try {
      const companyId =
        prospectIdentity.entityType === "company"
          ? (normalizeLinkedInCompanyId(args.profileUrn) ??
            normalizeLinkedInCompanyId(prospectIdentity.providerId))
          : undefined;
      if (prospectIdentity.entityType === "company") {
        if (!companyId) {
          return { posts: [], nextCursor: null };
        }
        if (isTregLinkedInProvider()) {
          const tregPage = await fetchTregLinkedInCompanyPosts(ctx, {
            companyId,
            companyUniversalName: prospectIdentity.username ?? undefined,
            cursor: args.cursor,
          });
          return {
            posts: tregPage.posts.map((post) =>
              toUnifiedLinkedInProfilePost(post, activityActor)
            ),
            nextCursor: tregPage.nextCursor,
          };
        }
        const start = Math.max(0, Number.parseInt(args.cursor ?? "0", 10) || 0);
        const result = await requestLinkdApiData<{
          posts?: LinkedInProfilePost[];
        }>(ctx, {
          path: "/api/v1/companies/company/posts",
          query: {
            id: companyId,
            start,
          },
          consumer: `linkedin.getCompanyPosts:${companyId}:${start}`,
        });
        const posts = Array.isArray(result.posts)
          ? result.posts.map((post) =>
              toUnifiedLinkedInProfilePost(post, activityActor)
            )
          : [];

        return {
          posts,
          nextCursor: posts.length > 0 ? String(start + posts.length) : null,
        };
      }

      const page = await ctx.runAction(
        internal.integrations.linkedin.getProfilePosts.getProfilePostsInternal,
        {
          urn: args.profileUrn,
          cursor: args.cursor,
        }
      );

      return {
        posts: Array.isArray(page?.posts)
          ? page.posts.map((post: LinkedInProfilePost) =>
              toUnifiedLinkedInProfilePost(post, activityActor)
            )
          : [],
        nextCursor:
          typeof page?.nextCursor === "string" ? page.nextCursor : null,
      };
    } catch (error) {
      return getUnavailableLinkedInProfilePostsPage(
        `prospect:${args.prospectId}`,
        error
      );
    }
  },
});

/**
 * Resolves the native preview attached to a LinkedIn DM. LinkedIn post pages
 * do not reliably expose Open Graph metadata, so message previews must use the
 * authenticated provider post lookup instead of the generic link renderer.
 */
export const getLinkedInDmPostPreview = action({
  args: linkedinDmPostPreviewArgsValidator,
  returns: v.union(v.null(), unifiedPostValidator),
  handler: async (ctx, args): Promise<UnifiedPost | null> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) return null;

    const reference = resolveLinkedInPostReference({
      postData: { platform: "linkedin", url: args.postUrl },
    });
    if (!reference.resolvedPostId) return null;

    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      { userId }
    );
    if (!storedAccount || storedAccount.status !== "connected") return null;

    try {
      const post = await getLinkedInPost({
        accountId: storedAccount.accountId,
        postId: reference.resolvedPostId,
      });
      return toUnifiedLinkedInPost(
        post,
        reference.resolvedPostId,
        reference.socialId
      );
    } catch (error) {
      console.warn(
        "[LinkedIn] Could not resolve DM post preview",
        getLinkedInFailure(error).classification
      );
      return null;
    }
  },
});

/**
 * Resolve one inbound LinkedIn message attachment after checking prospect,
 * conversation, message, and attachment ownership. Provider bytes are cached
 * briefly in Convex storage so expiring/provider-only URLs never enter the
 * durable conversation model.
 */
export const getLinkedInConversationAttachment = action({
  args: {
    prospectId: v.id("prospects"),
    messageId: v.string(),
    attachmentId: v.string(),
  },
  returns: platformConversationMediaUrlValidator,
  handler: async (ctx, args): Promise<PlatformConversationMediaUrlResult> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      throw new Error("LinkedIn profile not found or not authorized.");
    }

    const snapshot: any = await ctx.runQuery(
      internal.platformConversations.getConversationSnapshotInternal,
      {
        userId,
        platform: "linkedin",
        prospectId: args.prospectId,
        messageLimit: 1,
      }
    );
    const conversationId = snapshot?.conversation?.conversationId;
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      throw new Error("LinkedIn conversation is not available.");
    }
    const message = await ctx.runQuery(
      internal.platformConversations.getConversationMessageInternal,
      {
        userId,
        conversationId,
        messageId: args.messageId.trim(),
      }
    );
    const attachment = Array.isArray(message?.attachments)
      ? message.attachments.find(
          (candidate: LinkedInConversationAttachmentSummary) =>
            candidate.id === args.attachmentId.trim()
        )
      : undefined;
    if (!message || !attachment) {
      throw new Error("LinkedIn message attachment was not found.");
    }
    const providerMessageId = resolveUnipileMediaMessageId(message);

    const storedAccount = await getConnectedLinkedInAccountOrThrow(ctx, userId);
    if (snapshot.conversation.accountId !== storedAccount.accountId) {
      throw new Error("LinkedIn conversation account does not match.");
    }

    const cacheKey = buildPlatformConversationMediaCacheKey({
      platform: "linkedin",
      conversationId,
      providerMessageId,
      attachmentId: args.attachmentId,
    });
    const now = getCurrentUTCTimestamp();
    const cached: {
      storageId: Id<"_storage">;
      contentType: string;
      fileName?: string;
      size: number;
      encrypted: boolean;
      expiresAt: number;
    } | null = await ctx.runQuery(
      internal.platformConversationMedia.getCachedMediaInternal,
      { userId, cacheKey, now }
    );
    if (cached) {
      const url: string | null = await ctx.storage.getUrl(cached.storageId);
      if (url) {
        return {
          url,
          contentType: cached.contentType,
          fileName: cached.fileName,
          size: cached.size,
          encrypted: cached.encrypted,
          expiresAt: cached.expiresAt,
        };
      }
    }

    const blob = await getLinkedInMessageAttachment({
      accountId: storedAccount.accountId,
      messageId: providerMessageId,
      attachmentId: args.attachmentId.trim(),
    });
    assertCacheableProviderMedia({ size: blob.size });
    const contentType =
      blob.type.trim().toLowerCase() ||
      attachment.mimeType?.trim().toLowerCase() ||
      "application/octet-stream";
    const fileName = sanitizeProviderMediaFileName(attachment.fileName);
    const storageId = await ctx.storage.store(
      blob.type ? blob : new Blob([blob], { type: contentType })
    );
    const expiresAt = now + PLATFORM_CONVERSATION_MEDIA_CACHE_TTL_MS;
    let stored: {
      storageId: Id<"_storage">;
      contentType: string;
      fileName?: string;
      size: number;
      encrypted: boolean;
      expiresAt: number;
    };
    try {
      stored = await ctx.runMutation(
        internal.platformConversationMedia.storeCachedMediaInternal,
        {
          userId,
          prospectId: args.prospectId,
          platform: "linkedin",
          conversationId,
          cacheKey,
          providerMessageId,
          attachmentId: args.attachmentId.trim(),
          storageId,
          contentType,
          fileName,
          size: blob.size,
          encrypted: false,
          expiresAt,
        }
      );
    } catch (error) {
      await ctx.storage.delete(storageId);
      throw error;
    }

    const url: string | null = await ctx.storage.getUrl(stored.storageId);
    if (!url) {
      throw new Error("LinkedIn attachment cache URL is unavailable.");
    }
    return {
      url,
      contentType: stored.contentType,
      fileName: stored.fileName,
      size: stored.size,
      encrypted: stored.encrypted,
      expiresAt: stored.expiresAt,
    };
  },
});

export const getLinkedInIdentityProfilePostsPage = action({
  args: {
    identity: linkedinProfileIdentityValidator,
    profileUrn: v.string(),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: linkedinProfilePostsPageResultValidator,
  handler: async (ctx, args): Promise<LinkedInProfilePostsPageResult> => {
    await getCurrentUserId(ctx);

    try {
      if (args.identity.entityType === "company") {
        const companyId =
          normalizeLinkedInCompanyId(args.profileUrn) ??
          normalizeLinkedInCompanyId(args.identity.providerId);
        if (!companyId) {
          return { posts: [], nextCursor: null };
        }

        if (isTregLinkedInProvider()) {
          const tregPage = await fetchTregLinkedInCompanyPosts(ctx, {
            companyId,
            companyUniversalName: args.identity.username ?? undefined,
            cursor: args.cursor,
          });
          const activityActor = toLinkedInActivityActor(args.identity);
          return {
            posts: tregPage.posts.map((post) =>
              toUnifiedLinkedInProfilePost(post, activityActor)
            ),
            nextCursor: tregPage.nextCursor,
          };
        }

        const start = Math.max(0, Number.parseInt(args.cursor ?? "0", 10) || 0);
        const result = await requestLinkdApiData<{
          posts?: LinkedInProfilePost[];
        }>(ctx, {
          path: "/api/v1/companies/company/posts",
          query: {
            id: companyId,
            start,
          },
          consumer: `linkedin.getCompanyPosts:${companyId}:${start}`,
        });
        const activityActor = toLinkedInActivityActor(args.identity);
        const posts = Array.isArray(result.posts)
          ? result.posts.map((post) =>
              toUnifiedLinkedInProfilePost(post, activityActor)
            )
          : [];

        return {
          posts,
          nextCursor: posts.length > 0 ? String(start + posts.length) : null,
        };
      }

      const page = await ctx.runAction(
        internal.integrations.linkedin.getProfilePosts.getProfilePostsInternal,
        {
          urn: args.profileUrn,
          cursor: args.cursor,
        }
      );

      return {
        posts: Array.isArray(page?.posts)
          ? page.posts.map((post: LinkedInProfilePost) =>
              toUnifiedLinkedInProfilePost(
                post,
                toLinkedInActivityActor(args.identity)
              )
            )
          : [],
        nextCursor:
          typeof page?.nextCursor === "string" ? page.nextCursor : null,
      };
    } catch (error) {
      return getUnavailableLinkedInProfilePostsPage(
        `identity:${args.identity.entityType}`,
        error
      );
    }
  },
});

async function buildLinkedInPostThreadContext(args: {
  ctx: any;
  userId: Id<"users"> | null;
  prospect?: any | null;
  postId?: string;
  postData?: unknown;
  sort: LinkedInCommentSort;
  cursor?: string;
  limit?: number;
}): Promise<LinkedInPostThreadContext> {
  const sourcePost =
    args.postData ??
    (args.prospect
      ? findSourceLinkedInPostInProspect(args.prospect, args.postId)
      : undefined);
  const baseReference = resolveLinkedInPostReference({
    explicitPostId: args.postId,
    postData: sourcePost,
  });
  const fallbackResolvedPostId =
    baseReference.resolvedPostId ?? args.postId ?? "linkedin-post";
  const storedAccount = args.userId
    ? await args.ctx.runQuery(
        internalLinkedInStore.getLinkedInAccountForUserInternal,
        {
          userId: args.userId,
        }
      )
    : null;
  const viewerIds = getViewerProfileIdentifiers(storedAccount);

  const fallbackPost =
    toUnifiedLinkedInPost(
      sourcePost,
      fallbackResolvedPostId,
      baseReference.socialId
    ) ??
    ({
      id: fallbackResolvedPostId,
      platform: "linkedin",
      author: { name: "LinkedIn user" },
      text: "",
      createdAt: Date.now(),
      raw: isObjectRecord(sourcePost) ? sourcePost : undefined,
    } as UnifiedPost);

  const fallbackToReadOnly = async (warningMessage?: string) => {
    if (!baseReference.readUrn) {
      return {
        resolvedPost: fallbackPost,
        resolvedPostId: fallbackResolvedPostId,
        permissions: {
          canComment: false,
          canReact: false,
        },
        eligibility: buildThreadEligibility({
          enabled: false,
          reasonCode: storedAccount ? "missing_post_id" : "missing_connection",
          reasonLabel: storedAccount
            ? "This LinkedIn post is missing a stable identifier for comments."
            : "Connect LinkedIn to comment or reply.",
        }),
        topLevelComments: normalizeLinkedInCommentPage({
          items: [],
          cursor: null,
          sort: args.sort,
          source: "linkdapi",
        }),
        warning: warningMessage
          ? ({
              code: "read_only_fallback",
              message: warningMessage,
            } as const)
          : storedAccount
            ? ({
                code: "read_only_fallback",
                message:
                  "Showing read-only LinkedIn comments because connected-account sync is unavailable.",
              } as const)
            : undefined,
        source: "linkdapi" as const,
      } satisfies LinkedInPostThreadContext;
    }

    const response = await args.ctx.runAction(
      (internal as any).integrations.linkedin.getPostComments.getPostComments,
      {
        urn: baseReference.readUrn,
        cursor: args.cursor,
        count: args.limit ?? 10,
        start: args.cursor ? undefined : 0,
      }
    );
    const normalizedItems = Array.isArray(response?.comments)
      ? response.comments
          .map((comment: Record<string, unknown>) =>
            normalizeLinkdApiComment({
              comment,
              resolvedPostId: fallbackResolvedPostId,
              viewerIds,
            })
          )
          .filter(
            (
              comment: LinkedInPostComment | null
            ): comment is LinkedInPostComment => comment !== null
          )
      : [];

    return {
      resolvedPost: fallbackPost,
      resolvedPostId: fallbackResolvedPostId,
      permissions: {
        canComment: false,
        canReact: false,
      },
      eligibility: buildThreadEligibility({
        enabled: false,
        reasonCode: storedAccount ? "missing_connection" : "missing_connection",
        reasonLabel: storedAccount
          ? "Connected-account commenting is unavailable right now."
          : "Connect LinkedIn to comment or reply.",
      }),
      topLevelComments: normalizeLinkedInCommentPage({
        items: normalizedItems,
        cursor: typeof response?.cursor === "string" ? response.cursor : null,
        totalItems: normalizedItems.length,
        sort: args.sort,
        source: "linkdapi",
      }),
      warning: warningMessage
        ? ({
            code: "read_only_fallback",
            message: warningMessage,
          } as const)
        : !storedAccount
          ? undefined
          : ({
              code: "read_only_fallback",
              message:
                "Showing read-only LinkedIn comments because connected-account sync is unavailable.",
            } as const),
      source: "linkdapi" as const,
    };
  };

  if (!storedAccount || storedAccount.status !== "connected") {
    return await fallbackToReadOnly();
  }

  if (!baseReference.resolvedPostId) {
    return await fallbackToReadOnly(
      "This LinkedIn post is missing the stable id required for comment sync."
    );
  }

  try {
    const cachedCanComment = getLinkedInPostCanComment(sourcePost);
    const cachedCanReact = getLinkedInPostCanReact(sourcePost);
    const cachedCanShare = getLinkedInPostCanShare(sourcePost);
    const shouldFetchPost =
      !baseReference.socialId ||
      cachedCanComment === undefined ||
      cachedCanReact === undefined;
    const cachedRawPost =
      isObjectRecord(sourcePost) && isObjectRecord(sourcePost.raw)
        ? sourcePost.raw
        : sourcePost;
    const post = shouldFetchPost
      ? await getLinkedInPost({
          accountId: storedAccount.accountId,
          postId: baseReference.resolvedPostId,
        })
      : cachedRawPost;
    const resolvedSocialId =
      getStringValue((post as Record<string, unknown> | null)?.social_id) ??
      baseReference.socialId ??
      getStringValue((post as Record<string, unknown> | null)?.id) ??
      baseReference.resolvedPostId;
    const resolvedPost =
      toUnifiedLinkedInPost(
        isObjectRecord(sourcePost) ? { ...sourcePost, raw: post } : post,
        baseReference.resolvedPostId,
        resolvedSocialId
      ) ?? fallbackPost;

    const comments = await listLinkedInPostComments({
      accountId: storedAccount.accountId,
      postId: resolvedSocialId,
      cursor: args.cursor,
      limit: args.limit ?? 10,
      sortBy: args.sort,
    });
    const normalizedItems = Array.isArray(comments.items)
      ? comments.items
          .map((comment: LinkedInUnipileComment) =>
            normalizeLinkedInUnipileComment({
              comment,
              viewerIds,
            })
          )
          .filter((comment): comment is LinkedInPostComment => comment !== null)
      : [];

    const postPermissions =
      isObjectRecord(post) && isObjectRecord(post.permissions)
        ? post.permissions
        : null;
    const canComment =
      cachedCanComment ??
      (!postPermissions || postPermissions.can_post_comments !== false);
    const canReact =
      cachedCanReact ??
      (!postPermissions || postPermissions.can_react !== false);
    const canShare =
      cachedCanShare ??
      (postPermissions
        ? (postPermissions.can_share as boolean | undefined)
        : undefined);

    return {
      resolvedPost,
      resolvedPostId: baseReference.resolvedPostId,
      resolvedSocialId,
      permissions: {
        canComment,
        canReact,
        canShare,
      },
      eligibility: canComment
        ? buildThreadEligibility({
            enabled: true,
            reasonCode: "eligible",
            reasonLabel: "Commenting available on LinkedIn.",
          })
        : buildThreadEligibility({
            enabled: false,
            reasonCode: "comments_disabled",
            reasonLabel: "Comments are disabled on this LinkedIn post.",
          }),
      topLevelComments: normalizeLinkedInCommentPage({
        items: normalizedItems,
        cursor: typeof comments.cursor === "string" ? comments.cursor : null,
        totalItems:
          typeof comments.total_items === "number"
            ? comments.total_items
            : null,
        sort: args.sort,
        source: "unipile",
      }),
      source: "unipile",
    };
  } catch (error) {
    const failure = getLinkedInFailure(error);
    return await fallbackToReadOnly(failure.message);
  }
}

export const getLinkedInPostThreadContext = action({
  args: {
    prospectId: v.optional(v.id("prospects")),
    postId: v.optional(v.string()),
    postData: v.optional(v.any()),
    sort: v.optional(
      v.union(v.literal("MOST_RELEVANT"), v.literal("MOST_RECENT"))
    ),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<LinkedInPostThreadContext> => {
    const userId = await getCurrentUserIdOptional(ctx);
    const prospect =
      userId && args.prospectId
        ? await getOwnedLinkedInProspectForUser(ctx, userId, args.prospectId)
        : null;

    return await buildLinkedInPostThreadContext({
      ctx,
      userId,
      prospect,
      postId: args.postId,
      postData: args.postData,
      sort: args.sort ?? "MOST_RELEVANT",
      cursor: args.cursor,
      limit: args.limit,
    });
  },
});

export const getLinkedInCommentReplies = action({
  args: {
    prospectId: v.optional(v.id("prospects")),
    postId: v.optional(v.string()),
    postData: v.optional(v.any()),
    commentId: v.string(),
    sort: v.optional(
      v.union(v.literal("MOST_RELEVANT"), v.literal("MOST_RECENT"))
    ),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    page: LinkedInCommentPage;
    resolvedPostId: string;
    resolvedSocialId?: string;
    warning?: LinkedInPostThreadContext["warning"];
  }> => {
    const userId = await getCurrentUserIdOptional(ctx);
    if (!userId) {
      return {
        page: normalizeLinkedInCommentPage({
          items: [],
          cursor: null,
          sort: args.sort ?? "MOST_RELEVANT",
          source: "linkdapi" as const,
        }),
        resolvedPostId: args.postId ?? "linkedin-post",
        warning: {
          code: "read_only_fallback",
          message: "Replies require a connected LinkedIn account.",
        },
      };
    }

    const prospect = args.prospectId
      ? await getOwnedLinkedInProspectForUser(ctx, userId, args.prospectId)
      : null;
    const storedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountForUserInternal,
      {
        userId,
      }
    );
    const baseReference = resolveLinkedInPostReference({
      explicitPostId: args.postId,
      postData:
        args.postData ??
        (prospect
          ? findSourceLinkedInPostInProspect(prospect, args.postId)
          : undefined),
    });
    const resolvedPostId =
      baseReference.resolvedPostId ?? args.postId ?? "linkedin-post";

    if (!storedAccount || storedAccount.status !== "connected") {
      return {
        page: normalizeLinkedInCommentPage({
          items: [],
          cursor: null,
          sort: args.sort ?? "MOST_RELEVANT",
          source: "linkdapi",
        }),
        resolvedPostId,
        warning: {
          code: "read_only_fallback",
          message: "Replies require a connected LinkedIn account.",
        },
      };
    }

    const resolvedSocialId = baseReference.socialId;
    const post = resolvedSocialId
      ? null
      : await getLinkedInPost({
          accountId: storedAccount.accountId,
          postId: resolvedPostId,
        });
    const effectiveSocialId =
      resolvedSocialId ??
      getStringValue(post?.social_id) ??
      getStringValue(post?.id) ??
      resolvedPostId;
    const viewerIds = getViewerProfileIdentifiers(storedAccount);
    const response = await listLinkedInPostComments({
      accountId: storedAccount.accountId,
      postId: effectiveSocialId,
      commentId: args.commentId,
      cursor: args.cursor,
      limit: args.limit ?? 10,
      sortBy: args.sort ?? "MOST_RELEVANT",
    });

    return {
      page: normalizeLinkedInCommentPage({
        items: (Array.isArray(response.items)
          ? response.items
              .map((comment) =>
                normalizeLinkedInUnipileComment({
                  comment,
                  viewerIds,
                })
              )
              .filter(
                (comment): comment is LinkedInPostComment => comment !== null
              )
          : []
        ).map((comment) => ({
          ...comment,
          parentCommentId: args.commentId,
        })),
        cursor: typeof response.cursor === "string" ? response.cursor : null,
        totalItems:
          typeof response.total_items === "number"
            ? response.total_items
            : null,
        sort: args.sort ?? "MOST_RELEVANT",
        source: "unipile" as const,
      }),
      resolvedPostId,
      resolvedSocialId: effectiveSocialId,
    };
  },
});

async function resolveLinkedInPostMutationTarget(args: {
  ctx: ActionCtx;
  userId: Id<"users">;
  prospectId?: Id<"prospects">;
  postId: string;
  postData?: unknown;
}): Promise<LinkedInPostMutationTarget> {
  const prospect = args.prospectId
    ? await getOwnedLinkedInProspectForUser(
        args.ctx,
        args.userId,
        args.prospectId
      )
    : null;
  const sourcePost =
    args.postData ??
    (prospect
      ? findSourceLinkedInPostInProspect(prospect, args.postId)
      : undefined);
  const baseReference = resolveLinkedInPostReference({
    explicitPostId: args.postId,
    postData: sourcePost,
  });
  const resolvedPostId = baseReference.resolvedPostId ?? args.postId;
  const storedAccount: LinkedInStoredAccount =
    await getConnectedLinkedInAccountOrThrow(args.ctx, args.userId);
  let post: Awaited<ReturnType<typeof getLinkedInPost>> | null = null;
  let resolvedSocialId =
    baseReference.socialId ?? baseReference.resolvedPostId ?? args.postId;

  if (!baseReference.socialId) {
    post = await getLinkedInPost({
      accountId: storedAccount.accountId,
      postId: resolvedPostId,
    });
    resolvedSocialId =
      getStringValue(post.social_id) ??
      baseReference.socialId ??
      getStringValue(post.id) ??
      resolvedPostId;
  }

  return {
    prospect,
    sourcePost,
    storedAccount,
    post,
    resolvedPostId,
    resolvedSocialId,
  };
}

export const resolveLinkedInPostSocialIdInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    postId: v.string(),
  },
  returns: v.object({
    resolvedPostId: v.string(),
    resolvedSocialId: v.string(),
  }),
  handler: async (ctx, args) => {
    const target = await resolveLinkedInPostMutationTarget({
      ctx,
      userId: args.userId,
      prospectId: args.prospectId,
      postId: args.postId,
    });
    return {
      resolvedPostId: target.resolvedPostId,
      resolvedSocialId: target.resolvedSocialId,
    };
  },
});

function normalizeLinkedInViewerReaction(value?: string | null) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim().toLowerCase()
    : undefined;
}

function getLinkedInEngagementPostKeys(args: {
  postId?: string;
  resolvedPostId?: string;
  resolvedSocialId?: string;
}) {
  return Array.from(
    new Set(
      [args.postId, args.resolvedPostId, args.resolvedSocialId]
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .filter((value) => value.length > 0)
    )
  );
}

export const sendLinkedInPostComment = action({
  args: {
    prospectId: v.optional(v.id("prospects")),
    postId: v.string(),
    postData: v.optional(v.any()),
    text: v.string(),
    parentCommentId: v.optional(v.string()),
    mediaUrls: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<SendLinkedInPostCommentResult> => {
    const startedAt = Date.now();
    const userId = await getCurrentUserId(ctx);
    const {
      prospect,
      sourcePost,
      storedAccount,
      post,
      resolvedPostId,
      resolvedSocialId,
    } = await resolveLinkedInPostMutationTarget({
      ctx,
      userId,
      prospectId: args.prospectId,
      postId: args.postId,
      postData: args.postData,
    });

    const result = await commentOnLinkedInPost({
      accountId: storedAccount.accountId,
      postId: resolvedSocialId,
      text: args.text,
      commentId: args.parentCommentId,
      mediaUrls: args.mediaUrls,
    });
    const createdCommentId =
      typeof (result as { comment_id?: unknown })?.comment_id === "string"
        ? ((result as { comment_id?: string }).comment_id ?? undefined)
        : undefined;

    if (prospect) {
      const normalizedPost =
        toUnifiedLinkedInPost(
          sourcePost ?? post ?? { id: resolvedPostId },
          resolvedPostId,
          resolvedSocialId
        ) ?? undefined;
      await ctx.runMutation(
        internal.interactions.upsertLinkedInCommentInteractionInternal,
        {
          userId,
          prospectId: prospect._id,
          sourcePostId: resolvedSocialId,
          replyPostId:
            createdCommentId ?? `${resolvedSocialId}:comment:${Date.now()}`,
          threadId: resolvedSocialId,
          sourcePostData: normalizedPost,
          sourceUrl: normalizedPost?.url,
          replyText: args.text.trim(),
          interactionType: args.parentCommentId
            ? "comment_reply_posted"
            : "comment_posted",
          origin: "manual_reacherx",
          discoveredVia: "action_request",
          status: "active",
          direction: "outgoing",
          discoveredAt: Date.now(),
          lastSeenAt: Date.now(),
        }
      );

      await ctx.runMutation(
        (internal as any).outreachRecovery.startLinkedInCommentReplyMonitor,
        {
          userId,
          prospectId: prospect._id,
          sourcePostId: resolvedSocialId,
          commentId: createdCommentId,
          parentCommentId: args.parentCommentId,
          expectedText: args.text.trim(),
        }
      );
    }

    await ctx.runMutation(
      internal.linkedinEngagement.upsertPostEngagementInternal,
      {
        userId,
        postKeys: getLinkedInEngagementPostKeys({
          postId: args.postId,
          resolvedPostId,
          resolvedSocialId,
        }),
        ...(prospect ? { prospectId: prospect._id } : {}),
        commented: true,
      }
    );

    logLinkedInWriteTiming("comment_post", startedAt, {
      hasProspect: Boolean(prospect),
      isReply: Boolean(args.parentCommentId),
      hasMedia: (args.mediaUrls?.length ?? 0) > 0,
    });
    return {
      success: true as const,
      commentId: createdCommentId,
      resolvedPostId,
      resolvedSocialId,
      postedAt: new Date().toISOString(),
    };
  },
});

export const likeLinkedInPost = action({
  args: {
    prospectId: v.optional(v.id("prospects")),
    postId: v.string(),
    postData: v.optional(v.any()),
    currentViewerReaction: v.optional(v.string()),
    reactionType: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<LinkedInReactionResult> => {
    const startedAt = Date.now();
    const userId = await getCurrentUserId(ctx);
    const reactionType =
      normalizeLinkedInReactionType(args.reactionType) ?? "like";
    const previousViewerReaction = normalizeLinkedInViewerReaction(
      args.currentViewerReaction
    );
    const {
      storedAccount,
      post,
      sourcePost,
      resolvedPostId,
      resolvedSocialId,
    } = await resolveLinkedInPostMutationTarget({
      ctx,
      userId,
      prospectId: args.prospectId,
      postId: args.postId,
      postData: args.postData,
    });

    const canReact =
      getLinkedInPostCanReact(sourcePost) ?? post?.permissions?.can_react;
    if (canReact === false) {
      throwAppError(
        "FORBIDDEN",
        "Reactions are disabled on this LinkedIn post."
      );
    }

    await reactToLinkedInPost({
      accountId: storedAccount.accountId,
      postId: resolvedSocialId,
      reactionType,
    });

    const sourceReactionCount =
      typeof (sourcePost as UnifiedPost | undefined)?.metrics?.reactions ===
      "number"
        ? (sourcePost as UnifiedPost).metrics?.reactions
        : typeof post?.reaction_counter === "number"
          ? post.reaction_counter
          : undefined;
    const viewerReaction = previousViewerReaction ? undefined : reactionType;
    const reactionCount =
      typeof sourceReactionCount === "number"
        ? Math.max(0, sourceReactionCount + (previousViewerReaction ? -1 : 1))
        : undefined;

    await ctx.runMutation(
      internal.linkedinEngagement.upsertPostEngagementInternal,
      {
        userId,
        postKeys: getLinkedInEngagementPostKeys({
          postId: args.postId,
          resolvedPostId,
          resolvedSocialId,
        }),
        ...(args.prospectId ? { prospectId: args.prospectId } : {}),
        viewerReaction: viewerReaction ?? null,
        ...(reactionCount !== undefined ? { reactionCount } : {}),
      }
    );

    logLinkedInWriteTiming("post_reaction", startedAt, {
      removingReaction: Boolean(previousViewerReaction),
    });
    return {
      success: true as const,
      resolvedPostId,
      resolvedSocialId,
      reactionType,
      viewerReaction,
      reactionCount,
    };
  },
});

export const likeLinkedInComment = action({
  args: {
    prospectId: v.optional(v.id("prospects")),
    postId: v.string(),
    postData: v.optional(v.any()),
    commentId: v.string(),
    parentCommentId: v.optional(v.string()),
    currentViewerReaction: v.optional(v.string()),
    reactionType: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<LinkedInCommentReactionResult> => {
    const startedAt = Date.now();
    const userId = await getCurrentUserId(ctx);
    const reactionType =
      normalizeLinkedInReactionType(args.reactionType) ?? "like";
    const previousViewerReaction = normalizeLinkedInViewerReaction(
      args.currentViewerReaction
    );
    const { storedAccount, resolvedPostId, resolvedSocialId } =
      await resolveLinkedInPostMutationTarget({
        ctx,
        userId,
        prospectId: args.prospectId,
        postId: args.postId,
        postData: args.postData,
      });

    await reactToLinkedInPost({
      accountId: storedAccount.accountId,
      postId: resolvedSocialId,
      commentId: args.commentId,
      reactionType,
    });

    logLinkedInWriteTiming("comment_reaction", startedAt, {
      removingReaction: Boolean(previousViewerReaction),
      isReplyReaction: Boolean(args.parentCommentId),
    });
    return {
      success: true as const,
      resolvedPostId,
      resolvedSocialId,
      commentId: args.commentId,
      reactionType,
      viewerReaction: previousViewerReaction ? undefined : reactionType,
      reactionCount: undefined,
    };
  },
});

export const inviteLinkedInProspect = action({
  args: {
    prospectId: v.id("prospects"),
    message: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<InviteLinkedInProspectResult> => {
    const userId = await getCurrentUserId(ctx);
    return await ctx.runAction(
      internalLinkedInApi.sendLinkedInInvitationInternal,
      {
        userId,
        prospectId: args.prospectId,
        message: args.message,
      }
    );
  },
});

export const submitLinkedInActionForThread = internalAction({
  args: {
    threadId: v.string(),
    actionKey: v.union(
      v.literal("linkedin_send_message"),
      v.literal("linkedin_send_message_existing_conversation"),
      v.literal("linkedin_invite_user"),
      v.literal("linkedin_react_to_post"),
      v.literal("linkedin_comment_on_post")
    ),
    postId: v.optional(v.string()),
    text: v.optional(v.string()),
    mediaUrls: v.optional(v.array(v.string())),
    mediaUploadIds: v.optional(v.array(v.id("mediaUploads"))),
    mediaDescriptions: v.optional(v.array(v.string())),
    mediaKinds: v.optional(v.array(twitterMediaKindValidator)),
    reactionType: v.optional(v.string()),
    targetLabel: v.optional(v.string()),
    context: v.optional(v.string()),
    replaceExistingPending: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<SubmitLinkedInActionResult> => {
    const threadContext = await resolveLinkedInThreadContext(
      ctx,
      args.threadId
    );
    if (!threadContext.prospectId || !threadContext.prospect) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        title: "LinkedIn action unavailable",
        message: "LinkedIn actions require a profile in the current thread.",
        error: "Missing profile context for LinkedIn action.",
      };
    }

    const destination =
      args.actionKey === "linkedin_comment_on_post"
        ? ({ platform: "linkedin", surface: "comment" } as const)
        : args.actionKey === "linkedin_send_message" ||
            args.actionKey === "linkedin_send_message_existing_conversation"
          ? ({ platform: "linkedin", surface: "dm" } as const)
          : null;
    if ((args.mediaUrls?.length ?? 0) > 0) {
      if (!destination || !threadContext.workspaceId) {
        return {
          success: false,
          executed: false,
          pendingApproval: false,
          actionKey: args.actionKey,
          title: "Attachment unavailable",
          message: "Attachments are not supported for this LinkedIn action.",
          error: "Unsupported attachment context",
        };
      }
      try {
        const media: ResolvedOutreachMedia[] = await ctx.runQuery(
          internal.workspaceAttachments.resolveAndValidateOutreachMediaInternal,
          {
            userId: threadContext.userId,
            workspaceId: threadContext.workspaceId,
            destination,
            mediaUrls: args.mediaUrls ?? [],
            mediaUploadIds: args.mediaUploadIds,
          }
        );
        args.mediaUrls = media.map((attachment) => attachment.url);
        args.mediaUploadIds = media.map((attachment) => attachment.uploadId);
        args.mediaKinds = media.map((attachment) => attachment.kind);
      } catch (error) {
        const message =
          getMediaCapabilityErrorMessage(error) ??
          "The selected attachment could not be verified for this LinkedIn action.";
        return {
          success: false,
          executed: false,
          pendingApproval: false,
          actionKey: args.actionKey,
          title: "Attachment unavailable",
          message,
          error: message,
        };
      }
    }

    const metadata = getTwitterActionCatalogEntry(args.actionKey);
    const prospect = threadContext.prospect;
    const targetLabel = args.targetLabel ?? getLinkedInProspectLabel(prospect);
    const draftContent = args.text?.trim() || undefined;
    const description = buildLinkedInActionDescription({
      actionKey: args.actionKey,
      text: draftContent,
      context: args.context,
    });
    const title = getLinkedInActionTitle({
      actionKey: args.actionKey,
      targetLabel,
    });
    const normalizedReactionType = normalizeLinkedInReactionType(
      args.reactionType
    );
    const sourcePostData = findSourceLinkedInPostInProspect(
      prospect,
      args.postId
    );
    const validationError = getLinkedInActionDraftValidationError({
      actionKey: args.actionKey,
      text: draftContent,
      mediaUrls: args.mediaUrls,
    });
    if (validationError) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title,
        message: validationError,
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        targetTweetId: args.postId,
        sourcePostData,
        sourceContext: args.context,
        draftContent,
        error: validationError,
      };
    }

    let connectionError: string | undefined;
    try {
      await getConnectedLinkedInAccountOrThrow(ctx, threadContext.userId);
    } catch (error) {
      connectionError =
        error instanceof Error ? error.message : "LinkedIn is not connected.";
    }
    if (connectionError) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title: "LinkedIn action unavailable",
        message: connectionError,
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        targetTweetId: args.postId,
        sourcePostData,
        sourceContext: args.context,
        draftContent,
        error: connectionError,
      };
    }

    const panelContext = await resolveProspectLinkedInPanelContext(
      ctx,
      threadContext.userId,
      threadContext.prospectId
    );
    const prospectIdentity = getProspectLinkedInIdentity(prospect);

    if (
      (args.actionKey === "linkedin_send_message" ||
        args.actionKey === "linkedin_send_message_existing_conversation") &&
      !panelContext?.eligibility.enabled
    ) {
      const reason =
        panelContext?.eligibility.reasonLabel ??
        "LinkedIn messaging is unavailable right now.";
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title: "LinkedIn message unavailable",
        message: reason,
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        sourceContext: args.context,
        draftContent,
        error: reason,
      };
    }

    if (
      args.actionKey === "linkedin_send_message_existing_conversation" &&
      !panelContext?.conversationId
    ) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title: "LinkedIn message unavailable",
        message:
          "No LinkedIn conversation exists yet. Open the LinkedIn DM panel to sync it first, or use a new-message action.",
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        sourceContext: args.context,
        draftContent,
        error: "Missing LinkedIn conversation id.",
      };
    }

    if (
      args.actionKey === "linkedin_invite_user" &&
      !prospectIdentity.providerId
    ) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title: "LinkedIn invite unavailable",
        message:
          "This profile is missing the LinkedIn provider id needed to send an invitation.",
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        sourceContext: args.context,
        draftContent,
        error: "Missing LinkedIn provider id for invite.",
      };
    }

    if (
      (args.actionKey === "linkedin_react_to_post" ||
        args.actionKey === "linkedin_comment_on_post") &&
      !args.postId
    ) {
      return {
        success: false,
        executed: false,
        pendingApproval: false,
        actionKey: args.actionKey,
        prospectId: String(threadContext.prospectId),
        title: "LinkedIn post unavailable",
        message: "A LinkedIn post id is required for this action.",
        approvalMode: metadata.approvalMode,
        riskLevel: metadata.riskLevel,
        sourceContext: args.context,
        draftContent,
        error: "Missing LinkedIn post id.",
      };
    }

    if (
      args.actionKey === "linkedin_send_message" ||
      args.actionKey === "linkedin_send_message_existing_conversation"
    ) {
      const existingPendingRequest = await ctx.runQuery(
        internal.socialActions.getPendingDmActionRequestForScope,
        {
          threadId: threadContext.threadId,
          prospectId: threadContext.prospectId,
        }
      );

      if (
        existingPendingRequest &&
        (!args.replaceExistingPending ||
          existingPendingRequest.actionKey !== args.actionKey ||
          existingPendingRequest.draftContent !== draftContent)
      ) {
        if (!args.replaceExistingPending) {
          return {
            success: true,
            executed: false,
            pendingApproval: true,
            actionKey:
              existingPendingRequest.actionKey as SubmitLinkedInActionResult["actionKey"],
            actionRequestId: String(existingPendingRequest._id),
            prospectId: String(threadContext.prospectId),
            title: existingPendingRequest.title,
            message:
              "A pending LinkedIn DM draft already exists for this person. Ask the user whether they want to replace it before updating the draft.",
            approvalMode: metadata.approvalMode,
            riskLevel: metadata.riskLevel,
            sourceContext: args.context,
            draftContent:
              existingPendingRequest.draftContent || draftContent || undefined,
            requiresReplacementConfirmation: true,
          };
        }

        await ctx.runMutation(
          internal.socialActions.updatePendingActionRequestInternal,
          {
            actionRequestId: existingPendingRequest._id,
            actionKey: args.actionKey,
            title,
            description,
            argumentsSnapshot: {
              conversationId: panelContext?.conversationId,
              postId: args.postId,
              text: draftContent,
              mediaUrls: args.mediaUrls ?? [],
              mediaUploadIds: args.mediaUploadIds ?? [],
              mediaDescriptions: args.mediaDescriptions ?? [],
              mediaKinds: args.mediaKinds ?? [],
              targetLabel,
              context: args.context,
            },
            sourcePostData,
            sourcePostId: args.postId,
            draftContent,
            notificationMessage:
              draftContent ||
              ((args.mediaUrls?.length ?? 0) > 0
                ? "Approval required for LinkedIn message with media."
                : "Approval required before sending this LinkedIn message."),
          }
        );

        return {
          success: true,
          executed: false,
          pendingApproval: true,
          actionKey: args.actionKey,
          actionRequestId: String(existingPendingRequest._id),
          prospectId: String(threadContext.prospectId),
          title,
          message:
            "Pending LinkedIn DM draft updated. It is ready for review and approval.",
          approvalMode: metadata.approvalMode,
          riskLevel: metadata.riskLevel,
          sourceContext: args.context,
          draftContent,
          replacedExisting: true,
        };
      }
    }

    const requestId = await ctx.runMutation(
      internal.socialActions.createActionRequestInternal,
      {
        userId: threadContext.userId,
        threadId: threadContext.threadId,
        prospectId: threadContext.prospectId,
        workspaceId: threadContext.workspaceId,
        provider: metadata.provider,
        actionKey: args.actionKey,
        title,
        description,
        toolSlug: metadata.toolSlug,
        toolVersion: metadata.toolVersion,
        riskLevel: metadata.riskLevel,
        approvalMode: metadata.approvalMode,
        uiArtifactType: metadata.uiArtifactType,
        entityType: metadata.entityType,
        requiresConnectedAccount: metadata.requiresConnectedAccount,
        status: "pending_approval",
        argumentsSnapshot: {
          conversationId: panelContext?.conversationId,
          postId: args.postId,
          reactionType: normalizedReactionType,
          text: draftContent,
          mediaUrls: args.mediaUrls ?? [],
          mediaUploadIds: args.mediaUploadIds ?? [],
          mediaDescriptions: args.mediaDescriptions ?? [],
          mediaKinds: args.mediaKinds ?? [],
          targetLabel,
          context: args.context,
        },
        sourcePostData,
        sourcePostId: args.postId,
        draftContent,
      }
    );

    await ctx.runMutation(
      internal.socialActions.createActionRequestNotificationInternal,
      {
        actionRequestId: requestId,
        type: "social_action_request",
        message:
          draftContent ||
          (args.actionKey === "linkedin_comment_on_post"
            ? "Approval required before posting this LinkedIn comment."
            : args.actionKey === "linkedin_react_to_post"
              ? "Approval required before reacting on LinkedIn."
              : args.actionKey === "linkedin_invite_user"
                ? "Approval required before sending this LinkedIn invitation."
                : (args.mediaUrls?.length ?? 0) > 0
                  ? "Approval required for LinkedIn message with media."
                  : "Approval required before sending this LinkedIn message."),
      }
    );

    return {
      success: true,
      executed: false,
      pendingApproval: true,
      actionKey: args.actionKey,
      actionRequestId: String(requestId),
      prospectId: String(threadContext.prospectId),
      title,
      message:
        args.actionKey === "linkedin_react_to_post"
          ? "LinkedIn reaction is ready for approval."
          : args.actionKey === "linkedin_comment_on_post"
            ? "LinkedIn comment draft is ready for review."
            : args.actionKey === "linkedin_invite_user"
              ? "LinkedIn invitation is ready for review."
              : "LinkedIn message draft is ready for review.",
      approvalMode: metadata.approvalMode,
      riskLevel: metadata.riskLevel,
      targetTweetId: args.postId,
      sourcePostData,
      sourceContext: args.context,
      draftContent,
    };
  },
});

export const createLinkedInPostActionRequest = action({
  args: {
    prospectId: v.id("prospects"),
    actionKey: v.union(
      v.literal("linkedin_react_to_post"),
      v.literal("linkedin_comment_on_post")
    ),
    postId: v.string(),
    postData: v.any(),
    reactionType: v.optional(v.string()),
    text: v.optional(v.string()),
    parentCommentId: v.optional(v.string()),
    parentAuthorName: v.optional(v.string()),
    threadRootCommentId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args
  ): Promise<{ success: true; actionRequestId: string; title: string }> => {
    const userId = await getCurrentUserId(ctx);
    const prospect: Doc<"prospects"> | null =
      await getOwnedLinkedInProspectForUser(ctx, userId, args.prospectId);
    if (!prospect) {
      throw new Error("Profile not found.");
    }

    await getConnectedLinkedInAccountOrThrow(ctx, userId);

    const normalizedReactionType = normalizeLinkedInReactionType(
      args.reactionType
    );
    const metadata = getTwitterActionCatalogEntry(args.actionKey);
    const draftContent = args.text?.trim() || undefined;
    const title = getLinkedInActionTitle({
      actionKey: args.actionKey,
      targetLabel: getLinkedInProspectLabel(prospect),
    });
    const requestId: Id<"agentActionRequests"> = await ctx.runMutation(
      internal.socialActions.createActionRequestInternal,
      {
        userId,
        prospectId: prospect._id,
        workspaceId: prospect.workspaceId,
        provider: metadata.provider,
        actionKey: args.actionKey,
        title,
        description: draftContent,
        toolSlug: metadata.toolSlug,
        toolVersion: metadata.toolVersion,
        riskLevel: metadata.riskLevel,
        approvalMode: metadata.approvalMode,
        uiArtifactType: metadata.uiArtifactType,
        entityType: metadata.entityType,
        requiresConnectedAccount: metadata.requiresConnectedAccount,
        status: "pending_approval",
        argumentsSnapshot: {
          postId: args.postId,
          reactionType: normalizedReactionType,
          text: draftContent,
          mediaUrls: [],
          mediaDescriptions: [],
          mediaKinds: [],
          parentCommentId: args.parentCommentId,
          parentAuthorName: args.parentAuthorName,
          threadRootCommentId: args.threadRootCommentId,
          replyToCommentId: args.parentCommentId,
          targetLabel: getLinkedInProspectLabel(prospect),
        },
        sourcePostData: args.postData,
        sourcePostId: args.postId,
        draftContent,
      }
    );

    await ctx.runMutation(
      internal.socialActions.createActionRequestNotificationInternal,
      {
        actionRequestId: requestId,
        type: "social_action_request",
        message:
          draftContent ||
          (args.actionKey === "linkedin_comment_on_post"
            ? "Approval required before posting this LinkedIn comment."
            : "Approval required before reacting on LinkedIn."),
      }
    );

    return {
      success: true as const,
      actionRequestId: String(requestId),
      title,
    };
  },
});

export const sendLinkedInMessage = action({
  args: {
    prospectId: v.id("prospects"),
    conversationId: v.optional(v.string()),
    text: v.string(),
    mediaUrls: v.optional(v.array(v.string())),
    mediaKinds: v.optional(v.array(twitterMediaKindValidator)),
    mediaFileNames: v.optional(v.array(v.string())),
    mediaMetadata: v.optional(v.array(outboundMessageMediaMetadataValidator)),
    quoteId: v.optional(v.string()),
    actionRequestId: v.optional(v.id("agentActionRequests")),
  },
  handler: async (ctx, args): Promise<SendLinkedInMessageResult> => {
    const userId = await getCurrentUserId(ctx);
    return await sendLinkedInMessageForUser(ctx, {
      userId,
      prospectId: args.prospectId,
      conversationId: args.conversationId,
      text: args.text,
      mediaUrls: args.mediaUrls,
      mediaKinds: args.mediaKinds,
      mediaFileNames: args.mediaFileNames,
      mediaMetadata: args.mediaMetadata,
      quoteId: args.quoteId,
      actionRequestId: args.actionRequestId,
    });
  },
});

export const reactToLinkedInMessage = action({
  args: {
    prospectId: v.id("prospects"),
    messageId: v.string(),
    reaction: linkedinMessageReactionValidator,
  },
  returns: linkedinMessageReactionResultValidator,
  handler: async (ctx, args): Promise<LinkedInMessageReactionResult> => {
    const userId = await getCurrentUserId(ctx);
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      userId,
      args.prospectId
    );
    if (!prospect) {
      return {
        success: false,
        code: "conversation_unavailable",
        message:
          "This LinkedIn conversation is no longer available. Refresh it and try again.",
        retryable: false,
        recovery: "refresh",
      };
    }

    const account = await getConnectedLinkedInAccountOrThrow(ctx, userId);
    if (!account.accountId) {
      throw new Error("LinkedIn account is not available.");
    }
    const snapshot: any = await ctx.runQuery(
      internal.platformConversations.getConversationSnapshotInternal,
      {
        userId,
        platform: "linkedin",
        prospectId: args.prospectId,
        messageLimit: 1,
      }
    );
    const conversationReadiness = resolveLinkedInMessageReactionTarget({
      connectedAccountId: account.accountId,
      conversation: snapshot?.conversation,
      message: { messageId: args.messageId },
    });
    if (!conversationReadiness.success) {
      return conversationReadiness.result;
    }
    const message = await ctx.runQuery(
      internal.platformConversations.getConversationMessageInternal,
      {
        userId,
        conversationId: conversationReadiness.target.conversationId,
        messageId: args.messageId.trim(),
      }
    );
    const resolvedTarget = resolveLinkedInMessageReactionTarget({
      connectedAccountId: account.accountId,
      conversation: snapshot?.conversation,
      message,
    });
    if (!resolvedTarget.success) {
      return resolvedTarget.result;
    }

    try {
      await setLinkedInMessageReaction({
        messageId: resolvedTarget.target.messageId,
        reaction: args.reaction,
      });
      return { success: true };
    } catch (error) {
      const failure = getLinkedInFailure(error);
      console.error("[LinkedIn] Could not add message reaction", {
        classification: failure.classification,
        retryable: failure.retryable,
        status: failure.status,
        type: failure.type,
      });
      return getLinkedInMessageReactionFailureResult(failure);
    }
  },
});

export const sendLinkedInMessageInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    conversationId: v.optional(v.string()),
    text: v.string(),
    mediaUrls: v.optional(v.array(v.string())),
    mediaKinds: v.optional(v.array(twitterMediaKindValidator)),
    mediaFileNames: v.optional(v.array(v.string())),
    mediaMetadata: v.optional(v.array(outboundMessageMediaMetadataValidator)),
    quoteId: v.optional(v.string()),
    actionRequestId: v.optional(v.id("agentActionRequests")),
  },
  handler: async (ctx, args): Promise<SendLinkedInMessageResult> => {
    return await sendLinkedInMessageForUser(ctx, args);
  },
});

export const sendLinkedInMessageForOutreachInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    conversationId: v.optional(v.string()),
    text: v.string(),
    mediaUrls: v.optional(v.array(v.string())),
    quoteId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      success: v.literal(true),
      conversationId: v.optional(v.string()),
      messageId: v.optional(v.string()),
    }),
    v.object({
      success: v.literal(false),
      classification: v.string(),
      message: v.string(),
      retryable: v.boolean(),
      status: v.optional(v.number()),
      type: v.optional(v.string()),
      // False when a preflight check failed, so nothing can have been sent.
      dispatched: v.boolean(),
      // True when the user's own connection request is already waiting.
      invitationPending: v.optional(v.boolean()),
    })
  ),
  handler: async (ctx, args) => {
    let dispatched = false;
    try {
      const result = await sendLinkedInMessageForUser(ctx, {
        ...args,
        onDispatch: () => {
          dispatched = true;
        },
      });
      return {
        success: true as const,
        conversationId: result.conversationId,
        messageId: result.messageId,
      };
    } catch (error) {
      const failure =
        error instanceof LinkedInMessageAccessError
          ? {
              classification: error.classification,
              message: error.data.message,
              retryable: false,
            }
          : getLinkedInFailure(error);
      return {
        success: false as const,
        ...failure,
        dispatched,
        invitationPending:
          error instanceof LinkedInMessageAccessError &&
          error.invitationPending,
      };
    }
  },
});

export const reactToLinkedInPostInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    postId: v.string(),
    commentId: v.optional(v.string()),
    reactionType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      args.userId,
      args.prospectId
    );
    if (!prospect) {
      throw new Error("Profile not found.");
    }

    const storedAccount = await getConnectedLinkedInAccountOrThrow(
      ctx,
      args.userId
    );
    await reactToLinkedInPost({
      accountId: storedAccount.accountId,
      postId: args.postId,
      commentId: args.commentId,
      reactionType: normalizeLinkedInReactionType(args.reactionType),
    });

    if (!args.commentId) {
      await ctx.runMutation(
        internal.linkedinEngagement.upsertPostEngagementInternal,
        {
          userId: args.userId,
          postKeys: [args.postId],
          prospectId: args.prospectId,
          viewerReaction:
            normalizeLinkedInReactionType(args.reactionType) ?? null,
        }
      );
    }

    logLinkedInWriteTiming(
      args.commentId ? "comment_reaction_internal" : "post_reaction_internal",
      startedAt
    );
    return {
      success: true as const,
      targetUserId: prospect.linkedinUserUrn,
      commentId: args.commentId,
    };
  },
});

export const commentOnLinkedInPostInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    postId: v.string(),
    text: v.string(),
    commentId: v.optional(v.string()),
    mediaUrls: v.optional(v.array(v.string())),
  },
  returns: v.union(
    v.object({
      success: v.literal(true),
      targetUserId: v.optional(v.string()),
      postedTextPreview: v.optional(v.string()),
      commentId: v.optional(v.string()),
      resolvedSocialId: v.optional(v.string()),
    }),
    v.object({
      success: v.literal(false),
      classification: v.string(),
      message: v.string(),
      retryable: v.boolean(),
      status: v.optional(v.number()),
      type: v.optional(v.string()),
    })
  ),
  handler: async (ctx, args) => {
    try {
      const { prospect, storedAccount, resolvedSocialId } =
        await resolveLinkedInPostMutationTarget({
          ctx,
          userId: args.userId,
          prospectId: args.prospectId,
          postId: args.postId,
        });
      if (!prospect) {
        throw new Error("Profile not found.");
      }

      const result = await commentOnLinkedInPost({
        accountId: storedAccount.accountId,
        postId: resolvedSocialId,
        text: args.text,
        commentId: args.commentId,
        mediaUrls: args.mediaUrls,
      });

      const createdCommentId =
        typeof (result as { comment_id?: unknown })?.comment_id === "string"
          ? ((result as { comment_id?: string }).comment_id ?? undefined)
          : undefined;
      await ctx.runMutation(
        (internal as any).outreachRecovery.startLinkedInCommentReplyMonitor,
        {
          userId: args.userId,
          prospectId: args.prospectId,
          sourcePostId: resolvedSocialId,
          commentId: createdCommentId,
          parentCommentId: args.commentId,
          expectedText: args.text.trim(),
        }
      );

      return {
        success: true as const,
        targetUserId: prospect.linkedinUserUrn,
        postedTextPreview: args.text.trim() || undefined,
        commentId: createdCommentId,
        resolvedSocialId,
      };
    } catch (error) {
      const failure = getLinkedInFailure(error);
      return {
        success: false as const,
        ...failure,
      };
    }
  },
});

export const listLinkedInCommentRepliesInternal = internalAction({
  args: {
    userId: v.id("users"),
    postId: v.string(),
    commentId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const account = await getConnectedLinkedInAccountOrThrow(ctx, args.userId);
    const response = await listLinkedInPostComments({
      accountId: account.accountId,
      postId: args.postId,
      commentId: args.commentId,
      sortBy: "MOST_RECENT",
      limit: 100,
    });
    return {
      items: (response.items ?? []).map((comment) => ({
        id: comment.id,
        text: comment.text,
        authorId: comment.author_details?.id ?? undefined,
        isViewer: getViewerProfileIdentifiers(account).has(
          comment.author_details?.id ?? comment.author ?? ""
        ),
      })),
    };
  },
});

export const sendLinkedInInvitationInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
    message: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      args.userId,
      args.prospectId
    );
    if (!prospect) {
      throw new Error("Profile not found.");
    }

    const prospectIdentity = getProspectLinkedInIdentity(prospect);
    if (!prospectIdentity.providerId) {
      throw new Error(
        "This LinkedIn profile is missing a provider id needed for invitations."
      );
    }

    const storedAccount = await getConnectedLinkedInAccountOrThrow(
      ctx,
      args.userId
    );
    await sendLinkedInInvitation({
      accountId: storedAccount.accountId,
      providerId: prospectIdentity.providerId,
      email: prospect.email,
      message: args.message,
    });

    logLinkedInWriteTiming("invite_user", startedAt, {
      hasMessage: Boolean(args.message?.trim()),
    });
    return {
      success: true as const,
      targetUserId: prospectIdentity.providerId,
      postedTextPreview: args.message?.trim() || undefined,
    };
  },
});

/**
 * Recovery-safe invitation write. Known relationship outcomes are returned as
 * data so the outreach workflow can choose the next step instead of treating
 * every LinkedIn refusal as a terminal execution error.
 */
export const sendLinkedInRecoveryInvitationInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
  },
  returns: v.object({
    outcome: v.union(
      v.literal("invitation_sent"),
      v.literal("invitation_pending"),
      v.literal("already_connected"),
      v.literal("failed")
    ),
    targetUserId: v.optional(v.string()),
    errorClass: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    status: v.optional(v.number()),
    type: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
    // False when a local check failed, so no invitation can have been sent.
    dispatched: v.boolean(),
  }),
  handler: async (ctx, args) => {
    let dispatched = false;
    try {
      const prospect = await getOwnedLinkedInProspectForUser(
        ctx,
        args.userId,
        args.prospectId
      );
      if (!prospect) throw new Error("Profile not found.");
      const identity = getProspectLinkedInIdentity(prospect);
      if (!identity.providerId) {
        throw new Error(
          "This LinkedIn profile is missing a provider id needed for invitations."
        );
      }
      const account = await getConnectedLinkedInAccountOrThrow(
        ctx,
        args.userId
      );
      dispatched = true;
      await sendLinkedInInvitation({
        accountId: account.accountId,
        providerId: identity.providerId,
        email: prospect.email,
      });
      return {
        outcome: "invitation_sent" as const,
        dispatched,
        targetUserId: identity.providerId,
      };
    } catch (error) {
      const failure = getLinkedInFailure(error);
      const failureDetails = {
        errorClass: failure.classification,
        errorMessage: failure.message,
        ...(failure.status !== undefined ? { status: failure.status } : {}),
        ...(failure.type !== undefined ? { type: failure.type } : {}),
        retryable: failure.retryable,
        dispatched,
      };
      if (failure.classification === "already_invited_recently") {
        return {
          outcome: "invitation_pending" as const,
          ...failureDetails,
        };
      }
      if (failure.classification === "already_connected") {
        return {
          outcome: "already_connected" as const,
          ...failureDetails,
        };
      }
      return {
        outcome: "failed" as const,
        ...failureDetails,
      };
    }
  },
});

export const getLinkedInProspectRelationshipInternal = internalAction({
  args: {
    userId: v.id("users"),
    prospectId: v.id("prospects"),
  },
  returns: v.object({
    status: v.union(
      v.literal("connected"),
      v.literal("pending"),
      v.literal("not_connected"),
      v.literal("unknown")
    ),
    hasExistingConversation: v.boolean(),
  }),
  handler: async (ctx, args): Promise<LinkedInProspectRelationship> => {
    const prospect = await getOwnedLinkedInProspectForUser(
      ctx,
      args.userId,
      args.prospectId
    );
    if (!prospect) {
      return { status: "unknown" as const, hasExistingConversation: false };
    }

    let account: LinkedInStoredAccount;
    try {
      account = await getConnectedLinkedInAccountOrThrow(ctx, args.userId);
    } catch {
      return { status: "unknown" as const, hasExistingConversation: false };
    }

    const cachedSnapshot: {
      conversation: Doc<"platformConversations">;
    } | null = await ctx.runQuery(
      internal.platformConversations.getConversationSnapshotInternal,
      {
        userId: args.userId,
        platform: "linkedin",
        prospectId: args.prospectId,
      }
    );
    let hasExistingConversation: boolean = Boolean(
      getUsableCachedConversationId(cachedSnapshot?.conversation, {
        accountId: account.accountId,
        prospectId: args.prospectId,
      })
    );
    const identifiers = getLinkedInUserLookupIdentifiers(
      getProspectLinkedInIdentity(prospect)
    );
    if (identifiers.length === 0) {
      return { status: "unknown" as const, hasExistingConversation };
    }

    const prospectIdentity = getProspectLinkedInIdentity(prospect);
    if (!hasExistingConversation && prospectIdentity.providerId) {
      try {
        const chats = await listLinkedInChatsForAttendeeOrEmpty({
          attendeeId: prospectIdentity.providerId,
          accountId: account.accountId,
          limit: 1,
        });
        hasExistingConversation = chats.length > 0;
      } catch (error) {
        console.warn("[LinkedIn] Failed to check existing conversation", {
          prospectId: String(args.prospectId),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let liveProfile: Awaited<
      ReturnType<typeof getLinkedInUserProfileWithFallback>
    >;
    try {
      liveProfile = await getLinkedInUserProfileWithFallback({
        accountId: account.accountId,
        identifiers,
        sections: ["*_preview"],
      });
    } catch (error) {
      console.warn("[LinkedIn] Failed to check prospect relationship", {
        prospectId: String(args.prospectId),
        error: error instanceof Error ? error.message : String(error),
      });
      // Callers fall back to "no conversation" on error, so keep a verified
      // conversation eligible instead of losing it with the failed lookup.
      if (hasExistingConversation) {
        return { status: "unknown" as const, hasExistingConversation };
      }
      throw error;
    }
    const status = toLiveProfileConnectionStatus(liveProfile);
    if (status === "connected" || status === "pending") {
      return { status, hasExistingConversation };
    }
    if (status === "not_connected") {
      return { status, hasExistingConversation };
    }
    return { status: "unknown" as const, hasExistingConversation };
  },
});

export const handleUnipileWebhookPayloadInternal = internalAction({
  args: {
    payload: v.any(),
  },
  handler: async (ctx, { payload }) => {
    const event =
      typeof payload?.event === "string"
        ? payload.event
        : typeof payload?.type === "string"
          ? payload.type
          : typeof payload?.name === "string"
            ? payload.name
            : undefined;
    const accountId =
      typeof payload?.account_id === "string" ? payload.account_id : undefined;

    if (!accountId) {
      return { processed: false as const };
    }

    const linkedAccount = await ctx.runQuery(
      internalLinkedInStore.getLinkedInAccountByAccountIdInternal,
      { accountId }
    );
    if (!linkedAccount) {
      return { processed: false as const };
    }

    if (
      event === "creation_success" ||
      event === "reconnected" ||
      event === "sync_success" ||
      event === "ok" ||
      event === "connecting" ||
      event === "error" ||
      event === "credentials" ||
      event === "permissions" ||
      event === "deleted"
    ) {
      const status = await syncLinkedInAccountForUser(
        ctx,
        linkedAccount.userId
      );
      await syncLinkedInAccountHealthNotification(ctx, {
        userId: linkedAccount.userId,
        status,
      });
      if (
        status.status === "connected" &&
        (event === "creation_success" ||
          event === "reconnected" ||
          event === "sync_success" ||
          event === "ok")
      ) {
        await scheduleLinkedInStyleBackfillIfNeeded(ctx, linkedAccount.userId);
      }
      return { processed: true as const };
    }

    const participantProviderId = getWebhookParticipantProviderId(
      payload,
      linkedAccount
    );
    if (event === "new_relation") {
      if (!participantProviderId) {
        console.warn("[LinkedIn] new_relation webhook missing participant", {
          accountId,
          event,
        });
        return { processed: true as const };
      }

      const prospect = await ctx.runQuery(
        internalProspectsApi.getProspectByLinkedInUserUrnInternal,
        {
          userId: linkedAccount.userId,
          linkedinUserUrn: participantProviderId,
        }
      );

      if (!prospect) {
        console.warn(
          "[LinkedIn] new_relation webhook could not resolve prospect",
          {
            accountId,
            participantProviderId,
            userId: String(linkedAccount.userId),
          }
        );
        return { processed: true as const };
      }

      await ctx.runMutation(
        internal.outreachRecovery.onLinkedInConnectionAccepted,
        {
          prospectId: prospect._id,
        }
      );
      return { processed: true as const };
    }

    const webhookChat = getNestedRecord(payload, "chat");
    const conversationId =
      getWebhookString(payload, "chat_id", "conversation_id") ??
      getWebhookString(webhookChat, "id", "chat_id");
    if (!conversationId) {
      return { processed: false as const };
    }

    if (event === "message_read") {
      const webhookMetadata = normalizeLinkedInWebhookMessageMetadata(payload);
      const readAtMs = toMs(getWebhookString(payload, "timestamp", "read_at"));
      await ctx.runMutation(
        internal.platformConversations.markConversationMessagesReadInternal,
        {
          userId: linkedAccount.userId,
          conversationId,
          readAt: readAtMs || getCurrentUTCTimestamp(),
          seenBy: webhookMetadata.seenBy?.map((receipt) => ({
            userId: receipt.userId,
            attendeeId: receipt.attendeeId,
            senderName: receipt.senderName,
            seenAt: receipt.seenAt ? toMs(receipt.seenAt) : undefined,
          })),
        }
      );
      return { processed: true as const };
    }

    if (
      event !== "message_received" &&
      event !== "message_sent" &&
      event !== "message_reaction" &&
      event !== "message_edited" &&
      event !== "message_deleted" &&
      event !== "message_delivered" &&
      event !== "new_relation"
    ) {
      return { processed: false as const };
    }

    const existingSnapshot = await ctx.runQuery(
      internal.platformConversations.getConversationSnapshotInternal,
      {
        userId: linkedAccount.userId,
        platform: "linkedin",
        conversationId,
      }
    );
    const prospect =
      existingSnapshot?.conversation?.prospectId || !participantProviderId
        ? existingSnapshot?.conversation?.prospectId
          ? await ctx.runQuery(internal.prospects.getProspectInternal, {
              prospectId: existingSnapshot.conversation.prospectId,
            })
          : null
        : await ctx.runQuery(
            internalProspectsApi.getProspectByLinkedInUserUrnInternal,
            {
              userId: linkedAccount.userId,
              linkedinUserUrn: participantProviderId,
            }
          );

    const webhookMessage = getNestedRecord(payload, "message");
    const messageId =
      getWebhookString(payload, "message_id", "messageId") ??
      getWebhookString(webhookMessage, "message_id", "messageId", "id");
    if (!messageId) {
      console.warn("[LinkedIn] Messaging webhook missing stable message id", {
        accountId,
        event,
        conversationId,
      });
      return { processed: false as const };
    }
    const timestamp =
      getWebhookString(payload, "timestamp") ??
      getWebhookString(webhookMessage, "timestamp", "created_at");
    const webhookMetadata = normalizeLinkedInWebhookMessageMetadata(payload);
    const attachments = webhookMetadata.attachments;
    const providerMessageId = getWebhookString(payload, "provider_id");
    const webhookIncludesReactionSnapshot =
      Array.isArray(payload?.reactions) ||
      Array.isArray(webhookMessage?.reactions);
    const knownMessage = existingSnapshot?.messages?.find(
      (message: any) =>
        message.messageId === messageId ||
        (providerMessageId && message.providerMessageId === providerMessageId)
    );
    const knownDirection =
      knownMessage?.direction === "sent" ||
      knownMessage?.direction === "received"
        ? knownMessage.direction
        : undefined;
    const senderProviderId = getWebhookString(
      getNestedRecord(payload, "sender"),
      "attendee_provider_id",
      "provider_id",
      "id"
    );
    const direction = getWebhookMessageDirection(
      payload,
      linkedAccount,
      knownDirection
    );

    await ctx.runMutation(
      internal.platformConversations.upsertConversationSnapshotInternal,
      {
        userId: linkedAccount.userId,
        workspaceId:
          prospect?.workspaceId ?? existingSnapshot?.conversation?.workspaceId,
        prospectId: prospect?._id ?? existingSnapshot?.conversation?.prospectId,
        platform: "linkedin",
        conversationId,
        accountId: accountId,
        sourceId:
          getWebhookString(payload, "chat_provider_id") ??
          existingSnapshot?.conversation?.sourceId,
        participantUserId: existingSnapshot?.conversation?.participantUserId,
        participantAttendeeId:
          getWebhookString(payload, "attendee_id") ??
          existingSnapshot?.conversation?.participantAttendeeId,
        participantProviderId:
          participantProviderId ??
          existingSnapshot?.conversation?.participantProviderId,
        participantUsername:
          existingSnapshot?.conversation?.participantUsername,
        participantName:
          getWebhookParticipantName(payload, participantProviderId) ??
          existingSnapshot?.conversation?.participantName,
        participantHeadline:
          existingSnapshot?.conversation?.participantHeadline,
        participantAvatarUrl:
          getWebhookParticipantAvatarUrl(payload, participantProviderId) ??
          existingSnapshot?.conversation?.participantAvatarUrl,
        participantProfileUrl:
          getWebhookParticipantProfileUrl(payload, participantProviderId) ??
          existingSnapshot?.conversation?.participantProfileUrl,
        participantVerified:
          existingSnapshot?.conversation?.participantVerified,
        eligibilityEnabled:
          existingSnapshot?.conversation?.eligibilityEnabled ?? true,
        eligibilityReasonCode:
          existingSnapshot?.conversation?.eligibilityReasonCode ?? "eligible",
        eligibilityReasonLabel:
          existingSnapshot?.conversation?.eligibilityReasonLabel ??
          "Message available on LinkedIn.",
        disabledFeatures: existingSnapshot?.conversation?.disabledFeatures,
        readOnly: existingSnapshot?.conversation?.readOnly,
        contentType:
          existingSnapshot?.conversation?.contentType ??
          getWebhookString(payload, "content_type"),
        lastSyncedAt: getCurrentUTCTimestamp(),
        lastSyncAttemptAt: existingSnapshot?.conversation?.lastSyncAttemptAt,
        lastSyncSuccessAt: getCurrentUTCTimestamp(),
        lastSyncErrorCode: existingSnapshot?.conversation?.lastSyncErrorCode,
        lastSyncErrorMessage:
          existingSnapshot?.conversation?.lastSyncErrorMessage,
        messages: [
          {
            messageId,
            providerMessageId,
            direction,
            senderUserId: senderProviderId,
            senderAttendeeId: getWebhookString(
              payload?.sender,
              "attendee_id",
              "id"
            ),
            text:
              getWebhookString(payload, "message", "text") ??
              getWebhookString(webhookMessage, "text", "message") ??
              (event === "message_deleted"
                ? "Message deleted"
                : existingSnapshot?.messages?.find(
                    (message: any) => message.messageId === messageId
                  )?.text),
            createdAt: timestamp,
            createdAtMs: toMs(timestamp) || getCurrentUTCTimestamp(),
            attachments,
            deliveredAt: webhookMetadata.deliveredAt
              ? toMs(webhookMetadata.deliveredAt)
              : event === "message_delivered"
                ? toMs(timestamp) || getCurrentUTCTimestamp()
                : undefined,
            readAt: webhookMetadata.readAt
              ? toMs(webhookMetadata.readAt)
              : event === "message_read"
                ? toMs(timestamp) || getCurrentUTCTimestamp()
                : undefined,
            quotedMessageId:
              webhookMetadata.quotedMessageId ?? knownMessage?.quotedMessageId,
            quotedMessage:
              webhookMetadata.quotedMessage ?? knownMessage?.quotedMessage,
            // A documented `message_reaction` webhook contains only the
            // changed emoji and actor, not the message's authoritative
            // reaction array. Do not replace a cached aggregate with that
            // partial event; the visible-panel refresh reads the full message
            // snapshot from Unipile shortly afterwards.
            reactions:
              event === "message_reaction" && !webhookIncludesReactionSnapshot
                ? knownMessage?.reactions
                : (webhookMetadata.reactions ?? knownMessage?.reactions),
            editedAt: webhookMetadata.editedAt
              ? toMs(webhookMetadata.editedAt)
              : event === "message_edited"
                ? toMs(timestamp) || getCurrentUTCTimestamp()
                : undefined,
            deletedAt: webhookMetadata.deletedAt
              ? toMs(webhookMetadata.deletedAt)
              : event === "message_deleted"
                ? toMs(timestamp) || getCurrentUTCTimestamp()
                : undefined,
            seenBy: webhookMetadata.seenBy?.map((receipt) => ({
              userId: receipt.userId,
              attendeeId: receipt.attendeeId,
              senderName: receipt.senderName,
              seenAt: receipt.seenAt ? toMs(receipt.seenAt) : undefined,
            })),
            messageType: existingSnapshot?.messages?.find(
              (message: any) => message.messageId === messageId
            )?.messageType,
            isEvent:
              (event !== "message_received" && event !== "message_sent") ||
              Boolean(
                existingSnapshot?.messages?.find(
                  (message: any) => message.messageId === messageId
                )?.isEvent
              ),
            sourceEventType: event as
              | "message_received"
              | "message_sent"
              | "message_reaction"
              | "message_edited"
              | "message_deleted"
              | "message_delivered"
              | "new_relation",
            eventMetadata: {
              ...webhookMetadata.eventMetadata,
              providerEventType: event,
              targetMessageId:
                webhookMetadata.eventMetadata?.targetMessageId ?? messageId,
            },
          },
        ],
      }
    );

    if (
      (event === "message_received" || event === "message_sent") &&
      direction === "received" &&
      prospect?._id
    ) {
      await ctx.runMutation(internal.outreach.onProspectLinkedInResponse, {
        prospectId: prospect._id,
        responseType: "dm",
        responseMessageId: messageId,
        responseText:
          getWebhookString(payload, "message", "text") ??
          getWebhookString(webhookMessage, "text", "message") ??
          undefined,
        responseData: payload,
        conversationId,
      });
    }

    return { processed: true as const };
  },
});
