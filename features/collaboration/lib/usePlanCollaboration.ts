"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  getSendBehaviorForAccount,
  getUsableSocialAccountsForMember,
} from "./types";
import {
  approveApprovalDraft,
  declineApprovalDraft,
  queueApprovalDraft,
  setPlanAccount,
  useCollaborationPrototype,
  withdrawPendingDraft,
} from "./store";

export interface UsePlanCollaborationArgs {
  planId?: string;
  platform?: "twitter" | "linkedin";
  prospectId?: string;
  prospectName?: string;
  prospectHandle?: string;
  prospectAvatarUrl?: string;
}

/**
 * Shared collaboration rules for OutreachPlanSection, AgentPlanPanel, and
 * inline Agent plan previews.
 * Resolves per-plan sending account, workspace defaults, Viewer read-only lock,
 * and Owner approval gating for Editors.
 */
export function usePlanCollaboration({
  planId,
  platform = "linkedin",
  prospectId,
  prospectName,
  prospectHandle,
  prospectAvatarUrl,
}: UsePlanCollaborationArgs) {
  const collaboration = useCollaborationPrototype();
  const isViewer =
    collaboration.active && collaboration.currentMember?.role === "viewer";

  const platformAccounts = React.useMemo(
    () =>
      getUsableSocialAccountsForMember(
        collaboration.state.accounts,
        collaboration.currentMember
      ).filter((account) => account.platform === platform),
    [collaboration.state.accounts, collaboration.currentMember, platform]
  );

  const preferredAccountId =
    (planId ? collaboration.state.planAccountIds[planId] : undefined) ??
    collaboration.state.workspaceDefaultAccountIds[platform];

  const selectedAccount =
    platformAccounts.find((account) => account.id === preferredAccountId) ??
    platformAccounts[0];

  const sendBehavior = collaboration.active
    ? getSendBehaviorForAccount(
        selectedAccount,
        collaboration.currentMember,
        collaboration.state.members
      )
    : ({ kind: "direct", reason: "" } as const);

  const pendingPlanDraft = React.useMemo(() => {
    if (!collaboration.active || !planId) return undefined;
    return collaboration.state.drafts.find(
      (draft) =>
        draft.status === "pending" &&
        draft.kind === "plan" &&
        draft.planId === planId
    );
  }, [collaboration.active, collaboration.state.drafts, planId]);

  const canApprovePendingDraft = Boolean(
    pendingPlanDraft &&
    (collaboration.currentMember?.role === "owner" ||
      collaboration.state.accounts.find(
        (acc) => acc.id === pendingPlanDraft.accountId
      )?.ownerMemberId === collaboration.currentMember?.id)
  );

  const isPendingDraftAuthor = Boolean(
    pendingPlanDraft &&
    pendingPlanDraft.draftedByMemberId === collaboration.currentMember?.id
  );

  const onSelectAccount = React.useCallback(
    (accountId: string) => {
      if (!planId) return;
      setPlanAccount(planId, accountId);
    },
    [planId]
  );

  const requestPlanApproval = React.useCallback(
    (rationale?: string) => {
      if (!selectedAccount || sendBehavior.kind !== "approval_required") {
        return;
      }
      queueApprovalDraft({
        kind: "plan",
        prospectId,
        planId,
        prospectName: prospectName ?? "Candidate",
        prospectHandle: prospectHandle ?? `@${platform}`,
        prospectAvatarUrl,
        platform,
        accountId: selectedAccount.id,
        message:
          rationale?.trim() ||
          `Approve outreach plan to run from ${selectedAccount.handle}.`,
      });
      toast.success(`Plan sent to ${sendBehavior.approverName} for approval`);
    },
    [
      planId,
      platform,
      prospectAvatarUrl,
      prospectHandle,
      prospectId,
      prospectName,
      selectedAccount,
      sendBehavior,
    ]
  );

  const requestTaskApproval = React.useCallback(
    (args: { taskId: string; description: string; content?: string }) => {
      if (!selectedAccount || sendBehavior.kind !== "approval_required") {
        return;
      }
      queueApprovalDraft({
        kind: "task",
        prospectId,
        planId,
        taskId: args.taskId,
        prospectName: prospectName ?? "Candidate",
        prospectHandle: prospectHandle ?? `@${platform}`,
        prospectAvatarUrl,
        platform,
        accountId: selectedAccount.id,
        message: args.content?.trim() || args.description,
      });
      toast.success(`Task sent to ${sendBehavior.approverName} for approval`);
    },
    [
      planId,
      platform,
      prospectAvatarUrl,
      prospectHandle,
      prospectId,
      prospectName,
      selectedAccount,
      sendBehavior,
    ]
  );

  const withdrawPlanApproval = React.useCallback(() => {
    if (!pendingPlanDraft) return;
    withdrawPendingDraft(pendingPlanDraft.id);
    toast.success("Approval request withdrawn");
  }, [pendingPlanDraft]);

  const approvePendingPlanDraft = React.useCallback(() => {
    if (!pendingPlanDraft) return;
    approveApprovalDraft(pendingPlanDraft.id);
  }, [pendingPlanDraft]);

  const declinePendingPlanDraft = React.useCallback(() => {
    if (!pendingPlanDraft) return;
    declineApprovalDraft(pendingPlanDraft.id);
    toast.success("Plan approval declined");
  }, [pendingPlanDraft]);

  const showAccountControls =
    collaboration.active &&
    !isViewer &&
    (platformAccounts.length > 1 || sendBehavior.kind === "approval_required");

  const approverFirstName =
    sendBehavior.kind === "approval_required"
      ? sendBehavior.approverName.split(" ")[0]
      : undefined;

  return {
    active: collaboration.active,
    isShared: collaboration.isShared,
    isViewer,
    currentMember: collaboration.currentMember,
    members: collaboration.state.members,
    platformAccounts,
    selectedAccount,
    onSelectAccount,
    sendBehavior,
    showAccountControls,
    pendingPlanDraft,
    canApprovePendingDraft,
    isPendingDraftAuthor,
    approverFirstName,
    requestPlanApproval,
    requestTaskApproval,
    withdrawPlanApproval,
    approvePendingPlanDraft,
    declinePendingPlanDraft,
  };
}
