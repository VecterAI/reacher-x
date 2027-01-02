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
import { getGridColumnCount } from "@/features/prospects/lib/prospectGridColumns";
import { useScrollAreaViewportRef } from "@/shared/ui/components/ScrollArea";
import {
  SafeViewTransition,
  startLayoutTransition,
} from "@/shared/ui/components/SafeViewTransition";
import { useIsMobile } from "@/shared/ui/hooks/useMobile";

const MIN_CARD_WIDTH_REM = 20;
const GAP_PX = 12;
const ESTIMATED_ROW_HEIGHT_PX = 160;
const OVERSCAN_ROWS = 2;
const RESIZE_SETTLE_MS = 120;

// Visible rows depend only on the viewport's height, so skip width-only
// resizes; otherwise the sidebar animation re-renders every frame.
const observeViewportHeight: typeof observeElementRect = (instance, onRect) => {
  let height = -1;
  return observeElementRect(instance, (rect) => {
    if (rect.height === height) return;
    height = rect.height;
    onRect(rect);
  });
};

type VirtualProspectGridProps<T> = {
  items: readonly T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  "aria-busy"?: boolean;
};

type GridCellProps<T> = { item: T; renderItem: (item: T) => ReactNode };

function GridCell<T>({ item, renderItem }: GridCellProps<T>) {
  return renderItem(item);
}

// The grid re-renders on scroll and measure; cards only when their props change.
const MemoGridCell = memo(GridCell) as typeof GridCell;

/** Card grid that mounts only the rows near the ScrollArea viewport. */
export function VirtualProspectGrid<T>({
  items,
  getKey,
  renderItem,
  "aria-busy": ariaBusy,
}: VirtualProspectGridProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const viewportRef = useScrollAreaViewportRef();
  const isMobile = useIsMobile();
  // Only the column count and offset are state, so resizing triggers a
  // ViewTransition reflow only when a column threshold is crossed.
  const [fitColumns, setFitColumns] = useState(1);
  const [scrollMargin, setScrollMargin] = useState(0);
  const columnsRef = useRef(1);
  const hasMeasuredWidthRef = useRef(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = viewportRef?.current;
    if (!list || !viewport) return;
    const remPx =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const getScrollMargin = () =>
      Math.round(
        list.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop
      );
    const getColumns = (width: number) =>
      getGridColumnCount(width, MIN_CARD_WIDTH_REM * remPx, GAP_PX);

    const initialWidth = list.clientWidth;
    if (initialWidth > 0) {
      const initialCols = getColumns(initialWidth);
      hasMeasuredWidthRef.current = true;
      columnsRef.current = initialCols;
      setFitColumns(initialCols);
      setScrollMargin(getScrollMargin());
    }

    let marginTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = entry.contentRect.width;
      if (nextWidth <= 0) return;
      const nextCols = getColumns(nextWidth);
      const nextMargin = getScrollMargin();

      if (!hasMeasuredWidthRef.current) {
        hasMeasuredWidthRef.current = true;
        columnsRef.current = nextCols;
        setFitColumns(nextCols);
        setScrollMargin(nextMargin);
        return;
      }

      if (nextCols !== columnsRef.current) {
        clearTimeout(marginTimer);
        columnsRef.current = nextCols;
        startLayoutTransition("grid-reflow", () => {
          setFitColumns(nextCols);
          setScrollMargin(nextMargin);
        });
        return;
      }

      // Same column count: debounce only scrollMargin to avoid per-frame renders.
      clearTimeout(marginTimer);
      marginTimer = setTimeout(() => {
        setScrollMargin(getScrollMargin());
      }, RESIZE_SETTLE_MS);
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
      clearTimeout(marginTimer);
    };
  }, [viewportRef]);

  // auto-fit collapses empty tracks, so a short list stretches to fill the row.
  const columns = isMobile
    ? 1
    : Math.max(1, Math.min(fitColumns, items.length));

  // Rows are keyed by their first card, so a card keeps a single measuring
  // registration as it moves between rows (a column change, items added or
  // removed above it). Keyed by index, a card moving to another row could be
  // unobserved when a different card took over its old row.
  const getRowKey = useCallback(
    (index: number) => getKey(items[index * columns]),
    [columns, getKey, items]
  );

  const virtualizer = useVirtualizer({
    count: Math.ceil(items.length / columns),
    getItemKey: getRowKey,
    getScrollElement: () => viewportRef?.current ?? null,
    estimateSize: () => ESTIMATED_ROW_HEIGHT_PX,
    overscan: OVERSCAN_ROWS,
    scrollMargin,
    gap: GAP_PX,
    observeElementRect: observeViewportHeight,
  });

  // A column change regroups rows: drop cached heights and, for a resize of the
  // same list, keep the first visible card in view as browser scroll anchoring
  // did for the CSS grid.
  const anchorRef = useRef({ columns, count: items.length, item: 0 });
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (anchor.columns !== columns) {
      virtualizer.measure();
      if (anchor.count === items.length && anchor.item > 0) {
        virtualizer.scrollToIndex(Math.floor(anchor.item / columns), {
          align: "start",
        });
      }
    }
    anchorRef.current = {
      columns,
      count: items.length,
      item: (virtualizer.range?.startIndex ?? 0) * columns,
    };
  });

  // One grid of visible cards keyed by item, so a column change reflows them
  // instead of remounting; padding stands in for the rows that aren't mounted.
  const rows = virtualizer.getVirtualItems();
  const paddingTop = rows.length ? rows[0].start - scrollMargin : 0;
  const paddingBottom = rows.length
    ? virtualizer.getTotalSize() - (rows[rows.length - 1].end - scrollMargin)
    : 0;

  return (
    <div
      ref={listRef}
      role="list"
      aria-busy={ariaBusy}
      className="grid min-w-0 gap-3"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        paddingTop,
        paddingBottom,
      }}
    >
      {rows.flatMap((row) => {
        const first = row.index * columns;
        return items.slice(first, first + columns).map((item, offset) => (
          <SafeViewTransition
            key={getKey(item)}
            default="none"
            update={{ "grid-reflow": "prospect-card-reflow", default: "none" }}
            enter={{ "grid-reflow": "prospect-card-enter", default: "none" }}
            exit={{ "grid-reflow": "prospect-card-exit", default: "none" }}
          >
            <div
              // The first card of a row measures it; cards stretch to row height,
              // so every card carries its row index in case it stays observed.
              ref={offset === 0 ? virtualizer.measureElement : undefined}
              data-index={row.index}
              role="listitem"
              aria-setsize={items.length}
              aria-posinset={first + offset + 1}
              className="min-w-0"
            >
              <MemoGridCell item={item} renderItem={renderItem} />
            </div>
          </SafeViewTransition>
        ));
      })}
    </div>
  );
}
