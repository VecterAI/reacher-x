"use client";

import { useMemo, useState } from "react";

import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  PageContent,
  PageHeader,
  PageLayout,
} from "@/features/webapp/ui/components";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import {
  DEFAULT_PROSPECT_EXPORT_COLUMNS,
  normalizeProspectExportColumns,
  PROSPECT_EXPORT_COLUMN_GROUPS,
  PROSPECT_EXPORT_COLUMNS,
  SAMPLE_OUTREACH_EXPORT_COLUMNS,
  type ProspectExportColumnKey,
} from "@/shared/lib/prospectExportColumns";
import { cn } from "@/shared/lib/utils";
import { useDebouncedValue } from "@/shared/lib/utils/useDebouncedValue";
import { QUERY_CHAR_LIMIT } from "@/shared/lib/utils/validation/queryLimit";
import AnimatedNumber from "@/shared/ui/components/AnimatedNumber";
import { Button } from "@/shared/ui/components/Button";
import { Checkbox } from "@/shared/ui/components/Checkbox";
import { RadioGroup, RadioGroupItem } from "@/shared/ui/components/RadioGroup";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";
import { Separator } from "@/shared/ui/components/Separator";

import { useProspectExportCount } from "../../hooks/useProspectExportCount";
import {
  useStartProspectExport,
  type ProspectExportRequest,
} from "../../hooks/useStartProspectExport";
import {
  getProspectListDateSummary,
  type ProspectListFilterArgs,
  type ProspectListFilters,
} from "../../lib/prospectListFilters";
import {
  getProspectListSortLabel,
  type ProspectListSortOption,
} from "../../lib/prospectListSort";
import {
  ProspectListPanelDivider,
  ProspectListPanelSection,
} from "./ProspectListPanelSection";

type ProspectStatus = Doc<"prospectSummaries">["status"];

interface ProspectListExportPanelProps {
  onClose: () => void;
  workspaceId: Id<"workspaces">;
  /** Every stage this page can export; more than 1 offers "All tabs". */
  stages: ReadonlyArray<{ status: ProspectStatus; label: string }>;
  activeStatus: ProspectStatus;
  filters: ProspectListFilters;
  defaultFilters: ProspectListFilters;
  /** The exact args the list runs with, including its date window. */
  filterArgs: ProspectListFilterArgs;
  sortBy: ProspectListSortOption;
  searchQuery: string;
  visibilityMode?: ProspectExportRequest["visibilityMode"];
  /** Counts the page already has for this exact list. */
  knownCounts?: Partial<Record<ProspectStatus, number>>;
  onResetFiltersAndSort?: () => void;
  canResetFiltersAndSort?: boolean;
  className?: string;
}

type Scope = "current" | "all";

function normalizeSearch(value: string): string {
  return value.trim().slice(0, QUERY_CHAR_LIMIT);
}

function sumKnownCounts(
  statuses: readonly ProspectStatus[],
  knownCounts?: Partial<Record<ProspectStatus, number>>
): number | undefined {
  return statuses.reduce<number | undefined>((sum, status) => {
    const count = knownCounts?.[status];
    return sum === undefined || count === undefined ? undefined : sum + count;
  }, 0);
}

/** Shows exactly what an export will hold before it starts. */
export function ProspectListExportPanel({
  onClose,
  workspaceId,
  stages,
  activeStatus,
  filters,
  defaultFilters: _defaultFilters,
  filterArgs,
  sortBy,
  searchQuery,
  visibilityMode,
  knownCounts,
  onResetFiltersAndSort,
  canResetFiltersAndSort = false,
  className,
}: ProspectListExportPanelProps) {
  const { entityPlural, entitySingular } = useActiveUseCaseLabels();
  const startExport = useStartProspectExport();
  const [scope, setScope] = useState<Scope>("current");
  const [selectedColumns, setSelectedColumns] = useState<
    ProspectExportColumnKey[]
  >(() => [...DEFAULT_PROSPECT_EXPORT_COLUMNS]);

  // The list debounces search the same way, so both show the same people.
  const effectiveSearch = normalizeSearch(useDebouncedValue(searchQuery, 300));
  const isSearchPending = normalizeSearch(searchQuery) !== effectiveSearch;

  const activeLabel =
    stages.find((stage) => stage.status === activeStatus)?.label ?? "";
  const allStatuses = useMemo(
    () => stages.map((stage) => stage.status),
    [stages]
  );
  const selectedStatuses = useMemo(
    () => (scope === "all" ? allStatuses : [activeStatus]),
    [activeStatus, allStatuses, scope]
  );

  const countRequest = useMemo<ProspectExportRequest>(
    () => ({
      workspaceId,
      statuses: selectedStatuses,
      sortBy,
      visibilityMode,
      ...filterArgs,
      searchQuery: effectiveSearch || undefined,
    }),
    [
      effectiveSearch,
      filterArgs,
      selectedStatuses,
      sortBy,
      visibilityMode,
      workspaceId,
    ]
  );

  const currentScopeKnownCount = sumKnownCounts([activeStatus], knownCounts);
  const allScopeKnownCount = sumKnownCounts(allStatuses, knownCounts);
  const knownCount =
    scope === "all" ? allScopeKnownCount : currentScopeKnownCount;

  const counted = useProspectExportCount(countRequest, knownCount);
  const isLoading = isSearchPending || counted.status === "loading";
  const isReady = !isLoading && counted.status === "ready";
  const isEmpty = isReady && counted.count === 0;
  const displayedCount = isReady ? counted.count : 0;
  const isPartial = isReady && counted.isPartial;
  const entityLabel = (
    isReady && counted.count === 1 && !counted.isPartial
      ? entitySingular
      : entityPlural
  ).toLowerCase();

  const [fitScoreMin, fitScoreMax] = filters.fitScoreRange;
  const dateLabel = getProspectListDateSummary(filters);
  const criteriaRows = useMemo(() => {
    const rows: Array<{ label: string; value: string; numeric?: boolean }> = [
      effectiveSearch
        ? { label: "Search", value: effectiveSearch }
        : { label: "Sort", value: getProspectListSortLabel(sortBy) },
      {
        label: "Match score",
        value: `${fitScoreMin} to ${fitScoreMax}`,
        numeric: true,
      },
    ];
    if (dateLabel) {
      rows.push({ label: "Date", value: dateLabel });
    }
    if (filters.prospectType !== "both") {
      rows.push({
        label: "Type",
        value:
          filters.prospectType === "individual"
            ? "Individuals"
            : "Organizations",
      });
    }
    if (filters.platform !== "all") {
      rows.push({
        label: "Platform",
        value: filters.platform === "twitter" ? "X/Twitter" : "LinkedIn",
      });
    }
    return rows;
  }, [
    dateLabel,
    effectiveSearch,
    filters.platform,
    filters.prospectType,
    fitScoreMax,
    fitScoreMin,
    sortBy,
  ]);

  const selectedColumnSet = useMemo(
    () => new Set(selectedColumns),
    [selectedColumns]
  );
  const allColumnsSelected =
    selectedColumns.length === PROSPECT_EXPORT_COLUMNS.length;
  const someColumnsSelected = selectedColumns.length > 0 && !allColumnsSelected;
  const noColumnsSelected = selectedColumns.length === 0;

  const toggleAllColumns = () => {
    setSelectedColumns(
      allColumnsSelected ? [] : [...DEFAULT_PROSPECT_EXPORT_COLUMNS]
    );
  };

  const toggleColumn = (key: ProspectExportColumnKey) => {
    setSelectedColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return normalizeProspectExportColumns([...next]);
    });
  };

  const toggleGroup = (keys: readonly ProspectExportColumnKey[]) => {
    setSelectedColumns((prev) => {
      const next = new Set(prev);
      const everySelected = keys.every((key) => next.has(key));
      for (const key of keys) {
        if (everySelected) {
          next.delete(key);
        } else {
          next.add(key);
        }
      }
      return normalizeProspectExportColumns([...next]);
    });
  };

  const handleExport = () => {
    onClose();
    void startExport({
      ...countRequest,
      columns: selectedColumns,
    });
  };

  return (
    <aside
      className={cn(
        "flex h-full min-h-0 w-full max-w-lg flex-1 overflow-hidden md:min-w-0",
        className
      )}
    >
      <PageLayout className="flex h-full flex-col md:w-full">
        <PageHeader
          title="Export"
          onBack={onClose}
          actions={
            <Button
              size="xs"
              type="button"
              disabled={isLoading || isEmpty || noColumnsSelected}
              onClick={handleExport}
            >
              Export
            </Button>
          }
        />
        <ScrollArea className="min-h-0 flex-1 overscroll-contain">
          <PageContent className="space-y-0 py-4">
            <div className="px-4" aria-live="polite">
              <div className="flex items-baseline gap-1.5">
                <AnimatedNumber
                  value={displayedCount}
                  suffix={isPartial ? "+" : undefined}
                  animateOnMount
                  format={{ useGrouping: true }}
                  className="text-2xl font-semibold tracking-tight tabular-nums"
                />
                <span className="text-muted-foreground text-sm">
                  {entityLabel}
                </span>
              </div>
              <p className="text-muted-foreground mt-1 text-xs">
                {counted.status === "error" && !isLoading
                  ? "Could not check exact count. You can still export."
                  : isEmpty
                    ? "Nothing to export. Change your search or filters first."
                    : scope === "all"
                      ? `↳ From ${stages.map((stage) => stage.label).join(", ")}.`
                      : `↳ From ${activeLabel}.`}
              </p>
            </div>

            <ProspectListPanelDivider />

            {stages.length > 1 ? (
              <>
                <ProspectListPanelSection
                  title="Tabs"
                  description="Your search and filters apply to every tab."
                >
                  <RadioGroup
                    value={scope}
                    onValueChange={(value) => setScope(value as Scope)}
                    className="gap-3"
                  >
                    <label
                      className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium"
                      htmlFor="export-scope-current"
                    >
                      <span className="flex items-center gap-2.5">
                        <RadioGroupItem
                          id="export-scope-current"
                          value="current"
                        />
                        {activeLabel} only
                      </span>
                      {currentScopeKnownCount !== undefined ? (
                        <span className="text-muted-foreground text-xs font-normal tabular-nums">
                          {currentScopeKnownCount.toLocaleString()}
                        </span>
                      ) : null}
                    </label>
                    <label
                      className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium"
                      htmlFor="export-scope-all"
                    >
                      <span className="flex items-center gap-2.5">
                        <RadioGroupItem id="export-scope-all" value="all" />
                        All tabs
                      </span>
                      {allScopeKnownCount !== undefined ? (
                        <span className="text-muted-foreground text-xs font-normal tabular-nums">
                          {allScopeKnownCount.toLocaleString()}
                        </span>
                      ) : null}
                    </label>
                  </RadioGroup>
                </ProspectListPanelSection>
                <ProspectListPanelDivider />
              </>
            ) : null}

            <ProspectListPanelSection
              title="Search and filters"
              description="Matches what is shown in your list."
              action={
                onResetFiltersAndSort ? (
                  <Button
                    variant="outline"
                    size="xs"
                    type="button"
                    disabled={!canResetFiltersAndSort}
                    onClick={onResetFiltersAndSort}
                  >
                    Reset
                  </Button>
                ) : null
              }
            >
              <dl className="border-border divide-border divide-y rounded-md border">
                {criteriaRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-4 px-3 py-2 text-xs"
                  >
                    <dt className="text-muted-foreground shrink-0">
                      {row.label}
                    </dt>
                    <dd
                      className={cn(
                        "text-foreground min-w-0 truncate text-right font-medium",
                        row.numeric && "tabular-nums"
                      )}
                    >
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </ProspectListPanelSection>

            <ProspectListPanelDivider />

            <ProspectListPanelSection
              title="Columns"
              description="Choose which fields to include in your CSV."
              action={
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  onClick={() =>
                    setSelectedColumns(
                      normalizeProspectExportColumns(
                        SAMPLE_OUTREACH_EXPORT_COLUMNS
                      )
                    )
                  }
                >
                  Sample pack
                </Button>
              }
            >
              <div className="space-y-3">
                <label
                  htmlFor="export-col-all"
                  className="flex cursor-pointer items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2.5">
                    <Checkbox
                      id="export-col-all"
                      checked={
                        allColumnsSelected
                          ? true
                          : someColumnsSelected
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={toggleAllColumns}
                    />
                    <span className="text-sm font-medium">All columns</span>
                  </span>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {selectedColumns.length}/{PROSPECT_EXPORT_COLUMNS.length}
                  </span>
                </label>

                <Separator />

                <div className="space-y-4">
                  {PROSPECT_EXPORT_COLUMN_GROUPS.map((group) => {
                    const groupColumns = PROSPECT_EXPORT_COLUMNS.filter(
                      (column) => column.group === group.key
                    );
                    const groupKeys = groupColumns.map((column) => column.key);
                    const selectedInGroup = groupKeys.filter((key) =>
                      selectedColumnSet.has(key)
                    ).length;
                    const allInGroup = selectedInGroup === groupKeys.length;
                    const someInGroup = selectedInGroup > 0 && !allInGroup;
                    const groupId = `export-group-${group.key}`;

                    return (
                      <div key={group.key} className="space-y-2">
                        <label
                          htmlFor={groupId}
                          className="flex cursor-pointer items-start gap-2.5"
                        >
                          <Checkbox
                            id={groupId}
                            checked={
                              allInGroup
                                ? true
                                : someInGroup
                                  ? "indeterminate"
                                  : false
                            }
                            onCheckedChange={() => toggleGroup(groupKeys)}
                            className="mt-0.5"
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium">
                                {group.label}
                              </span>
                              <span className="text-muted-foreground text-xs tabular-nums">
                                {selectedInGroup}/{groupKeys.length}
                              </span>
                            </div>
                            {group.description ? (
                              <p className="text-muted-foreground text-xs">
                                ↳ {group.description}
                              </p>
                            ) : null}
                          </div>
                        </label>

                        <div className="ml-6 space-y-1.5">
                          {groupColumns.map((column) => {
                            const columnId = `export-col-${column.key}`;
                            return (
                              <label
                                key={column.key}
                                htmlFor={columnId}
                                className="flex cursor-pointer items-center gap-2.5 text-sm"
                              >
                                <Checkbox
                                  id={columnId}
                                  checked={selectedColumnSet.has(column.key)}
                                  onCheckedChange={() =>
                                    toggleColumn(column.key)
                                  }
                                />
                                <span className="text-muted-foreground">
                                  ↳{" "}
                                  <span className="text-foreground">
                                    {column.label}
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {noColumnsSelected ? (
                <p className="text-destructive text-xs">
                  Select at least one column to export.
                </p>
              ) : null}
            </ProspectListPanelSection>
          </PageContent>
        </ScrollArea>
      </PageLayout>
    </aside>
  );
}
