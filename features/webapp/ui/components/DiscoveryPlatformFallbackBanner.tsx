"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PlatformFallbackOffer } from "@/convex/lib/targetingSpecCore";
import { captureClientErrorMessage } from "@/shared/lib/errors";
import { Button } from "@/shared/ui/components/Button";
import { cn } from "@/shared/lib/utils";

function formatPlatformLabel(platform: "twitter" | "linkedin"): string {
  return platform === "twitter" ? "X" : "LinkedIn";
}

interface DiscoveryPlatformFallbackBannerProps {
  workspaceId: Id<"workspaces">;
  offer: PlatformFallbackOffer;
  className?: string;
}

export function DiscoveryPlatformFallbackBanner({
  workspaceId,
  offer,
  className,
}: DiscoveryPlatformFallbackBannerProps) {
  const updateDiscoveryPlatforms = useMutation(
    api.workspaces.updateWorkspaceDiscoveryPlatforms
  );
  const dismissOffer = useMutation(api.workspaces.dismissPlatformFallbackOffer);
  const [pendingAction, setPendingAction] = useState<
    "expand" | "dismiss" | null
  >(null);

  const primaryLabel = formatPlatformLabel(offer.primaryPlatform);
  const suggestedLabel = formatPlatformLabel(offer.suggestedPlatform);
  const title =
    offer.reason === "provider_unavailable"
      ? `${primaryLabel} search is temporarily unavailable.`
      : `Low matches on ${primaryLabel} so far.`;
  const description =
    offer.reason === "provider_unavailable"
      ? `Want to also search ${suggestedLabel} while ${primaryLabel} recovers?`
      : `You asked to search ${primaryLabel} first. Want to also search ${suggestedLabel}?`;

  const handleExpand = async () => {
    setPendingAction("expand");
    try {
      await updateDiscoveryPlatforms({
        workspaceId,
        platforms: ["twitter", "linkedin"],
        fallbackPolicy: "allow_fallback",
      });
      toast.success(`Now searching ${primaryLabel} and ${suggestedLabel}.`);
    } catch (error) {
      toast.error("Could not update discovery platforms", {
        description: captureClientErrorMessage(
          error,
          "Please try again.",
          "DiscoveryPlatformFallbackBanner"
        ),
      });
    } finally {
      setPendingAction(null);
    }
  };

  const handleDismiss = async () => {
    setPendingAction("dismiss");
    try {
      await dismissOffer({ workspaceId });
    } catch (error) {
      toast.error("Could not dismiss suggestion", {
        description: captureClientErrorMessage(
          error,
          "Please try again.",
          "DiscoveryPlatformFallbackBanner"
        ),
      });
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <div
      role="status"
      className={cn(
        "border-border bg-background flex w-full min-w-0 flex-col gap-3 rounded-[12px] border p-3 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="min-w-0">
        <p className="text-foreground text-sm font-medium">{title}</p>
        <p className="text-muted-foreground mt-0.5 text-xs leading-5">
          {description}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="xs"
          disabled={pendingAction !== null}
          onClick={() => void handleExpand()}
        >
          {pendingAction === "expand"
            ? "Updating..."
            : `Also search ${suggestedLabel}`}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={pendingAction !== null}
          onClick={() => void handleDismiss()}
        >
          Keep {primaryLabel} only
        </Button>
      </div>
    </div>
  );
}
