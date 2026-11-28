"use client";

import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/components/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/components/Select";
import {
  AddIcon,
  FilledLinkedinIcon,
  FilledTwitterIcon,
} from "@/shared/ui/components/icons";
import {
  formatSharingModeLabel,
  formatTeammateAccountAccessLabel,
  getUsableSocialAccountsForMember,
  type AccountSharingMode,
  type ConnectedAccount,
  type WorkspaceMember,
} from "../lib/types";
import { SendAsAccountPicker } from "./SendAsAccountPicker";
import { SocialAccountAvatar } from "./SocialAccountAvatar";

export interface WorkspaceAccountsPanelProps {
  accounts: ConnectedAccount[];
  workspaceDefaultAccountIds: Partial<Record<"twitter" | "linkedin", string>>;
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
  isSharedWorkspace: boolean;
  onConnectAccount: (platform: "twitter" | "linkedin") => void;
  onSetWorkspaceDefault: (
    platform: "twitter" | "linkedin",
    accountId: string
  ) => void;
  onSetSharingMode: (accountId: string, mode: AccountSharingMode) => void;
}

/**
 * Open, borderless `Workspace > Accounts` tab matching ReacherX's settings
 * language (`size-9` `SocialAccountAvatar` for connected accounts, `size-9`
 * filled tiles matching `LinkedAccountRow` for platform icons).
 */
export function WorkspaceAccountsPanel({
  accounts,
  workspaceDefaultAccountIds,
  currentMember,
  members,
  isSharedWorkspace,
  onConnectAccount,
  onSetWorkspaceDefault,
  onSetSharingMode,
}: WorkspaceAccountsPanelProps) {
  const isViewer = currentMember?.role === "viewer";

  const mySocialAccounts = accounts.filter(
    (account) => account.ownerMemberId === currentMember?.id
  );

  const teammateAccounts = isSharedWorkspace
    ? accounts.filter(
        (account) =>
          account.ownerMemberId !== currentMember?.id &&
          account.sharingMode !== "private"
      )
    : [];

  const usableAccounts = getUsableSocialAccountsForMember(
    accounts,
    currentMember
  );
  const usableTwitter = usableAccounts.filter(
    (account) => account.platform === "twitter"
  );
  const usableLinkedin = usableAccounts.filter(
    (account) => account.platform === "linkedin"
  );
  const showDefaultSection =
    !isViewer && (usableTwitter.length > 1 || usableLinkedin.length > 1);

  return (
    <div className="space-y-8">
      {!isViewer ? (
        <section className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-medium">Your accounts</h2>
              <p className="text-muted-foreground mt-0.5 text-xs">
                {isSharedWorkspace
                  ? "Choose who can send from your accounts here."
                  : "Social accounts connected to your profile."}
              </p>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="xs">
                  <AddIcon className="fill-current" />
                  Add
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    onConnectAccount("twitter");
                    toast.success("Connected another X account");
                  }}
                >
                  <FilledTwitterIcon className="text-foreground size-4" />
                  X/Twitter
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    onConnectAccount("linkedin");
                    toast.success("Connected another LinkedIn account");
                  }}
                >
                  <FilledLinkedinIcon className="text-foreground size-4" />
                  LinkedIn
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {mySocialAccounts.length > 0 ? (
            <ul className="flex w-full min-w-0 flex-col p-0" role="list">
              {mySocialAccounts.map((account) => (
                <li
                  key={account.id}
                  className="flex min-w-0 items-center justify-between gap-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <SocialAccountAvatar account={account} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {account.displayName}
                      </p>
                      <p className="text-muted-foreground truncate font-mono text-xs">
                        {account.handle}
                      </p>
                    </div>
                  </div>

                  {isSharedWorkspace ? (
                    <div className="shrink-0">
                      <Select
                        value={account.sharingMode}
                        onValueChange={(value) => {
                          const mode = value as AccountSharingMode;
                          onSetSharingMode(account.id, mode);
                          toast.success(
                            `${account.displayName} set to "${formatSharingModeLabel(mode)}"`
                          );
                        }}
                      >
                        <SelectTrigger
                          size="xs"
                          className="w-auto"
                          aria-label={`Workspace access for ${account.displayName}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="private">Only me</SelectItem>
                          <SelectItem value="draft_approval">
                            Needs approval
                          </SelectItem>
                          <SelectItem value="shared_send">Can send</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground py-2 text-xs">
              No social accounts connected yet. Click Add above to connect X or
              LinkedIn.
            </p>
          )}
        </section>
      ) : null}

      {teammateAccounts.length > 0 ? (
        <section className="space-y-2">
          <div>
            <h2 className="text-sm font-medium">Team accounts</h2>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {isViewer
                ? "Accounts active for outreach in this workspace."
                : "Accounts teammates shared with this workspace."}
            </p>
          </div>
          <ul className="flex w-full min-w-0 flex-col p-0" role="list">
            {teammateAccounts.map((account) => {
              const owner = members.find(
                (member) => member.id === account.ownerMemberId
              );
              const showOwnerSuffix =
                owner &&
                owner.name.trim().toLowerCase() !==
                  account.displayName.trim().toLowerCase();

              return (
                <li
                  key={account.id}
                  className="flex min-w-0 items-center justify-between gap-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <SocialAccountAvatar account={account} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {account.displayName}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">
                        <span className="font-mono">{account.handle}</span>
                        {showOwnerSuffix && owner ? ` · ${owner.name}` : ""}
                      </p>
                    </div>
                  </div>

                  <span className="text-muted-foreground shrink-0 text-xs whitespace-nowrap">
                    {formatTeammateAccountAccessLabel(
                      account.sharingMode,
                      owner?.name
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {showDefaultSection ? (
        <section className="space-y-2">
          <div>
            <h2 className="text-sm font-medium">Default sending account</h2>
            <p className="text-muted-foreground mt-0.5 text-xs">
              Picked first when starting outreach or drafting a message here.
            </p>
          </div>
          <ul className="flex w-full min-w-0 flex-col p-0" role="list">
            {usableTwitter.length > 1 ? (
              <li className="flex min-w-0 items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                    <FilledTwitterIcon className="text-foreground size-5" />
                  </div>
                  <span className="text-sm font-medium">X/Twitter</span>
                </div>
                <SendAsAccountPicker
                  accounts={usableTwitter}
                  selectedAccountId={workspaceDefaultAccountIds.twitter}
                  onSelectAccount={(accountId) => {
                    onSetWorkspaceDefault("twitter", accountId);
                    const picked = usableTwitter.find(
                      (item) => item.id === accountId
                    );
                    if (picked) {
                      toast.success(
                        `${picked.displayName} set as default for X`
                      );
                    }
                  }}
                  currentMember={currentMember}
                  members={members}
                  variant="outline"
                  align="end"
                />
              </li>
            ) : null}

            {usableLinkedin.length > 1 ? (
              <li className="flex min-w-0 items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                    <FilledLinkedinIcon className="text-foreground size-5" />
                  </div>
                  <span className="text-sm font-medium">LinkedIn</span>
                </div>
                <SendAsAccountPicker
                  accounts={usableLinkedin}
                  selectedAccountId={workspaceDefaultAccountIds.linkedin}
                  onSelectAccount={(accountId) => {
                    onSetWorkspaceDefault("linkedin", accountId);
                    const picked = usableLinkedin.find(
                      (item) => item.id === accountId
                    );
                    if (picked) {
                      toast.success(
                        `${picked.displayName} set as default for LinkedIn`
                      );
                    }
                  }}
                  currentMember={currentMember}
                  members={members}
                  variant="outline"
                  align="end"
                />
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
