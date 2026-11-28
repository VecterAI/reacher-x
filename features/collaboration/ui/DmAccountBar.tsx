"use client";

import * as React from "react";
import { LockIcon } from "@/shared/ui/components/icons";
import {
  getSendBehaviorForAccount,
  type ConnectedAccount,
  type WorkspaceMember,
} from "../lib/types";
import { SendAsAccountPicker } from "./SendAsAccountPicker";
import { SocialAccountAvatar } from "./SocialAccountAvatar";

export interface DmAccountBarProps {
  accounts: ConnectedAccount[];
  selectedAccountId: string | undefined;
  onSelectAccount: (accountId: string) => void;
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
}

/**
 * Minimal top hairline strip rendered inside DmComposer only when the user can
 * switch between 2+ accounts or when the active account requires approval.
 * Renders nothing for solo 1-account users.
 */
export function DmAccountBar({
  accounts,
  selectedAccountId,
  onSelectAccount,
  currentMember,
  members,
}: DmAccountBarProps) {
  const selected =
    accounts.find((account) => account.id === selectedAccountId) ?? accounts[0];
  const behavior = getSendBehaviorForAccount(selected, currentMember, members);

  if (accounts.length <= 1 && behavior.kind !== "approval_required") {
    return null;
  }

  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      {accounts.length > 1 ? (
        <SendAsAccountPicker
          accounts={accounts}
          selectedAccountId={selected?.id}
          onSelectAccount={onSelectAccount}
          currentMember={currentMember}
          members={members}
        />
      ) : selected ? (
        <span className="inline-flex min-w-0 items-center gap-1.5 px-1.5 py-0.5">
          <SocialAccountAvatar
            account={selected}
            size="xs"
            showPlatformBadge={false}
          />
          <span className="text-foreground truncate text-xs font-medium">
            {selected.displayName}
          </span>
        </span>
      ) : (
        <span />
      )}

      {behavior.kind === "approval_required" ? (
        <span className="text-muted-foreground shrink-0 pr-1 text-xs">
          Needs approval
        </span>
      ) : null}
    </div>
  );
}

/**
 * Calm read-only bar shown instead of DmComposer for workspace Viewers.
 */
export function DmViewerReadOnlyBar() {
  return (
    <div className="text-muted-foreground bg-muted/60 border-border flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs">
      <LockIcon className="size-3.5 shrink-0 fill-current" />
      <span>You have view-only access to this workspace.</span>
    </div>
  );
}

/**
 * Calm privacy state shown when the account owner keeps this platform set to
 * "Only me" and the current teammate has no shared or personal account here.
 */
export function DmPrivateConversationNotice({
  ownerName,
  platform,
}: {
  ownerName: string;
  platform: "twitter" | "linkedin";
}) {
  const platformLabel = platform === "linkedin" ? "LinkedIn" : "X/Twitter";
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
      <div className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <LockIcon className="size-4 fill-current" />
      </div>
      <h2 className="text-foreground mt-3 text-sm font-medium">
        Private to {ownerName}
      </h2>
      <p className="text-muted-foreground mt-1 max-w-xs text-xs leading-5">
        {ownerName} keeps their {platformLabel} account set to &ldquo;Only
        me&rdquo;. Messages on private accounts stay hidden from the rest of the
        workspace.
      </p>
    </div>
  );
}
