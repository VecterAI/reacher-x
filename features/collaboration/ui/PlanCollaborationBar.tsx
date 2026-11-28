"use client";

import * as React from "react";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/shared/ui/components/Avatar";
import { Button } from "@/shared/ui/components/Button";
import type {
  ApprovalDraft,
  ConnectedAccount,
  SendBehavior,
  WorkspaceMember,
} from "../lib/types";
import { SendAsAccountPicker } from "./SendAsAccountPicker";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]?.charAt(0).toUpperCase() || "?";
  return (
    (parts[0]?.charAt(0) || "") + (parts[parts.length - 1]?.charAt(0) || "")
  ).toUpperCase();
}

export interface PlanCollaborationBarProps {
  accounts: ConnectedAccount[];
  selectedAccountId: string | undefined;
  onSelectAccount: (accountId: string) => void;
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
  sendBehavior: SendBehavior;
  pendingPlanDraft?: ApprovalDraft;
  isPendingDraftAuthor?: boolean;
  onWithdrawPlanApproval?: () => void;
}

/**
 * Minimal sending-account & approval bar shown inside OutreachPlanCard only
 * when 2+ usable accounts exist on that platform or approval is required.
 */
export function PlanCollaborationBar({
  accounts,
  selectedAccountId,
  onSelectAccount,
  currentMember,
  members,
  sendBehavior,
  pendingPlanDraft,
  isPendingDraftAuthor,
  onWithdrawPlanApproval,
}: PlanCollaborationBarProps) {
  const showPicker = accounts.length > 1;
  const showApprovalHint = sendBehavior.kind === "approval_required";
  const draftAuthor = pendingPlanDraft
    ? members.find((member) => member.id === pendingPlanDraft.draftedByMemberId)
    : undefined;

  if (!showPicker && !showApprovalHint && !pendingPlanDraft) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {showPicker ? (
          <SendAsAccountPicker
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            onSelectAccount={onSelectAccount}
            currentMember={currentMember}
            members={members}
          />
        ) : null}

        {pendingPlanDraft ? (
          isPendingDraftAuthor ? (
            <span className="text-muted-foreground text-xs">
              Waiting for approval
            </span>
          ) : (
            <span className="text-muted-foreground inline-flex min-w-0 items-center gap-1.5 text-xs">
              {draftAuthor ? (
                <Avatar className="size-4 shrink-0">
                  {draftAuthor.avatarUrl ? (
                    <AvatarImage
                      src={draftAuthor.avatarUrl}
                      alt={draftAuthor.name}
                    />
                  ) : null}
                  <AvatarFallback className="text-[9px]">
                    {getInitials(draftAuthor.name)}
                  </AvatarFallback>
                </Avatar>
              ) : null}
              <span>Requested by {draftAuthor?.name ?? "teammate"}</span>
            </span>
          )
        ) : showApprovalHint ? (
          <span className="text-muted-foreground text-xs">Needs approval</span>
        ) : null}
      </div>

      {pendingPlanDraft && isPendingDraftAuthor && onWithdrawPlanApproval ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onWithdrawPlanApproval}
        >
          Withdraw
        </Button>
      ) : null}
    </div>
  );
}
