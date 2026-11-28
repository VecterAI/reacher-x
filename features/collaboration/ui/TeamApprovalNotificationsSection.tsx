"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { SerializedEditorState } from "lexical";
import { toast } from "sonner";
import { useViewerXComposerIdentity } from "@/features/composer/hooks/useViewerXComposerIdentity";
import { buildSerializedTextState } from "@/features/composer/lib/buildSerializedTextState";
import { DmComposer } from "@/features/composer/ui/components/DmComposer";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import { LINKEDIN_DM_TEXT_MAX } from "@/shared/lib/linkedin/conversation";
import { X_DM_TEXT_MAX } from "@/shared/lib/twitter/xPostTextLimit";
import { cn, extractTextFromEditorState } from "@/shared/lib/utils";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/shared/ui/components/Avatar";
import { Button } from "@/shared/ui/components/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { ProspectPlatformAvatar } from "@/shared/ui/components/ProspectPlatformAvatar";
import {
  CloseIcon,
  EditIcon,
  MoreHorizIcon,
} from "@/shared/ui/components/icons";
import type {
  ApprovalDraft,
  ConnectedAccount,
  WorkspaceMember,
} from "../lib/types";

export interface TeamApprovalNotificationsSectionProps {
  drafts: ApprovalDraft[];
  accounts: ConnectedAccount[];
  members: WorkspaceMember[];
  currentMember: WorkspaceMember | undefined;
  onApproveDraft: (draftId: string, editedMessage?: string) => void;
  onDeclineDraft: (draftId: string) => void;
  onUpdatePendingDraft: (draftId: string, message: string) => void;
  onWithdrawPendingDraft: (draftId: string) => void;
  onResubmitDeclinedDraft: (draftId: string, message: string) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]?.charAt(0).toUpperCase() || "?";
  return (
    (parts[0]?.charAt(0) || "") + (parts[parts.length - 1]?.charAt(0) || "")
  ).toUpperCase();
}

function getDraftKindPrefix(kind: ApprovalDraft["kind"]): string | null {
  if (kind === "plan") return "Outreach plan";
  if (kind === "task") return "Plan task";
  return null;
}

/** Inline 14px avatar sized to align cleanly with `text-xs` metadata text. */
function InlineTextAvatar({
  name,
  avatarUrl,
  isOrg = false,
}: {
  name: string;
  avatarUrl?: string;
  isOrg?: boolean;
}) {
  const shapeClass = isOrg ? "rounded-[3px]" : "rounded-full";
  return (
    <Avatar className={cn("size-3.5 shrink-0", shapeClass)}>
      {avatarUrl ? (
        <AvatarImage src={avatarUrl} alt={name} className={shapeClass} />
      ) : null}
      <AvatarFallback className={cn("text-[8px] font-medium", shapeClass)}>
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Team draft approval rows rendered natively inside `/notifications` under
 * the `Today` tab, matching `NotificationCard` anatomy (clickable card + name,
 * top-right primary action + unread dot + `...` or `×`, single-line full-width
 * metadata, timestamp below, and ReacherX's real `DmComposer` for editing).
 */
export function TeamApprovalNotificationsSection({
  drafts,
  accounts,
  members,
  currentMember,
  onApproveDraft,
  onDeclineDraft,
  onUpdatePendingDraft,
  onWithdrawPendingDraft,
  onResubmitDeclinedDraft,
}: TeamApprovalNotificationsSectionProps) {
  const router = useRouter();
  const { routes } = useActiveUseCaseLabels();
  const { currentUser } = useViewerXComposerIdentity();
  const [editingDraftId, setEditingDraftId] = React.useState<string | null>(
    null
  );

  if (drafts.length === 0) {
    return null;
  }

  const pendingDrafts = drafts.filter((draft) => draft.status === "pending");
  const myDeclinedDrafts = drafts.filter(
    (draft) =>
      draft.status === "declined" &&
      draft.draftedByMemberId === currentMember?.id
  );

  if (pendingDrafts.length === 0 && myDeclinedDrafts.length === 0) {
    return null;
  }

  const openProspect = (prospectId?: string) => {
    if (!prospectId) return;
    router.push(routes.detailHref(prospectId));
  };

  const renderInlineComposer = (
    draft: ApprovalDraft,
    submitLabel: string,
    onSave: (text: string) => void
  ) => {
    const isLinkedIn = draft.platform === "linkedin";
    const maxLength = isLinkedIn ? LINKEDIN_DM_TEXT_MAX : X_DM_TEXT_MAX;

    return (
      <div onClick={(event) => event.stopPropagation()}>
        <DmComposer
          key={`approval-composer:${draft.id}:${draft.message}`}
          currentUser={currentUser}
          initialContent={buildSerializedTextState(draft.message)}
          maxLength={maxLength}
          submitButtonText={submitLabel}
          submitButtonVariant="text"
          submitOnEnter={false}
          submitMode="confirmed"
          allowedMediaKinds={
            isLinkedIn
              ? ["image", "gif", "video", "file"]
              : ["image", "gif", "video"]
          }
          inlineAutocompleteContext={{
            surfaceLabel: isLinkedIn ? "linkedin_dm_composer" : "x_dm_composer",
            platform: draft.platform,
            prospectId: draft.prospectId ?? draft.id,
            maxLength,
            characterCountMode: "raw",
          }}
          entityMentions={
            draft.prospectId
              ? {
                  prospectId: draft.prospectId,
                  attachmentDestination: {
                    platform: draft.platform,
                    surface: "dm",
                  },
                  remoteAllowedKinds: ["prospect", "post", "attachment"],
                  personTextMode: isLinkedIn ? "label" : "handle",
                }
              : undefined
          }
          submitToolbarStart={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setEditingDraftId(null)}
            >
              Cancel
            </Button>
          }
          onSubmit={(content: SerializedEditorState) => {
            const nextText = extractTextFromEditorState(content).trim();
            if (!nextText) return;
            onSave(nextText);
            setEditingDraftId(null);
          }}
        />
      </div>
    );
  };

  return (
    <div aria-label="Team draft approvals">
      {pendingDrafts.map((draft) => {
        const account = accounts.find((item) => item.id === draft.accountId);
        const author = members.find(
          (member) => member.id === draft.draftedByMemberId
        );
        const canApprove =
          account?.ownerMemberId === currentMember?.id ||
          currentMember?.role === "owner";
        const isAuthor = draft.draftedByMemberId === currentMember?.id;
        const isEditing = editingDraftId === draft.id;
        const kindLabel = getDraftKindPrefix(draft.kind);
        const isClickable = Boolean(draft.prospectId) && !isEditing;

        return (
          <article
            key={draft.id}
            className={cn(
              "flex items-start gap-3 px-4 py-4",
              isClickable && "cursor-pointer"
            )}
            role={isClickable ? "button" : undefined}
            tabIndex={isClickable ? 0 : undefined}
            onClick={() => {
              if (isClickable) {
                openProspect(draft.prospectId);
              }
            }}
            onKeyDown={(event) => {
              if (isClickable && event.key === "Enter") {
                openProspect(draft.prospectId);
              }
            }}
          >
            <div className="shrink-0 pt-0.5">
              <ProspectPlatformAvatar platform={draft.platform} badgeSize="sm">
                <Avatar className="ring-border size-8 ring-1">
                  {draft.prospectAvatarUrl ? (
                    <AvatarImage
                      src={draft.prospectAvatarUrl}
                      alt={draft.prospectName}
                    />
                  ) : null}
                  <AvatarFallback className="text-xs">
                    {getInitials(draft.prospectName)}
                  </AvatarFallback>
                </Avatar>
              </ProspectPlatformAvatar>
            </div>

            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate pt-0.5 text-sm font-medium">
                  {draft.prospectId ? (
                    <button
                      type="button"
                      className="font-semibold hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        openProspect(draft.prospectId);
                      }}
                    >
                      {draft.prospectName}
                    </button>
                  ) : (
                    draft.prospectName
                  )}{" "}
                  <span className="text-muted-foreground font-mono text-xs font-normal">
                    {draft.prospectHandle}
                  </span>
                </p>

                {!isEditing && canApprove ? (
                  <div
                    className="flex shrink-0 items-start gap-2 pt-0.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => {
                        onApproveDraft(draft.id, draft.message);
                        toast.success(
                          draft.kind === "plan"
                            ? `Plan approved for ${account?.handle ?? "your account"}`
                            : `Approved and sent from ${account?.handle ?? "your account"}`
                        );
                      }}
                    >
                      Approve
                    </Button>
                    <span
                      className="bg-foreground mt-2 size-2 rounded-full"
                      aria-label="Pending notification"
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="xsIcon"
                          aria-label={`Draft actions for ${draft.prospectName}`}
                        >
                          <MoreHorizIcon className="fill-muted-foreground" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onSelect={() => setEditingDraftId(draft.id)}
                        >
                          <EditIcon className="fill-current" aria-hidden />
                          Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            onDeclineDraft(draft.id);
                            toast.success("Draft declined");
                          }}
                        >
                          <CloseIcon className="fill-current" aria-hidden />
                          Decline
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ) : !isEditing && isAuthor ? (
                  <div
                    className="flex shrink-0 items-start gap-2 pt-0.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setEditingDraftId(draft.id)}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xsIcon"
                      aria-label="Withdraw draft"
                      title="Withdraw draft"
                      onClick={() => {
                        onWithdrawPendingDraft(draft.id);
                        toast.success("Draft withdrawn");
                      }}
                    >
                      <CloseIcon className="size-3.5 fill-current" />
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap">
                {kindLabel ? (
                  <span className="shrink-0">{kindLabel} ·</span>
                ) : null}
                <span className="shrink-0">From</span>
                {account ? (
                  <span className="text-foreground inline-flex min-w-0 items-center gap-1 font-medium">
                    <InlineTextAvatar
                      name={account.displayName}
                      avatarUrl={account.avatarUrl}
                      isOrg={account.accountType === "organization"}
                    />
                    <span className="truncate">{account.displayName}</span>
                  </span>
                ) : (
                  <span className="text-foreground shrink-0">account</span>
                )}
                <span className="shrink-0">·</span>
                <span className="inline-flex min-w-0 items-center gap-1">
                  <span className="shrink-0">By</span>
                  {author ? (
                    <InlineTextAvatar
                      name={author.name}
                      avatarUrl={author.avatarUrl}
                    />
                  ) : null}
                  <span className="text-foreground truncate">
                    {isAuthor ? "you" : (author?.name ?? "Teammate")}
                  </span>
                </span>
              </div>

              {isEditing ? (
                renderInlineComposer(
                  draft,
                  canApprove ? "Save & send" : "Save",
                  (nextText) => {
                    if (canApprove) {
                      onApproveDraft(draft.id, nextText);
                      toast.success(
                        draft.kind === "plan"
                          ? `Plan approved for ${account?.handle ?? "your account"}`
                          : `Approved and sent from ${account?.handle ?? "your account"}`
                      );
                    } else {
                      onUpdatePendingDraft(draft.id, nextText);
                      toast.success("Draft updated");
                    }
                  }
                )
              ) : (
                <p className="bg-muted rounded-md px-3 py-2 text-sm leading-[1.45]">
                  {draft.message}
                </p>
              )}

              <span className="text-muted-foreground block text-sm">
                {draft.createdLabel}
              </span>
            </div>
          </article>
        );
      })}

      {myDeclinedDrafts.map((draft) => {
        const account = accounts.find((item) => item.id === draft.accountId);
        const reviewer = members.find(
          (member) =>
            member.name === draft.resolvedByName ||
            member.id === account?.ownerMemberId
        );
        const isEditing = editingDraftId === draft.id;
        const isClickable = Boolean(draft.prospectId) && !isEditing;

        return (
          <article
            key={draft.id}
            className={cn(
              "flex items-start gap-3 px-4 py-4",
              isClickable && "cursor-pointer"
            )}
            role={isClickable ? "button" : undefined}
            tabIndex={isClickable ? 0 : undefined}
            onClick={() => {
              if (isClickable) {
                openProspect(draft.prospectId);
              }
            }}
            onKeyDown={(event) => {
              if (isClickable && event.key === "Enter") {
                openProspect(draft.prospectId);
              }
            }}
          >
            <div className="shrink-0 pt-0.5">
              <ProspectPlatformAvatar platform={draft.platform} badgeSize="sm">
                <Avatar className="ring-border size-8 ring-1">
                  {draft.prospectAvatarUrl ? (
                    <AvatarImage
                      src={draft.prospectAvatarUrl}
                      alt={draft.prospectName}
                    />
                  ) : null}
                  <AvatarFallback className="text-xs">
                    {getInitials(draft.prospectName)}
                  </AvatarFallback>
                </Avatar>
              </ProspectPlatformAvatar>
            </div>

            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate pt-0.5 text-sm font-medium">
                  {draft.prospectId ? (
                    <button
                      type="button"
                      className="font-semibold hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        openProspect(draft.prospectId);
                      }}
                    >
                      {draft.prospectName}
                    </button>
                  ) : (
                    draft.prospectName
                  )}{" "}
                  <span className="text-muted-foreground font-mono text-xs font-normal">
                    {draft.prospectHandle}
                  </span>
                </p>

                {!isEditing ? (
                  <div
                    className="flex shrink-0 items-start gap-2 pt-0.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setEditingDraftId(draft.id)}
                    >
                      Edit
                    </Button>
                    <span
                      className="bg-foreground mt-2 size-2 rounded-full"
                      aria-label="Pending notification"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xsIcon"
                      aria-label="Dismiss notification"
                      onClick={() => {
                        onWithdrawPendingDraft(draft.id);
                        toast.success("Draft dismissed");
                      }}
                    >
                      <CloseIcon className="size-3.5 fill-current" />
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap">
                <span className="shrink-0">Declined by</span>
                <span className="text-foreground inline-flex min-w-0 items-center gap-1 font-medium">
                  {reviewer ? (
                    <InlineTextAvatar
                      name={reviewer.name}
                      avatarUrl={reviewer.avatarUrl}
                    />
                  ) : null}
                  <span className="truncate">
                    {draft.resolvedByName ?? "owner"}
                  </span>
                </span>
                {account &&
                account.displayName.trim().toLowerCase() !==
                  (draft.resolvedByName ?? "").trim().toLowerCase() ? (
                  <>
                    <span className="shrink-0">·</span>
                    <span className="truncate">From {account.displayName}</span>
                  </>
                ) : null}
              </div>

              {isEditing ? (
                renderInlineComposer(draft, "Resubmit", (nextText) => {
                  onResubmitDeclinedDraft(draft.id, nextText);
                  toast.success("Updated draft resubmitted for approval");
                })
              ) : (
                <p className="bg-muted text-muted-foreground rounded-md px-3 py-2 text-sm leading-[1.45]">
                  {draft.message}
                </p>
              )}

              <span className="text-muted-foreground block text-sm">
                Declined · {draft.resolvedLabel ?? "Recently"}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}
