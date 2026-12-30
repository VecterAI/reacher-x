"use client";

import { ArrowUpDown, FileOutput, Filter, MoreHorizontal } from "lucide-react";

import { SearchInput } from "@/features/search/ui/components/SearchInput";
import { Button } from "@/shared/ui/components/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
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
  /** Disable exporting when there are no matching people or data is loading. */
  exportDisabled?: boolean;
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
  exportDisabled = false,
}: ProspectStatusListToolbarProps) {
  const hasActiveListControls = filterActiveCount > 0 || sortActive;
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
      <div className="flex items-center gap-2 md:hidden">
        <div className="min-w-0 flex-1">{searchInput}</div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButtonWithIndicator
              aria-label="List options"
              showIndicator={hasActiveListControls}
              type="button"
              size="smIcon"
              className="shrink-0"
            >
              <MoreHorizontal className="size-4" />
            </IconButtonWithIndicator>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onOpenFilters}>
              <Filter className="size-4" />
              <span className="flex-1">Filter</span>
              {filterActiveCount > 0 ? (
                <span className="text-muted-foreground text-xs tabular-nums">
                  {filterActiveCount}
                </span>
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenSort}>
              <ArrowUpDown className="size-4" />
              <span className="flex-1">Sort</span>
              {sortActive ? (
                <span
                  aria-hidden="true"
                  className="bg-foreground size-1.5 rounded-full"
                />
              ) : null}
            </DropdownMenuItem>
            {onOpenExport ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={onOpenExport}
                  disabled={exportDisabled}
                >
                  <FileOutput className="size-4" />
                  Export
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="hidden items-center justify-between gap-3 md:flex">
        <div className="w-72 lg:w-80">{searchInput}</div>
        <div className="flex items-center gap-2">
          <IconButtonWithIndicator
            aria-label="Open filters"
            showIndicator={filterActiveCount > 0}
            onClick={onOpenFilters}
            type="button"
            size="smIcon"
          >
            <Filter className="size-4" />
          </IconButtonWithIndicator>
          <IconButtonWithIndicator
            aria-label="Open sort"
            showIndicator={sortActive}
            onClick={onOpenSort}
            type="button"
            size="smIcon"
          >
            <ArrowUpDown className="h-4 w-4" />
          </IconButtonWithIndicator>
          {onOpenExport ? (
            <Button
              size="sm"
              type="button"
              onClick={onOpenExport}
              disabled={exportDisabled}
            >
              <FileOutput className="size-4" />
              Export
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
