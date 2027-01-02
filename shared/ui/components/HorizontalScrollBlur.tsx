"use client";

import * as React from "react";
import { cn } from "@/shared/lib/utils";
import { ProgressiveBlur } from "@/shared/ui/components/ProgressiveBlur";

export type HorizontalScrollBlurProps =
  React.ComponentPropsWithoutRef<"div"> & {
    wrapperClassName?: string;
  };

/**
 * Horizontal scroll strip with theme-adaptive edge blurs shown only on sides
 * that actually overflow. Updates data attributes directly on scroll/resize to
 * avoid React re-renders and continuous rAF polling.
 */
export const HorizontalScrollBlur = React.forwardRef<
  HTMLDivElement,
  HorizontalScrollBlurProps
>(({ className, wrapperClassName, children, ...props }, ref) => {
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  const setScrollNode = React.useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  React.useEffect(() => {
    const node = scrollRef.current;
    const wrapper = wrapperRef.current;
    if (!node || !wrapper) return;

    const updateEdges = () => {
      const canScrollLeft = node.scrollLeft > 1;
      const canScrollRight =
        node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      wrapper.dataset.scrollBlurLeft = canScrollLeft ? "true" : "false";
      wrapper.dataset.scrollBlurRight = canScrollRight ? "true" : "false";
    };

    updateEdges();
    node.addEventListener("scroll", updateEdges, { passive: true });

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateEdges);
      observer.observe(node);
      if (node.firstElementChild) {
        observer.observe(node.firstElementChild);
      }
    }

    return () => {
      node.removeEventListener("scroll", updateEdges);
      observer?.disconnect();
    };
  }, []);

  return (
    <div
      ref={wrapperRef}
      data-slot="horizontal-scroll-blur"
      data-scroll-blur-left="false"
      data-scroll-blur-right="false"
      className={cn("relative min-w-0", wrapperClassName)}
    >
      <div
        ref={setScrollNode}
        className={cn(
          "min-w-0 [scrollbar-width:none] overflow-x-auto [overflow-y:clip] [&::-webkit-scrollbar]:hidden",
          className
        )}
        {...props}
      >
        {children}
      </div>
      <ProgressiveBlur
        side="left"
        className="scroll-edge-blur-left absolute inset-y-0 left-0 z-10 w-9"
      />
      <ProgressiveBlur
        side="right"
        className="scroll-edge-blur-right absolute inset-y-0 right-0 z-10 w-9"
      />
    </div>
  );
});

HorizontalScrollBlur.displayName = "HorizontalScrollBlur";
