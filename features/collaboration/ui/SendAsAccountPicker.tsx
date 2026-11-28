"use client";

import * as React from "react";
import { Button } from "@/shared/ui/components/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { CheckIcon, KeyboardArrowDownIcon } from "@/shared/ui/components/icons";
import {
  getSendBehaviorForAccount,
  type ConnectedAccount,
  type WorkspaceMember,
} from "../lib/types";
import { SocialAccountAvatar } from "./SocialAccountAvatar";

export interface SendAsAccountPickerProps {
  accounts: ConnectedAccount[];
  selectedAccountId: string | undefined;
  onSelectAccount: (accountId: string) => void;
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
  /** `ghost` for inline composer strips; `outline` for standalone settings rows. */
  variant?: "ghost" | "outline";
  align?: "start" | "end";
}

/**
 * Compact social-app style account switcher menu.
 * Progressive disclosure: returns null when only one usable account exists.
 */
export function SendAsAccountPicker({
  accounts,
  selectedAccountId,
  onSelectAccount,
  currentMember,
  members,
  variant = "ghost",
  align = "start",
}: SendAsAccountPickerProps) {
  if (accounts.length <= 1) {
    return null;
  }

  const selected =
    accounts.find((account) => account.id === selectedAccountId) ?? accounts[0];

  if (!selected) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size="xs"
          className="max-w-56 min-w-0 gap-1.5 font-normal"
          aria-label="Choose account to send from"
        >
          <SocialAccountAvatar
            account={selected}
            size="xs"
            showPlatformBadge={false}
          />
          <span className="text-foreground truncate text-xs font-medium">
            {selected.displayName}
          </span>
          <KeyboardArrowDownIcon className="text-muted-foreground size-3.5 shrink-0 fill-current" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-64">
        <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {accounts.map((account) => {
          const isSelected = account.id === selected.id;
          const behavior = getSendBehaviorForAccount(
            account,
            currentMember,
            members
          );

          return (
            <DropdownMenuItem
              key={account.id}
              onSelect={() => onSelectAccount(account.id)}
              className="flex items-center justify-between gap-2.5 py-2"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <SocialAccountAvatar
                  account={account}
                  size="sm"
                  showPlatformBadge={false}
                />
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">
                    {account.displayName}
                  </p>
                  <p className="text-muted-foreground truncate font-mono text-xs">
                    {account.handle}
                  </p>
                  {behavior.kind === "approval_required" ? (
                    <p className="text-muted-foreground text-xs">
                      Needs approval
                    </p>
                  ) : null}
                </div>
              </div>
              {isSelected ? (
                <CheckIcon className="text-foreground size-3.5 shrink-0 fill-current" />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
