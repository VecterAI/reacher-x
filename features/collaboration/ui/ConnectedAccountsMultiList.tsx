"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/components/AlertDialog";
import { Button } from "@/shared/ui/components/Button";
import {
  FilledLinkedinIcon,
  FilledTwitterIcon,
  GoogleIcon,
} from "@/shared/ui/components/icons";
import type { ConnectedAccount, WorkspaceMember } from "../lib/types";
import { SocialAccountAvatar } from "./SocialAccountAvatar";

export interface ConnectedAccountsMultiListProps {
  googleEmail: string;
  googleConnectedLabel: string;
  accounts: ConnectedAccount[];
  currentMember: WorkspaceMember | undefined;
  onConnectAccount: (platform: "twitter" | "linkedin") => void;
  onDisconnectAccount: (accountId: string) => void;
}

function AccountRow({
  leading,
  title,
  subtitle,
  action,
}: {
  leading: React.ReactNode;
  title: string;
  subtitle: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-center justify-between gap-3 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="shrink-0">{leading}</div>
        <div className="min-w-0 flex-1">
          <p className="text-foreground truncate text-sm font-medium">
            {title}
          </p>
          <p className="text-muted-foreground truncate text-xs">{subtitle}</p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}

/**
 * Clean personal Connected accounts view (`Settings > Connected accounts`).
 * Open unbordered rows directly on the canvas matching production
 * `LinkedAccountRow` (`size-9` filled tiles for icons, `size-9`
 * `SocialAccountAvatar` for connected social accounts).
 */
export function ConnectedAccountsMultiList({
  googleEmail,
  googleConnectedLabel,
  accounts,
  currentMember,
  onConnectAccount,
  onDisconnectAccount,
}: ConnectedAccountsMultiListProps) {
  const isViewer = currentMember?.role === "viewer";

  const myTwitterAccounts = accounts.filter(
    (account) =>
      account.platform === "twitter" &&
      account.ownerMemberId === currentMember?.id
  );
  const myLinkedinAccounts = accounts.filter(
    (account) =>
      account.platform === "linkedin" &&
      account.ownerMemberId === currentMember?.id
  );

  const renderSocialAccountRow = (account: ConnectedAccount) => (
    <AccountRow
      key={account.id}
      leading={<SocialAccountAvatar account={account} size="md" />}
      title={account.displayName}
      subtitle={
        <>
          <span className="font-mono">{account.handle}</span>
          {account.writingStyleStatus === "learning" ? " · Learning style" : ""}
        </>
      }
      action={
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="outline" size="xs">
              Disconnect
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Disconnect {account.displayName}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                ReacherX will stop sending messages or syncing from{" "}
                {account.handle}. You can reconnect it anytime.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel size="xs">Cancel</AlertDialogCancel>
              <AlertDialogAction
                size="xs"
                onClick={() => {
                  onDisconnectAccount(account.id);
                  toast.success(`Disconnected ${account.displayName}`);
                }}
              >
                Disconnect
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      }
    />
  );

  return (
    <div className="min-w-0 space-y-6">
      <section className="space-y-1">
        <h2 className="text-muted-foreground text-xs font-medium">Sign-in</h2>
        <ul className="flex w-full min-w-0 flex-col p-0" role="list">
          <AccountRow
            leading={
              <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                <GoogleIcon className="text-foreground size-5" />
              </div>
            }
            title="Google"
            subtitle={
              <span className="font-mono">
                {currentMember?.email ?? googleEmail}
              </span>
            }
            action={
              <span className="text-muted-foreground text-xs whitespace-nowrap">
                {googleConnectedLabel}
              </span>
            }
          />
        </ul>
      </section>

      {!isViewer ? (
        <section className="space-y-1">
          <h2 className="text-muted-foreground text-xs font-medium">
            Social accounts
          </h2>
          <ul className="flex w-full min-w-0 flex-col p-0" role="list">
            {myTwitterAccounts.map(renderSocialAccountRow)}

            {myTwitterAccounts.length === 0 ? (
              <AccountRow
                leading={
                  <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                    <FilledTwitterIcon className="text-foreground size-5" />
                  </div>
                }
                title="X/Twitter"
                subtitle="Not connected"
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      onConnectAccount("twitter");
                      toast.success("Connected X account");
                    }}
                  >
                    Connect
                  </Button>
                }
              />
            ) : null}

            {myLinkedinAccounts.map(renderSocialAccountRow)}

            {myLinkedinAccounts.length === 0 ? (
              <AccountRow
                leading={
                  <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                    <FilledLinkedinIcon className="text-foreground size-5" />
                  </div>
                }
                title="LinkedIn"
                subtitle="Not connected"
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      onConnectAccount("linkedin");
                      toast.success("Connected LinkedIn account");
                    }}
                  >
                    Connect
                  </Button>
                }
              />
            ) : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
