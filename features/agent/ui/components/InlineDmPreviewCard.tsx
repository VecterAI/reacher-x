"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shared/ui/components/Button";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/shared/ui/components/Avatar";
import { ProspectPlatformAvatar } from "@/shared/ui/components/ProspectPlatformAvatar";
import { Skeleton } from "@/shared/ui/components/Skeleton";
import { InlineFeatureStrip } from "@/shared/ui/components/InlineFeatureStrip";
import { cn } from "@/shared/lib/utils";
import { useProspectDmPanel } from "@/features/prospects/hooks/useProspectDmPanel";
import { useProspectLinkedInPanel } from "@/features/prospects/hooks/useProspectLinkedInPanel";
import { LinkedInDmConversationMenu } from "@/features/prospects/ui/components/LinkedInDmConversationMenu";
import { XDmConversationMenu } from "@/features/prospects/ui/components/XDmConversationMenu";
import { ConversationMessageList } from "@/features/prospects/ui/components/conversation-message/ConversationMessageList";
import { buildSerializedTextState } from "@/features/composer/lib/buildSerializedTextState";
import { useViewerXComposerIdentity } from "@/features/composer/hooks/useViewerXComposerIdentity";
import { BaseComposer } from "@/features/composer/ui/components/BaseComposer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/shared/ui/components/Alert";
import {
  DM_COMPOSER_PLACEHOLDER_CLASS,
  DM_COMPOSER_PREVIEW_CONTENT_EDITABLE_CLASS,
} from "@/features/composer/ui/dmComposerClasses";
import {
  ChangeHistoryIcon,
  LockIcon,
  NewReleasesIcon,
  OpenInNewIcon,
} from "@/shared/ui/components/icons";
import { extractTwitterUsername } from "@/shared/lib/utils/url/socialProfiles";
import { X_DM_TEXT_MAX } from "@/shared/lib/twitter/xPostTextLimit";
import { LINKEDIN_DM_TEXT_MAX } from "@/shared/lib/linkedin/conversation";
import type { XDmAttachmentSummary } from "@/shared/lib/twitter/dm";
import { Badge } from "@/shared/ui/components/Badge";
import {
  useXChatBrowserSession,
  useXChatBrowserSessionState,
} from "@/features/agent/lib/xChatBrowserSession";
import { toXChatConversationMessages } from "@/features/prospects/lib/xChatConversationMessages";
import { useCollaborationPrototype } from "@/features/collaboration/lib/store";

export interface InlineDmPreviewCardProps {
  platform?: "twitter" | "linkedin";
  prospectId: string;
  actionRequestId: string;
  onOpenPanel: () => void;
  className?: string;
}

export function InlineDmPreviewCard({
  platform = "twitter",
  prospectId,
  actionRequestId,
  onOpenPanel,
  className,
}: InlineDmPreviewCardProps) {
  const router = useRouter();
  const { currentUser } = useViewerXComposerIdentity();
  const collaboration = useCollaborationPrototype();
  const isCollabViewer =
    collaboration.active && collaboration.currentMember?.role === "viewer";
  const isLinkedIn = platform === "linkedin";
  const twitterPanel = useProspectDmPanel({
    prospectId,
    actionRequestId,
    enabled: !isLinkedIn && Boolean(prospectId && actionRequestId),
  });
  const linkedinPanel = useProspectLinkedInPanel({
    prospectId,
    actionRequestId,
    enabled: isLinkedIn && Boolean(prospectId && actionRequestId),
    markReadWhenVisible: false,
  });
  const activePanel = isLinkedIn ? linkedinPanel : twitterPanel;
  const {
    data,
    loading,
    isRefreshing,
    error,
    cancel,
    actionRequestStatus,
    isPendingApproval,
    isSendingActionRequest,
  } = activePanel;
  const xChatSession = useXChatBrowserSession({
    prospectId: isLinkedIn ? "" : prospectId,
  });
  const xChatState = useXChatBrowserSessionState(isLinkedIn ? "" : prospectId);

  const profileUrl = data?.prospect.profileUrl;

  const resolvedTwitterUsername = React.useMemo(() => {
    if (isLinkedIn || !twitterPanel.data) return undefined;
    const p = twitterPanel.data.prospect;
    const fromProspect = p?.username?.trim();
    if (fromProspect) return fromProspect.replace(/^@/, "");
    const fromConversation = twitterPanel.data.participantUsername?.trim();
    if (fromConversation) return fromConversation.replace(/^@/, "");
    if (p?.profileUrl) {
      return extractTwitterUsername(p.profileUrl);
    }
    return undefined;
  }, [isLinkedIn, twitterPanel.data]);

  const handleConnectAccount = React.useCallback(() => {
    router.push("/settings/connected-accounts");
  }, [router]);

  async function handleSend() {
    if (!data?.draftText?.trim()) {
      return;
    }
    if (!isLinkedIn && xChatState.status !== "unavailable") {
      toast.error("Unlock X/Twitter Chat before sending", {
        description:
          "Open the conversation panel so the message can be encrypted in your browser.",
      });
      onOpenPanel();
      return;
    }
    try {
      const attachmentUrls = data.draftAttachments
        ?.map((attachment: { url?: string }) => attachment.url)
        .filter(
          (url: string | undefined): url is string => typeof url === "string"
        );
      const attachmentDescriptions = data.draftAttachments?.map(
        (attachment: { altText?: string }) => attachment.altText ?? ""
      );
      if (isLinkedIn) {
        await linkedinPanel.send(
          data.draftText ?? "",
          attachmentUrls,
          attachmentDescriptions
        );
        toast.success("Message sent on LinkedIn");
      } else {
        await twitterPanel.send(
          data.draftText ?? "",
          attachmentUrls,
          attachmentDescriptions
        );
        toast.success("DM sent on X/Twitter");
      }
    } catch (err) {
      toast.error(
        isLinkedIn ? "Failed to send LinkedIn message" : "Failed to send DM",
        {
          description: err instanceof Error ? err.message : "Please try again.",
        }
      );
    }
  }

  async function handleCancel() {
    await cancel();
    toast.success("Draft cancelled");
  }

  if (loading) {
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        <div className="border-border space-y-3 overflow-hidden rounded-xl border p-2">
          <Skeleton className="h-10 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
          <Skeleton className="h-32 w-full rounded-lg" />
        </div>
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div
        className={cn("border-border rounded-xl border p-2 text-sm", className)}
      >
        <p className="font-medium">Could not load DM draft</p>
        <p className="text-muted-foreground mt-1">
          {error ?? "Please try again."}
        </p>
      </div>
    );
  }

  const shouldGateCachedConversation =
    !isLinkedIn &&
    (xChatState.status === "unknown" ||
      xChatState.status === "checking" ||
      xChatState.status === "locked" ||
      xChatState.status === "unlocking" ||
      xChatState.status === "configuration_required" ||
      xChatState.status === "error" ||
      xChatState.status === "rate_limited");
  const previewMessages = shouldGateCachedConversation
    ? []
    : !isLinkedIn && xChatState.status === "unlocked"
      ? toXChatConversationMessages(xChatSession).slice(-2)
      : data.messages.slice(-2);
  const lockedConversationLabel =
    xChatState.status === "checking"
      ? "Checking encrypted messages…"
      : xChatState.status === "unlocking"
        ? "Unlocking encrypted messages…"
        : xChatState.status === "rate_limited"
          ? "Encrypted messages are temporarily rate limited"
          : xChatState.status === "configuration_required"
            ? "X/Twitter Chat API access is unavailable"
            : xChatState.status === "error"
              ? "Encrypted messages need attention"
              : "Encrypted conversation locked";
  const isCompletedApproval = actionRequestStatus === "completed";
  const isCancelledApproval = actionRequestStatus === "cancelled";
  const isMissingConnection =
    !data.eligibility.enabled &&
    data.eligibility.reasonCode === "missing_connection";
  const showDraftPreview = isPendingApproval;
  const showComposerShell = isPendingApproval || isCancelledApproval;

  if (isMissingConnection) {
    return (
      <InlineFeatureStrip
        className={className}
        leading={
          <>
            <div className="border-border rounded-md border p-1">
              <ChangeHistoryIcon className="text-foreground size-4 fill-current" />
            </div>
            <span className="text-sm font-medium">
              {isLinkedIn
                ? "Connect LinkedIn account →"
                : "Connect X/Twitter account →"}
            </span>
          </>
        }
        trailing={
          <Button size="xs" onClick={handleConnectAccount}>
            Connect
          </Button>
        }
      />
    );
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="border-border overflow-hidden rounded-xl border">
        <header className="border-border flex items-start justify-between gap-2 border-b px-2 pt-2 pb-1">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <ProspectPlatformAvatar platform={platform} badgeSize="sm">
              <Avatar className="ring-border size-8 shrink-0 ring-1">
                <AvatarImage
                  src={data.prospect.avatarUrl}
                  alt={data.prospect.displayName}
                />
                <AvatarFallback>
                  {data.prospect.displayName.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
            </ProspectPlatformAvatar>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-0.5">
                <span
                  className="truncate text-sm font-medium"
                  title={data.prospect.displayName}
                >
                  {data.prospect.displayName}
                </span>
                {"verified" in data.prospect && data.prospect.verified ? (
                  <NewReleasesIcon
                    className="mr-0.5 size-3 shrink-0 fill-current"
                    aria-hidden="true"
                  />
                ) : null}
              </div>
              {data.prospect.title ? (
                <p
                  className="text-muted-foreground truncate text-sm"
                  title={data.prospect.title}
                >
                  {data.prospect.title}
                </p>
              ) : null}
            </div>
          </div>
          {isLinkedIn ? (
            <LinkedInDmConversationMenu profileUrl={profileUrl} />
          ) : (
            <XDmConversationMenu
              profileUrl={profileUrl}
              resolvedTwitterUsername={resolvedTwitterUsername}
            />
          )}
        </header>

        <div className="space-y-4 px-2 pt-4 pb-2">
          {isCancelledApproval ? (
            <div className="bg-muted/30 border-border rounded-xl border px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="font-medium">
                  Draft canceled
                </Badge>
              </div>
              <p className="text-muted-foreground mt-2 text-sm">
                The draft was removed. Ask the agent to retry if you want to
                generate it again.
              </p>
            </div>
          ) : null}

          {shouldGateCachedConversation ? (
            <InlineFeatureStrip
              leading={
                <>
                  <div className="border-border shrink-0 rounded-md border p-1">
                    <LockIcon
                      className="text-foreground size-4 fill-current"
                      aria-hidden="true"
                    />
                  </div>
                  <span className="min-w-0 truncate text-sm font-medium">
                    {lockedConversationLabel}
                  </span>
                </>
              }
              trailing={
                <Button size="xs" onClick={onOpenPanel}>
                  Open
                </Button>
              }
            />
          ) : previewMessages.length > 0 ? (
            <ConversationMessageList
              messages={previewMessages}
              platform={platform}
              participantAvatarUrl={data.prospect.avatarUrl}
              participantName={data.prospect.displayName}
            />
          ) : null}

          {data.warning ? (
            <Alert>
              <AlertTitle>Limited live sync</AlertTitle>
              <AlertDescription>{data.warning.message}</AlertDescription>
            </Alert>
          ) : null}
          {isRefreshing ? (
            <p className="text-muted-foreground text-xs">
              Refreshing conversation…
            </p>
          ) : null}

          {showDraftPreview && data.draftAttachments?.length ? (
            <div className="grid gap-2">
              {data.draftAttachments.map(
                (attachment: XDmAttachmentSummary, index: number) => (
                  <div
                    key={`${attachment.url ?? "draft-media"}-${index}`}
                    className="bg-muted/30 overflow-hidden rounded-2xl border"
                  >
                    {attachment.previewUrl || attachment.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={attachment.previewUrl ?? attachment.url}
                        alt={attachment.altText ?? "Draft DM attachment"}
                        className="h-auto w-full object-cover"
                      />
                    ) : null}
                  </div>
                )
              )}
            </div>
          ) : null}

          {showComposerShell ? (
            <BaseComposer
              currentUser={currentUser}
              initialContent={buildSerializedTextState(data.draftText ?? "")}
              placeholder="Type here."
              maxLength={isLinkedIn ? LINKEDIN_DM_TEXT_MAX : X_DM_TEXT_MAX}
              characterCountMode="raw"
              submitButtonText="Send"
              submitButtonVariant="icon"
              toolbarPlacement="bottom"
              showIdentityHeader={false}
              showMediaDescription={false}
              showMediaUpload
              maxAttachments={isLinkedIn ? 4 : 1}
              disabled
              toolbarConfig={{
                showBold: false,
                showItalic: false,
                showEmoji: true,
                showMedia: true,
              }}
              showAvatar={false}
              editorAreaClassName="min-h-0 text-sm"
              contentEditableClassName={
                DM_COMPOSER_PREVIEW_CONTENT_EDITABLE_CLASS
              }
              composerPlaceholderClassName={DM_COMPOSER_PLACEHOLDER_CLASS}
              className="border-border text-muted-foreground pointer-events-none rounded-lg border p-2 opacity-90 select-none"
            />
          ) : null}

          {!data.eligibility.enabled ? (
            <div className="rounded-xl border px-3 py-2.5 text-sm">
              <p className="font-medium">
                {isLinkedIn ? "Messaging unavailable" : "DM unavailable"}
              </p>
              <p className="text-muted-foreground mt-1">
                {data.eligibility.reasonLabel}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <InlineFeatureStrip
        leading={
          <>
            <div className="border-border rounded-md border p-1">
              <ChangeHistoryIcon className="text-foreground size-4 fill-current" />
            </div>
            <span className="text-sm font-medium">
              {isPendingApproval
                ? "Input →"
                : isSendingActionRequest
                  ? "Sending →"
                  : isCompletedApproval
                    ? "View chat →"
                    : "Conversation →"}
            </span>
          </>
        }
        trailing={
          <>
            {isCollabViewer ? (
              <span className="text-muted-foreground text-xs">
                {isPendingApproval ? "Waiting for owner" : "View only"}
              </span>
            ) : (
              <>
                {isPendingApproval ? (
                  <Button variant="ghost" size="xs" onClick={handleCancel}>
                    Cancel
                  </Button>
                ) : null}
                {isPendingApproval ? (
                  <Button
                    size="xs"
                    onClick={handleSend}
                    disabled={!data.eligibility.enabled}
                  >
                    Send
                  </Button>
                ) : null}
                {isSendingActionRequest ? (
                  <Button size="xs" disabled>
                    Sending...
                  </Button>
                ) : null}
              </>
            )}
            <Button variant="outline" size="xsIcon" onClick={onOpenPanel}>
              <OpenInNewIcon className="fill-current" />
            </Button>
          </>
        }
      />
    </div>
  );
}
