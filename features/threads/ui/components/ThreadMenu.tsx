// features/landing/ui/components/ThreadMenu.tsx
"use client";

import * as React from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { Button } from "@/shared/ui/components/Button";
import { CircleUserRound, Link2, LogOut, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";

export function ThreadMenu({
  tweetUrl,
  profileUrl,
  className,
}: {
  tweetUrl?: string;
  profileUrl?: string;
  className?: string;
}) {
  const handleCopyLink = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!tweetUrl) return;
    navigator.clipboard.writeText(tweetUrl).then(
      () =>
        toast.success("Copied!", {
          description: "Link copied to clipboard.",
        }),
      () =>
        toast.error("Error!", {
          description: "Unable to copy link.",
        })
    );
  };

  const handleViewTweet = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!tweetUrl) return;
    window.open(tweetUrl, "_blank");
  };

  const handleViewProfile = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!profileUrl) return;
    window.open(profileUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="xsIcon"
          variant="ghost"
          onClick={(e) => e.stopPropagation()}
          aria-label="More options"
          className={className}
        >
          <MoreHorizontal
            className="text-muted-foreground size-4"
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {tweetUrl && (
          <>
            <DropdownMenuItem onClick={handleViewTweet}>
              <LogOut className="size-4" aria-hidden="true" />
              Open on X/Twitter
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleCopyLink}>
              <Link2 className="size-4" aria-hidden="true" />
              Copy link
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {profileUrl && (
          <DropdownMenuItem onClick={handleViewProfile}>
            <CircleUserRound className="size-4" aria-hidden="true" />
            View profile
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
