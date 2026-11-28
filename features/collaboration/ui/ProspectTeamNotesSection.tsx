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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/components/Popover";
import { AddIcon, CheckIcon } from "@/shared/ui/components/icons";
import {
  formatProspectEngagementReason,
  formatRoleLabel,
  type ProspectAssigneeEntry,
  type WorkspaceMember,
} from "../lib/types";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]?.charAt(0).toUpperCase() || "?";
  return (
    (parts[0]?.charAt(0) || "") + (parts[parts.length - 1]?.charAt(0) || "")
  ).toUpperCase();
}

export interface ProspectAssigneeFieldProps {
  members: WorkspaceMember[];
  assignees: ProspectAssigneeEntry[];
  readOnly?: boolean;
  onToggleMember: (memberId: string) => void;
}

/**
 * Multi-assignee control for ProspectDetailsCard in shared workspaces.
 * Supports 0, 1, or many teammates working on the same person, showing
 * photo avatars and each teammate's activity reason.
 */
export function ProspectAssigneeField({
  members,
  assignees,
  readOnly = false,
  onToggleMember,
}: ProspectAssigneeFieldProps) {
  const [open, setOpen] = React.useState(false);

  const resolved = assignees
    .map((entry) => {
      const member = members.find((item) => item.id === entry.memberId);
      return member ? { member, entry } : null;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const assignedIds = new Set(resolved.map((item) => item.member.id));

  if (readOnly) {
    if (resolved.length === 0) {
      return <span className="text-muted-foreground text-sm">Unassigned</span>;
    }
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {resolved.map(({ member, entry }) => (
          <span
            key={member.id}
            className="text-foreground inline-flex items-center gap-1.5 text-sm"
            title={`${member.name} · ${formatProspectEngagementReason(entry.reason)}`}
          >
            <Avatar className="size-5 shrink-0">
              {member.avatarUrl ? (
                <AvatarImage src={member.avatarUrl} alt={member.name} />
              ) : null}
              <AvatarFallback className="text-[10px]">
                {getInitials(member.name)}
              </AvatarFallback>
            </Avatar>
            <span className="truncate">{member.name}</span>
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {resolved.map(({ member, entry }) => (
        <span
          key={member.id}
          className="text-foreground inline-flex items-center gap-1.5 text-sm"
          title={`${member.name} · ${formatProspectEngagementReason(entry.reason)}`}
        >
          <Avatar className="size-5 shrink-0">
            {member.avatarUrl ? (
              <AvatarImage src={member.avatarUrl} alt={member.name} />
            ) : null}
            <AvatarFallback className="text-[10px]">
              {getInitials(member.name)}
            </AvatarFallback>
          </Avatar>
          <span className="truncate">{member.name.split(" ")[0]}</span>
        </span>
      ))}

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {resolved.length === 0 ? (
            <Button type="button" variant="outline" size="xs">
              <AddIcon className="fill-current" />
              Assign
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xsIcon"
              aria-label="Edit assigned teammates"
              title="Add or remove teammates"
            >
              <AddIcon className="fill-current" />
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 p-2">
          <p className="text-muted-foreground px-2 pt-0.5 pb-1.5 text-xs">
            Assign one or more teammates
          </p>
          <div className="space-y-0.5">
            {members.map((member) => {
              const isAssigned = assignedIds.has(member.id);
              const existingEntry = resolved.find(
                (item) => item.member.id === member.id
              )?.entry;

              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => {
                    onToggleMember(member.id);
                    toast.success(
                      isAssigned
                        ? `Removed ${member.name}`
                        : `Assigned ${member.name}`
                    );
                  }}
                  className="hover:bg-accent hover:text-accent-foreground flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left transition-colors"
                >
                  <Avatar className="mt-0.5 size-5 shrink-0">
                    {member.avatarUrl ? (
                      <AvatarImage src={member.avatarUrl} alt={member.name} />
                    ) : null}
                    <AvatarFallback className="text-[9px]">
                      {getInitials(member.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">
                      {member.name}
                    </p>
                    <p className="text-muted-foreground truncate text-[11px]">
                      {existingEntry
                        ? formatProspectEngagementReason(existingEntry.reason)
                        : formatRoleLabel(member.role)}
                    </p>
                  </div>
                  {isAssigned ? (
                    <CheckIcon className="text-foreground mt-0.5 size-3.5 shrink-0 fill-current" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
