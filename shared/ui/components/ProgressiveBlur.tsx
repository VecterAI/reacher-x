import * as React from "react";
import { cn } from "@/shared/lib/utils";

export type ProgressiveBlurProps = React.ComponentPropsWithoutRef<"div"> & {
  side: "bottom" | "left" | "right";
};

/**
 * Four-layer optical progressive blur scrim that avoids single-layer mask
 * halos and banding across light and dark themes.
 */
export function ProgressiveBlur({
  side,
  className,
  ...props
}: ProgressiveBlurProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "progressive-blur",
        side === "bottom"
          ? "progressive-blur-bottom"
          : side === "left"
            ? "progressive-blur-left"
            : "progressive-blur-right",
        className
      )}
      {...props}
    >
      <div className="progressive-blur-layer progressive-blur-layer-1" />
      <div className="progressive-blur-layer progressive-blur-layer-2" />
      <div className="progressive-blur-layer progressive-blur-layer-3" />
      <div className="progressive-blur-layer progressive-blur-layer-4" />
    </div>
  );
}
