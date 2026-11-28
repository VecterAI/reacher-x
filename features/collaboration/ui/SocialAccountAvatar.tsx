"use client";

import * as React from "react";
import { cn } from "@/shared/lib/utils";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/shared/ui/components/Avatar";
import { ProspectPlatformAvatar } from "@/shared/ui/components/ProspectPlatformAvatar";
import type { ConnectedAccount } from "../lib/types";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]?.charAt(0).toUpperCase() || "?";
  return (
    (parts[0]?.charAt(0) || "") + (parts[parts.length - 1]?.charAt(0) || "")
  ).toUpperCase();
}

export interface SocialAccountAvatarProps {
  account: Pick<
    ConnectedAccount,
    "displayName" | "avatarUrl" | "accountType" | "platform"
  >;
  /** `xs` = 20px inline trigger; `sm` = 32px menu rows; `md` = 36px settings rows. */
  size?: "xs" | "sm" | "md";
  /**
   * Show the corner X/LinkedIn badge. Turn off inside single-platform DM or
   * plan composers where the platform is already fixed so compact avatars never
   * clip against tight controls.
   */
  showPlatformBadge?: boolean;
  className?: string;
}

/**
 * Reuses ReacherX's ProspectPlatformAvatar pattern (profile photo + platform
 * badge; circle for people, rounded-md for organizations) so social accounts
 * are instantly scannable instead of looking like identical platform tiles.
 */
export function SocialAccountAvatar({
  account,
  size = "sm",
  showPlatformBadge = true,
  className,
}: SocialAccountAvatarProps) {
  const isOrg = account.accountType === "organization";
  const shapeClass = isOrg
    ? size === "xs"
      ? "rounded-sm"
      : "rounded-md"
    : "rounded-full";
  const avatarSizeClass =
    size === "xs" ? "size-5" : size === "md" ? "size-9" : "size-8";
  const fallbackTextClass =
    size === "xs" ? "text-[9px]" : size === "md" ? "text-xs" : "text-xs";

  const avatar = (
    <Avatar
      className={cn(
        "ring-border shrink-0 ring-1",
        avatarSizeClass,
        shapeClass,
        !showPlatformBadge && className
      )}
    >
      {account.avatarUrl ? (
        <AvatarImage
          src={account.avatarUrl}
          alt={account.displayName}
          className={shapeClass}
        />
      ) : null}
      <AvatarFallback
        className={cn("font-medium", fallbackTextClass, shapeClass)}
      >
        {getInitials(account.displayName)}
      </AvatarFallback>
    </Avatar>
  );

  if (!showPlatformBadge) {
    return avatar;
  }

  const socialPlatform =
    account.platform === "linkedin" ? "linkedin" : "twitter";

  return (
    <ProspectPlatformAvatar
      platform={socialPlatform}
      badgeSize={size === "md" ? "md" : "sm"}
      className={className}
    >
      {avatar}
    </ProspectPlatformAvatar>
  );
}
