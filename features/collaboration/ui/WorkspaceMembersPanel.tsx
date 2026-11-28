"use client";

import * as React from "react";
import { toast } from "sonner";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/components/Select";
import {
  AddIcon,
  ContentCopyIcon,
  LinkIcon,
  LockIcon,
  MailIcon,
  MoreHorizIcon,
} from "@/shared/ui/components/icons";
import {
  canMemberManageAccess,
  formatRoleLabel,
  hasCustomCapabilities,
  type MemberCapabilities,
  type WorkspaceInvite,
  type WorkspaceInviteLink,
  type WorkspaceMember,
  type WorkspaceRole,
} from "../lib/types";
import { MemberPermissionsPopover } from "./MemberPermissionsPopover";

export interface WorkspaceMembersPanelProps {
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
  pendingInvites: WorkspaceInvite[];
  inviteLink: WorkspaceInviteLink;
  onOpenInvite?: () => void;
  onRevokeInvite: (inviteId: string) => void;
  onToggleInviteLink: (enabled: boolean) => void;
  onSetInviteLinkRole: (role: Exclude<WorkspaceRole, "owner">) => void;
  onUpdateMemberRole: (memberId: string, role: WorkspaceRole) => void;
  onUpdateMemberCapabilities: (
    memberId: string,
    capabilities: MemberCapabilities
  ) => void;
  onRemoveMember: (memberId: string) => void;
}

type LinkAccessValue = "off" | "viewer" | "editor";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]?.charAt(0).toUpperCase() || "?";
  return (
    (parts[0]?.charAt(0) || "") + (parts[parts.length - 1]?.charAt(0) || "")
  ).toUpperCase();
}

/**
 * Open, borderless `Workspace > People` tab with consistent `size-9` leading
 * avatars and filled icon tiles matching production `LinkedAccountRow`.
 */
export function WorkspaceMembersPanel({
  currentMember,
  members,
  pendingInvites,
  inviteLink,
  onOpenInvite,
  onRevokeInvite,
  onToggleInviteLink,
  onSetInviteLinkRole,
  onUpdateMemberRole,
  onUpdateMemberCapabilities,
  onRemoveMember,
}: WorkspaceMembersPanelProps) {
  const canManage = canMemberManageAccess(currentMember);

  const linkValue: LinkAccessValue = !inviteLink.enabled
    ? "off"
    : inviteLink.role;

  const handleLinkAccessChange = (value: LinkAccessValue) => {
    if (value === "off") {
      onToggleInviteLink(false);
      toast.success("Invite link turned off");
      return;
    }
    if (!inviteLink.enabled) {
      onToggleInviteLink(true);
    }
    onSetInviteLinkRole(value);
    toast.success(
      `Anyone with link can ${value === "editor" ? "edit" : "view"}`
    );
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard?.writeText(inviteLink.url);
    } catch {
      // Clipboard may be restricted in headless contexts.
    }
    toast.success("Invite link copied");
  };

  const peopleCountLabel =
    pendingInvites.length > 0
      ? `${members.length} ${members.length === 1 ? "person" : "people"} · ${pendingInvites.length} pending`
      : `${members.length} ${members.length === 1 ? "person" : "people"}`;

  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-medium">People</h2>
            <p className="text-muted-foreground mt-0.5 text-xs tabular-nums">
              {peopleCountLabel}
            </p>
          </div>
          {canManage && onOpenInvite ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onOpenInvite}
            >
              <AddIcon className="fill-current" />
              Invite
            </Button>
          ) : null}
        </div>

        <ul
          className="flex w-full min-w-0 flex-col p-0"
          role="list"
          aria-label="Workspace people"
        >
          {members.map((member) => {
            const isSelf = member.id === currentMember?.id;
            const isOwner = member.role === "owner";
            const isCustom = hasCustomCapabilities(member);
            return (
              <li
                key={member.id}
                className="flex min-w-0 items-center justify-between gap-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar className="size-9 shrink-0">
                    {member.avatarUrl ? (
                      <AvatarImage src={member.avatarUrl} alt={member.name} />
                    ) : null}
                    <AvatarFallback className="text-xs">
                      {getInitials(member.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {member.name}
                      {isSelf ? (
                        <span className="text-muted-foreground font-normal">
                          {" "}
                          (you)
                        </span>
                      ) : null}
                    </p>
                    <p className="text-muted-foreground truncate text-xs">
                      {member.email}
                      {isCustom ? " · Custom" : ""}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {isOwner || !canManage || isSelf ? (
                    <span className="text-muted-foreground text-xs">
                      {formatRoleLabel(member.role)}
                    </span>
                  ) : (
                    <>
                      <Select
                        value={member.role}
                        onValueChange={(value) => {
                          onUpdateMemberRole(member.id, value as WorkspaceRole);
                          toast.success(
                            `${member.name} is now ${formatRoleLabel(value as WorkspaceRole)}`
                          );
                        }}
                      >
                        <SelectTrigger size="xs" className="w-auto">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="editor">Editor</SelectItem>
                          <SelectItem value="viewer">Viewer</SelectItem>
                        </SelectContent>
                      </Select>
                      <MemberPermissionsPopover
                        member={member}
                        onUpdateCapabilities={(capabilities) => {
                          onUpdateMemberCapabilities(member.id, capabilities);
                          toast.success(
                            `Updated permissions for ${member.name}`
                          );
                        }}
                        onRemove={() => {
                          onRemoveMember(member.id);
                          toast.success(`Removed ${member.name}`);
                        }}
                      />
                    </>
                  )}
                </div>
              </li>
            );
          })}

          {pendingInvites.map((invite) => (
            <li
              key={invite.id}
              className="flex min-w-0 items-center justify-between gap-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-full">
                  <MailIcon className="size-5 fill-current" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm">{invite.email}</p>
                  <p className="text-muted-foreground truncate text-xs">
                    Invited · {formatRoleLabel(invite.role)} ·{" "}
                    {invite.sentLabel}
                  </p>
                </div>
              </div>

              {canManage ? (
                <div className="shrink-0">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="xsIcon"
                        aria-label={`Invite options for ${invite.email}`}
                      >
                        <MoreHorizIcon className="fill-muted-foreground" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() =>
                          toast.success(`Resent invite to ${invite.email}`)
                        }
                      >
                        Resend
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          onRevokeInvite(invite.id);
                          toast.success(`Canceled invite for ${invite.email}`);
                        }}
                      >
                        Cancel invite
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Invite link</h2>
        <div className="flex items-center justify-between gap-3 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
              {inviteLink.enabled ? (
                <LinkIcon className="size-5 fill-current" />
              ) : (
                <LockIcon className="size-5 fill-current" />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {inviteLink.enabled
                  ? `Anyone with link can ${inviteLink.role === "editor" ? "edit" : "view"}`
                  : "Link sharing is off"}
              </p>
              <p className="text-muted-foreground truncate text-xs">
                {inviteLink.enabled
                  ? "Share this link to add people quickly."
                  : "Only invited people can open this workspace."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {canManage ? (
              <Select
                value={linkValue}
                onValueChange={(value) =>
                  handleLinkAccessChange(value as LinkAccessValue)
                }
              >
                <SelectTrigger
                  size="xs"
                  className="w-auto"
                  aria-label="Invite link access"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">Off</SelectItem>
                  <SelectItem value="viewer">Can view</SelectItem>
                  <SelectItem value="editor">Can edit</SelectItem>
                </SelectContent>
              </Select>
            ) : null}

            {inviteLink.enabled ? (
              <Button
                type="button"
                variant="outline"
                size="xsIcon"
                aria-label="Copy invite link"
                title="Copy invite link"
                onClick={handleCopyLink}
              >
                <ContentCopyIcon className="size-3.5 fill-current" />
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
