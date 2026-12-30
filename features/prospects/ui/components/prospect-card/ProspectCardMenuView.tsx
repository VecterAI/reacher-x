"use client";
import type * as React from "react";
import { useRef } from "react";
import type {
  ProspectStatus,
  ProspectStatusMenuOption,
} from "@/features/prospects/lib/statusMenuOptions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { Button } from "@/shared/ui/components/Button";
import {
  Archive,
  ArchiveRestore,
  Copy,
  ExternalLink,
  FileOutput,
  Mail,
  MoreHorizontal,
  Share,
  Triangle,
  User,
} from "lucide-react";
import { XChatIcon } from "@/shared/ui/components/icons";
interface ProspectCardMenuViewProps {
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  /** Focus the first enabled item when the menu first opens. */
  focusFirstItem?: boolean;
  platform: "twitter" | "linkedin";
  profileUrl?: string;
  resolvedTwitterUsername?: string;
  status: ProspectStatus;
  statusOptions: ProspectStatusMenuOption[];
  isPreviewMode: boolean;
  isOnboardingPreview: boolean;
  dmEligibility: { enabled: boolean; reasonLabel?: string };
  handleOpenAgentPanel: React.MouseEventHandler;
  handleViewProfile: React.MouseEventHandler;
  handleShareProfile: React.MouseEventHandler;
  /** Leave out where exporting makes no sense, such as previews. */
  handleExport?: React.MouseEventHandler;
  handleStatusChange: (event: React.MouseEvent, status: ProspectStatus) => void;
  handleViewPlatformProfile: React.MouseEventHandler;
  handleCopyProfileLink: React.MouseEventHandler;
  handleOpenDmPanel: React.MouseEventHandler;
  handleArchive: React.MouseEventHandler;
  handleUnarchive: React.MouseEventHandler;
}

/** The menu's trigger, also shown alone until the menu is first opened. */
export function ProspectCardMenuButton(
  props: React.ComponentProps<typeof Button>
) {
  return (
    <Button size="xsIcon" variant="ghost" aria-label="More options" {...props}>
      <MoreHorizontal className="text-muted-foreground size-4" aria-hidden />
    </Button>
  );
}

/** One menu tree for live data and local demonstrations. */
export function ProspectCardMenuView({
  menuOpen,
  setMenuOpen,
  focusFirstItem = false,
  platform,
  profileUrl,
  resolvedTwitterUsername,
  status,
  statusOptions,
  isPreviewMode,
  isOnboardingPreview,
  dmEligibility,
  handleOpenAgentPanel,
  handleViewProfile,
  handleShareProfile,
  handleExport,
  handleStatusChange,
  handleViewPlatformProfile,
  handleCopyProfileLink,
  handleOpenDmPanel,
  handleArchive,
  handleUnarchive,
}: ProspectCardMenuViewProps) {
  // Radix focuses the first item only when its own trigger opens the menu
  // from the keyboard, so do it for a keyboard open that mounted the menu.
  // Focus already inside the menu keeps Radix from moving it to the menu.
  const focusFirstItemRef = useRef(focusFirstItem);
  const focusFirstItemOnMount = (content: HTMLDivElement | null) => {
    if (!content || !focusFirstItemRef.current) return;
    focusFirstItemRef.current = false;
    content
      .querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')
      ?.focus();
  };

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <ProspectCardMenuButton onClick={(e) => e.stopPropagation()} />
      </DropdownMenuTrigger>
      <DropdownMenuContent ref={focusFirstItemOnMount} align="end">
        <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
        <DropdownMenuSeparator />

        {/* Agent */}
        <DropdownMenuItem
          disabled={isPreviewMode || status === "archived"}
          title={
            status === "archived"
              ? "Unarchive this profile to chat with the agent"
              : undefined
          }
          onClick={handleOpenAgentPanel}
        >
          <Triangle className="size-4" aria-hidden />
          Agent
        </DropdownMenuItem>
        <DropdownMenuSeparator />

        {/* View & Share */}
        <DropdownMenuItem onClick={handleViewProfile}>
          <User className="size-4" aria-hidden />
          View profile
        </DropdownMenuItem>
        {!isPreviewMode ? (
          <DropdownMenuItem onClick={handleShareProfile}>
            <Share className="size-4" aria-hidden />
            Share profile
          </DropdownMenuItem>
        ) : null}
        {!isPreviewMode && handleExport ? (
          <DropdownMenuItem onClick={handleExport}>
            <FileOutput className="size-4" aria-hidden />
            Export profile
          </DropdownMenuItem>
        ) : null}

        {!isPreviewMode ? <DropdownMenuSeparator /> : null}

        {/* Status options - exclude current status */}
        {statusOptions
          .filter((opt) => opt.value !== status)
          .map((opt) => (
            <DropdownMenuItem
              key={opt.value}
              disabled={isPreviewMode || status === "archived"}
              title={
                status === "archived" ? "Unarchive to change status" : undefined
              }
              onClick={(e) => handleStatusChange(e, opt.value)}
            >
              {opt.icon}
              {opt.label}
            </DropdownMenuItem>
          ))}

        <DropdownMenuSeparator />

        {/* Platform-specific links */}
        {platform === "twitter" && resolvedTwitterUsername && (
          <DropdownMenuItem onClick={handleViewPlatformProfile}>
            <ExternalLink className="size-4" aria-hidden />
            View X/Twitter profile
          </DropdownMenuItem>
        )}
        {platform === "linkedin" && profileUrl && (
          <DropdownMenuItem onClick={handleViewPlatformProfile}>
            <ExternalLink className="size-4" aria-hidden />
            View LinkedIn profile
          </DropdownMenuItem>
        )}
        {profileUrl && (
          <DropdownMenuItem onClick={handleCopyProfileLink}>
            <Copy className="size-4" aria-hidden />
            Copy profile link
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={isOnboardingPreview || !dmEligibility.enabled}
          onClick={dmEligibility.enabled ? handleOpenDmPanel : undefined}
          title={
            isOnboardingPreview
              ? "DMs are disabled in onboarding preview."
              : !dmEligibility.enabled
                ? dmEligibility.reasonLabel
                : undefined
          }
        >
          {platform === "linkedin" ? (
            <Mail className="size-4" aria-hidden />
          ) : (
            <XChatIcon aria-hidden />
          )}
          {platform === "linkedin" ? "Message on LinkedIn" : "DM on X/Twitter"}
        </DropdownMenuItem>

        {/* Archive / Unarchive */}
        {status !== "archived" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={isPreviewMode} onClick={handleArchive}>
              <Archive className="size-4" aria-hidden />
              Archive
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={isPreviewMode}
              onClick={handleUnarchive}
            >
              <ArchiveRestore className="size-4" aria-hidden />
              Unarchive
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
