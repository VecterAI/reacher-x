"use client";

import * as React from "react";
import {
  getSendBehaviorForAccount,
  getUsableSocialAccountsForMember,
} from "./types";
import { useCollaborationPrototype } from "./store";

export interface DmConversationPrivacy {
  hidden: boolean;
  privateOwnerName: string | null;
  showWorkspaceScopeHint: boolean;
}

/**
 * Shared composer and visibility state for X and LinkedIn DM panels.
 * Resolves usable accounts for the current platform, active sending account,
 * workspace default account, approval gating, and private-account DM masking.
 */
export function useDmCollaborationAccount(platform: "twitter" | "linkedin") {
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

  const defaultAccountId =
    collaboration.state.workspaceDefaultAccountIds[platform];

  const initialAccountId = React.useMemo(() => {
    if (
      defaultAccountId &&
      platformAccounts.some((account) => account.id === defaultAccountId)
    ) {
      return defaultAccountId;
    }
    return platformAccounts[0]?.id;
  }, [defaultAccountId, platformAccounts]);

  const [selectedAccountId, setSelectedAccountId] = React.useState<
    string | undefined
  >(() => initialAccountId);

  React.useEffect(() => {
    if (
      !selectedAccountId ||
      !platformAccounts.some((account) => account.id === selectedAccountId)
    ) {
      setSelectedAccountId(initialAccountId);
    }
  }, [initialAccountId, platformAccounts, selectedAccountId]);

  const selectedAccount =
    platformAccounts.find((account) => account.id === selectedAccountId) ??
    platformAccounts[0];

  const sendBehavior = collaboration.active
    ? getSendBehaviorForAccount(
        selectedAccount,
        collaboration.currentMember,
        collaboration.state.members
      )
    : ({ kind: "direct", reason: "" } as const);

  const conversationPrivacy = React.useMemo<DmConversationPrivacy>(() => {
    if (!collaboration.active || !collaboration.isShared) {
      return {
        hidden: false,
        privateOwnerName: null,
        showWorkspaceScopeHint: false,
      };
    }

    const allPlatformAccounts = collaboration.state.accounts.filter(
      (account) => account.platform === platform
    );
    const sharedPlatformAccounts = allPlatformAccounts.filter(
      (account) => account.sharingMode !== "private"
    );
    const ownPlatformAccounts = allPlatformAccounts.filter(
      (account) => account.ownerMemberId === collaboration.currentMember?.id
    );

    if (
      sharedPlatformAccounts.length === 0 &&
      ownPlatformAccounts.length === 0
    ) {
      const privateAccount = allPlatformAccounts[0];
      const owner = collaboration.state.members.find(
        (member) => member.id === privateAccount?.ownerMemberId
      );
      return {
        hidden: true,
        privateOwnerName: owner?.name ?? "the account owner",
        showWorkspaceScopeHint: false,
      };
    }

    return {
      hidden: false,
      privateOwnerName: null,
      showWorkspaceScopeHint: sharedPlatformAccounts.length > 0,
    };
  }, [
    collaboration.active,
    collaboration.currentMember?.id,
    collaboration.isShared,
    collaboration.state.accounts,
    collaboration.state.members,
    platform,
  ]);

  return {
    active: collaboration.active,
    isShared: collaboration.isShared,
    isViewer,
    currentMember: collaboration.currentMember,
    members: collaboration.state.members,
    platformAccounts,
    selectedAccount,
    setSelectedAccountId,
    sendBehavior,
    conversationPrivacy,
  };
}
