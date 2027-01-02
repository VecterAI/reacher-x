"use client";

import Link from "next/link";
import { Switch } from "@/shared/ui/components/Switch";
import { LinkedinIcon, XIcon } from "@/shared/ui/components/icons";
import { cn } from "@/shared/lib/utils";
import type {
  DiscoveryPlatform,
  TargetingPlatformFallbackPolicy,
  WorkspacePlatformScope,
} from "@/convex/lib/targetingSpecCore";

interface DiscoveryPlatformsControlProps {
  platformScope: WorkspacePlatformScope;
  disabled?: boolean;
  showFallbackToggle?: boolean;
  showConnectedAccountsLink?: boolean;
  className?: string;
  onUpdate: (next: {
    platforms: DiscoveryPlatform[];
    fallbackPolicy: TargetingPlatformFallbackPolicy;
  }) => void;
}

function getPlatformName(platform: DiscoveryPlatform): string {
  return platform === "twitter" ? "X/Twitter" : "LinkedIn";
}

export function DiscoveryPlatformsControl({
  platformScope,
  disabled = false,
  showFallbackToggle = true,
  showConnectedAccountsLink = false,
  className,
  onUpdate,
}: DiscoveryPlatformsControlProps) {
  const xEnabled = platformScope.platforms.includes("twitter");
  const linkedinEnabled = platformScope.platforms.includes("linkedin");
  const singlePlatform =
    platformScope.platforms.length === 1 ? platformScope.platforms[0] : null;
  const otherPlatform: DiscoveryPlatform | null =
    singlePlatform === "twitter"
      ? "linkedin"
      : singlePlatform === "linkedin"
        ? "twitter"
        : null;

  const handleTogglePlatform = (
    platform: DiscoveryPlatform,
    checked: boolean
  ) => {
    const nextSet = new Set<DiscoveryPlatform>(platformScope.platforms);
    if (checked) {
      nextSet.add(platform);
    } else {
      nextSet.delete(platform);
    }
    const ordered: DiscoveryPlatform[] = (
      ["twitter", "linkedin"] as const
    ).filter((item) => nextSet.has(item));
    if (ordered.length === 0) {
      return;
    }
    onUpdate({
      platforms: ordered,
      fallbackPolicy:
        ordered.length === 2 ? "allow_fallback" : platformScope.fallbackPolicy,
    });
  };

  const handleToggleFallback = (allowFallback: boolean) => {
    onUpdate({
      platforms: platformScope.platforms,
      fallbackPolicy: allowFallback ? "allow_fallback" : "strict",
    });
  };

  return (
    <section
      aria-label="Where we search"
      className={cn("min-w-0 space-y-3", className)}
    >
      <div className="min-w-0 space-y-1">
        <h3 className="text-sm font-medium">Where we search</h3>
        <p className="text-muted-foreground text-xs leading-5">
          Choose which platforms Agent searches for new people. Connected
          accounts are only used to send DMs, replies, and comments.
          {showConnectedAccountsLink ? (
            <>
              {" "}
              <Link
                href="/settings/connected-accounts"
                className="text-foreground underline underline-offset-2"
              >
                Manage connected accounts
              </Link>
              .
            </>
          ) : null}
        </p>
      </div>

      <div className="divide-border border-border divide-y border-y">
        <div className="flex items-start justify-between gap-3 py-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
              <XIcon className="size-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium">X/Twitter</p>
              <p className="text-muted-foreground text-xs">
                Search public posts and profiles on X.
              </p>
            </div>
          </div>
          <Switch
            checked={xEnabled}
            disabled={disabled || (xEnabled && !linkedinEnabled)}
            aria-label="Search X/Twitter"
            onCheckedChange={(checked) =>
              handleTogglePlatform("twitter", checked)
            }
          />
        </div>

        <div className="flex items-start justify-between gap-3 py-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="bg-muted text-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
              <LinkedinIcon className="size-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium">LinkedIn</p>
              <p className="text-muted-foreground text-xs">
                Search public posts and people on LinkedIn.
              </p>
            </div>
          </div>
          <Switch
            checked={linkedinEnabled}
            disabled={disabled || (linkedinEnabled && !xEnabled)}
            aria-label="Search LinkedIn"
            onCheckedChange={(checked) =>
              handleTogglePlatform("linkedin", checked)
            }
          />
        </div>

        {showFallbackToggle && singlePlatform && otherPlatform ? (
          <div className="flex items-start justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                Suggest {getPlatformName(otherPlatform)} if matches are low
              </p>
              <p className="text-muted-foreground text-xs">
                Agent asks before searching {getPlatformName(otherPlatform)}.
                Turn off to keep discovery strictly on{" "}
                {getPlatformName(singlePlatform)}.
              </p>
            </div>
            <Switch
              checked={platformScope.fallbackPolicy === "allow_fallback"}
              disabled={disabled}
              aria-label={`Suggest ${getPlatformName(otherPlatform)} if matches are low`}
              onCheckedChange={handleToggleFallback}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
