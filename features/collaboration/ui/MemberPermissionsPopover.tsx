"use client";

import * as React from "react";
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
import { Label } from "@/shared/ui/components/Label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/components/Popover";
import { Separator } from "@/shared/ui/components/Separator";
import { Switch } from "@/shared/ui/components/Switch";
import { DeleteIcon, MoreHorizIcon } from "@/shared/ui/components/icons";
import type { MemberCapabilities, WorkspaceMember } from "../lib/types";

export interface MemberPermissionsPopoverProps {
  member: WorkspaceMember;
  onUpdateCapabilities: (capabilities: MemberCapabilities) => void;
  onRemove: () => void;
}

/**
 * Member action control for Share/Members rows.
 * - Editors have 3 permission switches + remove, tucked behind a `...` popover.
 * - Viewers only have a single action (remove), so we show a direct `xsIcon`
 *   button with an AlertDialog confirmation instead of a 1-item menu.
 */
export function MemberPermissionsPopover({
  member,
  onUpdateCapabilities,
  onRemove,
}: MemberPermissionsPopoverProps) {
  const isEditor = member.role === "editor";

  if (!isEditor) {
    return (
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xsIcon"
            aria-label={`Remove ${member.name}`}
            title={`Remove ${member.name}`}
          >
            <DeleteIcon className="fill-muted-foreground" />
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {member.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to this workspace right away. You can invite
              them again anytime.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="xs">Cancel</AlertDialogCancel>
            <AlertDialogAction size="xs" onClick={onRemove}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xsIcon"
          aria-label={`More options for ${member.name}`}
        >
          <MoreHorizIcon className="fill-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-4">
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium">{member.name}</p>
            <p className="text-muted-foreground mt-0.5 text-xs">
              Customize what this editor can do.
            </p>
          </div>

          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label
                  htmlFor={`cap-invite-${member.id}`}
                  className="text-xs font-medium"
                >
                  Invite & manage members
                </Label>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Add teammates and change roles.
                </p>
              </div>
              <Switch
                id={`cap-invite-${member.id}`}
                checked={member.capabilities.canInviteMembers}
                onCheckedChange={(checked) =>
                  onUpdateCapabilities({
                    ...member.capabilities,
                    canInviteMembers: checked,
                  })
                }
              />
            </div>

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label
                  htmlFor={`cap-settings-${member.id}`}
                  className="text-xs font-medium"
                >
                  Edit targeting & settings
                </Label>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Change ideal profiles and workspace setup.
                </p>
              </div>
              <Switch
                id={`cap-settings-${member.id}`}
                checked={member.capabilities.canEditSettings}
                onCheckedChange={(checked) =>
                  onUpdateCapabilities({
                    ...member.capabilities,
                    canEditSettings: checked,
                  })
                }
              />
            </div>

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label
                  htmlFor={`cap-approval-${member.id}`}
                  className="text-xs font-medium"
                >
                  Require approval to send
                </Label>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Outgoing messages wait for owner sign-off.
                </p>
              </div>
              <Switch
                id={`cap-approval-${member.id}`}
                checked={member.capabilities.requireApprovalToSend}
                onCheckedChange={(checked) =>
                  onUpdateCapabilities({
                    ...member.capabilities,
                    requireApprovalToSend: checked,
                  })
                }
              />
            </div>
          </div>

          <Separator />

          <div>
            <Button
              type="button"
              variant="destructive"
              size="xs"
              className="w-full"
              onClick={onRemove}
            >
              Remove
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
