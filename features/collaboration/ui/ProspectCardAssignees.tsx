"use client";

import * as React from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/shared/ui/components/Avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/components/Popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/components/Tooltip";
import { CheckIcon } from "@/shared/ui/components/icons";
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

export interface ResolvedProspectAssignee {
  member: WorkspaceMember;
  entry: ProspectAssigneeEntry;
}

export interface ProspectCardAssigneesProps {
  assignees: ResolvedProspectAssignee[];
  members: WorkspaceMember[];
  readOnly?: boolean;
  onToggleMember: (memberId: string) => void;
}

/**
 * Compact avatar stack rendered in ProspectCardHeader right before the `...`
 * menu. Shows at a glance who (1 or many teammates) is working on a prospect,
 * with a clean tooltip explaining each teammate's activity and a 1-click
 * popover for Owners/Editors to add or remove teammates.
 */
export function ProspectCardAssignees({
  assignees,
  members,
  readOnly = false,
  onToggleMember,
}: ProspectCardAssigneesProps) {
  const [open, setOpen] = React.useState(false);

  if (assignees.length === 0) {
    return null;
  }

  const visible = assignees.slice(0, 3);
  const overflowCount = assignees.length - visible.length;
  const assignedIds = new Set(assignees.map((item) => item.member.id));

  const stackVisual = (
    <span
      className="flex items-center -space-x-1.5"
      aria-label={`Working on this: ${assignees.map((item) => item.member.name).join(", ")}`}
    >
      {visible.map(({ member }, index) => (
        <Avatar
          key={member.id}
          className="ring-background size-5 shrink-0 ring-2"
          style={{ zIndex: visible.length - index }}
        >
          {member.avatarUrl ? (
            <AvatarImage src={member.avatarUrl} alt={member.name} />
          ) : null}
          <AvatarFallback className="text-[9px]">
            {getInitials(member.name)}
          </AvatarFallback>
        </Avatar>
      ))}
      {overflowCount > 0 ? (
        <span
          className="bg-muted text-muted-foreground ring-background flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-medium ring-2"
          style={{ zIndex: 0 }}
        >
          +{overflowCount}
        </span>
      ) : null}
    </span>
  );

  const tooltipBody = (
    <div className="space-y-1.5 py-0.5">
      {assignees.map(({ member, entry }) => (
        <div key={member.id} className="flex items-center gap-2 text-xs">
          <Avatar className="size-4 shrink-0">
            {member.avatarUrl ? (
              <AvatarImage src={member.avatarUrl} alt={member.name} />
            ) : null}
            <AvatarFallback className="text-[8px]">
              {getInitials(member.name)}
            </AvatarFallback>
          </Avatar>
          <span className="font-medium">{member.name}</span>
          <span className="text-muted-foreground">
            · {formatProspectEngagementReason(entry.reason)}
          </span>
        </div>
      ))}
    </div>
  );

  if (readOnly) {
    return (
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className="inline-flex shrink-0 items-center"
              onClick={(event) => event.stopPropagation()}
            >
              {stackVisual}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" align="end">
            {tooltipBody}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={250}>
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip open={open ? false : undefined}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                onClick={(event) => event.stopPropagation()}
                className="focus-visible:ring-ring inline-flex shrink-0 cursor-pointer items-center rounded-full focus-visible:ring-2 focus-visible:outline-hidden"
                aria-label="Manage assigned teammates"
              >
                {stackVisual}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" align="end">
            {tooltipBody}
          </TooltipContent>
        </Tooltip>

        <PopoverContent
          align="end"
          className="w-60 p-2"
          onClick={(event) => event.stopPropagation()}
        >
          <p className="text-muted-foreground px-2 pt-0.5 pb-1.5 text-xs">
            People going after this lead
          </p>
          <div className="space-y-0.5">
            {members.map((member) => {
              const isAssigned = assignedIds.has(member.id);
              const existingEntry = assignees.find(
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
                  className={cn(
                    "hover:bg-accent hover:text-accent-foreground flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left transition-colors"
                  )}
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
    </TooltipProvider>
  );
}
