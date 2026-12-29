"use client";

import { ArrowUpDown, Download, Filter } from "lucide-react";

import { SearchInput } from "@/features/search/ui/components/SearchInput";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/components/Button";
import { IconButtonWithIndicator } from "@/shared/ui/components/IconButtonWithIndicator";

export interface ProspectStatusListToolbarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  filterActiveCount: number;
  sortActive: boolean;
  onOpenFilters: () => void;
  onOpenSort: () => void;
  /** Leave out where exporting makes no sense, such as previews. */
  onOpenExport?: () => void;
}

/** Search, filter, sort and export for lists of 1 stage (archives, success). */
export function ProspectStatusListToolbar({
  searchQuery,
  onSearchChange,
  searchPlaceholder,
  filterActiveCount,
  sortActive,
  onOpenFilters,
  onOpenSort,
  onOpenExport,
}: ProspectStatusListToolbarProps) {
  const searchInput = (
    <SearchInput
      defaultValue={searchQuery}
      onQueryChange={onSearchChange}
      placeholder={searchPlaceholder}
      showExactMatch={false}
    />
  );

  return (
    <div className="mb-0 px-4 pt-4">
      <div className="md:hidden">{searchInput}</div>
      <div className="hidden items-center justify-between gap-3 md:flex">
        <div className="w-72 lg:w-80">{searchInput}</div>
        <div className="flex items-center gap-2">
          <IconButtonWithIndicator
            aria-label="Open filters"
            showIndicator={filterActiveCount > 0}
            onClick={onOpenFilters}
            type="button"
            className="h-9 w-9"
          >
            <Filter className="size-4" />
          </IconButtonWithIndicator>
          <IconButtonWithIndicator
            aria-label="Open sort"
            showIndicator={sortActive}
            onClick={onOpenSort}
            type="button"
            className="h-9 w-9"
          >
            <ArrowUpDown className="h-4 w-4" />
          </IconButtonWithIndicator>
          {onOpenExport ? (
            <Button size="sm" type="button" onClick={onOpenExport}>
              <Download />
              Export
            </Button>
          ) : null}
        </div>
      </div>
      <div
        className={cn(
          "mt-3 grid gap-2 md:hidden",
          onOpenExport ? "grid-cols-3" : "grid-cols-2"
        )}
      >
        <IconButtonWithIndicator
          aria-label="Open filters"
          showIndicator={filterActiveCount > 0}
          onClick={onOpenFilters}
          type="button"
          size="xs"
          className="w-full justify-center gap-1.5"
        >
          <Filter className="size-4" />
          <span>Filter</span>
        </IconButtonWithIndicator>
        <IconButtonWithIndicator
          aria-label="Open sort"
          showIndicator={sortActive}
          onClick={onOpenSort}
          type="button"
          size="xs"
          className="w-full justify-center gap-1.5"
        >
          <ArrowUpDown className="h-4 w-4" />
          <span>Sort</span>
        </IconButtonWithIndicator>
        {onOpenExport ? (
          <Button size="xs" type="button" onClick={onOpenExport}>
            <Download />
            Export
          </Button>
        ) : null}
      </div>
    </div>
  );
}
