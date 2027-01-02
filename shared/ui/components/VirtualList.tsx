"use client";

import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useScrollAreaViewportRef } from "@/shared/ui/components/ScrollArea";
import { cn } from "@/shared/lib/utils";

const DEFAULT_ESTIMATED_ITEM_HEIGHT_PX = 120;
const DEFAULT_OVERSCAN = 4;
const RESIZE_SETTLE_MS = 120;

// Visible rows depend only on the viewport's height, so skip width-only
// resizes (such as sidebar slide animations).
const observeViewportHeight: typeof observeElementRect = (instance, onRect) => {
  let height = -1;
  return observeElementRect(instance, (rect) => {
    if (rect.height === height) return;
    height = rect.height;
    onRect(rect);
  });
};

function findScrollableAncestor(
  element: HTMLElement | null
): HTMLElement | null {
  const knownViewport = element?.closest<HTMLElement>(
    '[data-slot="scroll-area-viewport"], [data-slot="page-scroll-area"]'
  );
  if (knownViewport) {
    return knownViewport;
  }

  let current = element?.parentElement ?? null;
  while (current) {
    const { overflowY } = getComputedStyle(current);
    if (overflowY === "auto" || overflowY === "scroll") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

type VirtualListRowProps<T> = {
  item: T;
  index: number;
  renderItem: (item: T, index: number) => ReactNode;
};

function VirtualListRow<T>({
  item,
  index,
  renderItem,
}: VirtualListRowProps<T>) {
  return renderItem(item, index);
}

const MemoVirtualListRow = memo(VirtualListRow) as typeof VirtualListRow;

export interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  estimateSize?: number;
  overscan?: number;
  gap?: number;
  className?: string;
  itemClassName?: string;
  role?: string;
  "aria-busy"?: boolean;
}

/**
 * Virtualized vertical list that mounts only items near the active ScrollArea
 * or PageScrollArea viewport.
 */
export function VirtualList<T>({
  items,
  getKey,
  renderItem,
  estimateSize = DEFAULT_ESTIMATED_ITEM_HEIGHT_PX,
  overscan = DEFAULT_OVERSCAN,
  gap = 0,
  className,
  itemClassName,
  role = "list",
  "aria-busy": ariaBusy,
}: VirtualListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const scrollAreaViewportRef = useScrollAreaViewportRef();
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const resolvedScrollElement =
      scrollAreaViewportRef?.current ?? findScrollableAncestor(list);
    setScrollElement(resolvedScrollElement);
    if (!resolvedScrollElement) return;

    const updateMargin = () => {
      setScrollMargin(
        Math.round(
          list.getBoundingClientRect().top -
            resolvedScrollElement.getBoundingClientRect().top +
            resolvedScrollElement.scrollTop
        )
      );
    };
    updateMargin();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(updateMargin, RESIZE_SETTLE_MS);
    });
    observer.observe(list);
    // Also observe the scroll container's content wrapper so sections above the
    // list (e.g. an expandable outreach plan or refreshed profile summary)
    // refresh scrollMargin when resized.
    const scrollContent = resolvedScrollElement.firstElementChild;
    if (scrollContent && scrollContent !== list) {
      observer.observe(scrollContent);
    }
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [scrollAreaViewportRef]);

  const getItemKey = useCallback(
    (index: number) => getKey(items[index], index),
    [getKey, items]
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getItemKey,
    getScrollElement: () => scrollAreaViewportRef?.current ?? scrollElement,
    estimateSize: () => estimateSize,
    overscan,
    scrollMargin,
    gap,
    observeElementRect: observeViewportHeight,
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={listRef}
      role={role}
      aria-busy={ariaBusy}
      className={cn("relative w-full", className)}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualItems.map((virtualRow) => {
        const item = items[virtualRow.index];
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            role={role === "list" ? "listitem" : undefined}
            aria-setsize={role === "list" ? items.length : undefined}
            aria-posinset={role === "list" ? virtualRow.index + 1 : undefined}
            className={itemClassName}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
            }}
          >
            <MemoVirtualListRow
              item={item}
              index={virtualRow.index}
              renderItem={renderItem}
            />
          </div>
        );
      })}
    </div>
  );
}
