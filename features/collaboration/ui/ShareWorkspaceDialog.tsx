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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/components/Dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { Input } from "@/shared/ui/components/Input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/components/Select";
import {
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

export interface ShareWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceName: string;
  currentMember: WorkspaceMember | undefined;
  members: WorkspaceMember[];
  pendingInvites: WorkspaceInvite[];
  inviteLink: WorkspaceInviteLink;
  onInviteByEmail: (
    email: string,
    role: Exclude<WorkspaceRole, "owner">
  ) => void;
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
 * Structured workspace Invite dialog matching WorkspaceSystemStatusDialog's
 * bordered header/body/footer rhythm and stock `sm` (primary) / `xs` (secondary)
 * sizing hierarchy.
 */
export function ShareWorkspaceDialog({
  open,
  onOpenChange,
  workspaceName,
  currentMember,
  members,
  pendingInvites,
  inviteLink,
  onInviteByEmail,
  onRevokeInvite,
  onToggleInviteLink,
  onSetInviteLinkRole,
  onUpdateMemberRole,
  onUpdateMemberCapabilities,
  onRemoveMember,
}: ShareWorkspaceDialogProps) {
  const [email, setEmail] = React.useState("");
  const [inviteRole, setInviteRole] =
    React.useState<Exclude<WorkspaceRole, "owner">>("editor");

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

  const handleInviteSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes("@")) {
      toast.error("Enter a valid email address.");
      return;
    }
    onInviteByEmail(trimmed, inviteRole);
    setEmail("");
    toast.success(`Invite sent to ${trimmed}`);
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard?.writeText(inviteLink.url);
    } catch {
      // Clipboard may be restricted in headless contexts.
    }
    toast.success("Invite link copied");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-0 overflow-hidden p-0">
        <DialogHeader className="border-border border-b px-4 py-3 text-left">
          <DialogTitle>Invite to workspace</DialogTitle>
          <DialogDescription className="truncate text-xs">
            {workspaceName}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-4 py-4">
          {canManage ? (
            <form onSubmit={handleInviteSubmit} className="flex min-w-0 gap-2">
              <Input
                type="email"
                size="sm"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="Email address"
                aria-label="Invite by email"
                className="min-w-0 flex-1"
              />
              <Select
                value={inviteRole}
                onValueChange={(value) =>
                  setInviteRole(value as Exclude<WorkspaceRole, "owner">)
                }
              >
                <SelectTrigger size="sm" className="w-24 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="editor">Editor</SelectItem>
                  <SelectItem value="viewer">Viewer</SelectItem>
                </SelectContent>
              </Select>
              <Button type="submit" size="sm" className="shrink-0">
                Invite
              </Button>
            </form>
          ) : null}

          <ul className="space-y-3" role="list" aria-label="People with access">
            {members.map((member) => {
              const isSelf = member.id === currentMember?.id;
              const isOwner = member.role === "owner";
              const isCustomized = hasCustomCapabilities(member);

              return (
                <li
                  key={member.id}
                  className="flex min-w-0 items-start justify-between gap-3"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Avatar className="mt-0.5 size-9 shrink-0">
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
                        {isCustomized ? " · Custom" : ""}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    {isOwner || !canManage || isSelf ? (
                      <span className="text-muted-foreground px-1.5 text-xs">
                        {formatRoleLabel(member.role)}
                      </span>
                    ) : (
                      <>
                        <Select
                          value={member.role}
                          onValueChange={(value) => {
                            onUpdateMemberRole(
                              member.id,
                              value as WorkspaceRole
                            );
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
                className="flex min-w-0 items-start justify-between gap-3"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <div className="bg-muted text-foreground mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full">
                    <MailIcon className="size-5 fill-current" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm">{invite.email}</p>
                    <p className="text-muted-foreground text-xs">
                      Invited · {formatRoleLabel(invite.role)} ·{" "}
                      {invite.sentLabel}
                    </p>
                  </div>
                </div>

                {canManage ? (
                  <div className="shrink-0 pt-0.5">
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
                            toast.success(
                              `Canceled invite for ${invite.email}`
                            );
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
        </div>

        <div className="border-border flex items-start justify-between gap-3 border-t px-4 py-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="bg-muted text-foreground mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md">
              {inviteLink.enabled ? (
                <LinkIcon className="size-5 fill-current" />
              ) : (
                <LockIcon className="size-5 fill-current" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium">Invite link</p>
              <p className="text-muted-foreground text-xs">
                {inviteLink.enabled
                  ? `Anyone with link can ${inviteLink.role === "editor" ? "edit" : "view"}.`
                  : "Only invited people can open."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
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
      </DialogContent>
    </Dialog>
  );
}
