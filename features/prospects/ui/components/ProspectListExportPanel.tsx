"use client";

import { useMemo, useState } from "react";

import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  PageContent,
  PageHeader,
  PageLayout,
} from "@/features/webapp/ui/components";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import { cn } from "@/shared/lib/utils";
import { formatExportCount } from "@/shared/lib/prospectExportToast";
import { useDebouncedValue } from "@/shared/lib/utils/useDebouncedValue";
import { QUERY_CHAR_LIMIT } from "@/shared/lib/utils/validation/queryLimit";
import { Button } from "@/shared/ui/components/Button";
import { RadioGroup, RadioGroupItem } from "@/shared/ui/components/RadioGroup";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";

import { useProspectExportCount } from "../../hooks/useProspectExportCount";
import {
  useStartProspectExport,
  type ProspectExportRequest,
} from "../../hooks/useStartProspectExport";
import {
  getProspectListFilterSummaryTokens,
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
  className?: string;
}

type Scope = "current" | "all";

function normalizeSearch(value: string): string {
  return value.trim().slice(0, QUERY_CHAR_LIMIT);
}

/** Shows exactly what an export will hold before it starts. */
export function ProspectListExportPanel({
  onClose,
  workspaceId,
  stages,
  activeStatus,
  filters,
  defaultFilters,
  filterArgs,
  sortBy,
  searchQuery,
  visibilityMode,
  knownCounts,
  className,
}: ProspectListExportPanelProps) {
  const { entityPlural, entitySingular } = useActiveUseCaseLabels();
  const entityPluralLower = entityPlural.toLowerCase();
  const startExport = useStartProspectExport();
  const [scope, setScope] = useState<Scope>("current");
  // The list debounces search the same way, so both show the same people.
  const effectiveSearch = normalizeSearch(useDebouncedValue(searchQuery, 300));
  const isSearchPending = normalizeSearch(searchQuery) !== effectiveSearch;

  const activeLabel =
    stages.find((stage) => stage.status === activeStatus)?.label ?? "";
  const request = useMemo<ProspectExportRequest>(
    () => ({
      workspaceId,
      statuses:
        scope === "all" ? stages.map((stage) => stage.status) : [activeStatus],
      sortBy,
      visibilityMode,
      ...filterArgs,
      searchQuery: effectiveSearch || undefined,
    }),
    [
      activeStatus,
      effectiveSearch,
      filterArgs,
      scope,
      sortBy,
      stages,
      visibilityMode,
      workspaceId,
    ]
  );
  const knownCount = request.statuses.reduce<number | undefined>(
    (sum, status) => {
      const count = knownCounts?.[status];
      return sum === undefined || count === undefined ? undefined : sum + count;
    },
    0
  );
  const counted = useProspectExportCount(request, knownCount);
  const isLoading = isSearchPending || counted.status === "loading";
  const isEmpty =
    !isLoading && counted.status === "ready" && counted.count === 0;

  const [fitScoreMin, fitScoreMax] = filters.fitScoreRange;
  const details = [
    ...(effectiveSearch
      ? [{ label: "Search", value: effectiveSearch }]
      : [{ label: "Order", value: getProspectListSortLabel(sortBy) }]),
    { label: "Match score", value: `${fitScoreMin} to ${fitScoreMax}` },
    {
      label: "Other filters",
      value:
        getProspectListFilterSummaryTokens(filters, {
          ...defaultFilters,
          fitScoreRange: filters.fitScoreRange,
        }).join(", ") || "None",
    },
  ];

  const countText = isLoading
    ? "Counting..."
    : counted.status === "ready"
      ? formatExportCount(
          counted.count,
          { entityPlural, entitySingular },
          counted.isPartial
        )
      : `Could not count ${entityPluralLower}`;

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
              disabled={isLoading || isEmpty}
              onClick={() => {
                onClose();
                void startExport(request);
              }}
            >
              Export
            </Button>
          }
        />
        <ScrollArea className="min-h-0 flex-1 overscroll-contain">
          <PageContent className="space-y-0 py-4">
            <div className="px-4" aria-live="polite">
              <p className="text-lg font-medium tabular-nums">{countText}</p>
              <p className="text-muted-foreground mt-1 text-sm">
                {isEmpty
                  ? "Nothing to export. Change your search or filters first."
                  : scope === "all"
                    ? `From ${stages.map((stage) => stage.label).join(", ")}.`
                    : `From ${activeLabel}.`}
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
                      className="flex cursor-pointer items-center gap-2.5 text-sm font-medium"
                      htmlFor="export-scope-current"
                    >
                      <RadioGroupItem
                        id="export-scope-current"
                        value="current"
                      />
                      {activeLabel} only
                    </label>
                    <label
                      className="flex cursor-pointer items-center gap-2.5 text-sm font-medium"
                      htmlFor="export-scope-all"
                    >
                      <RadioGroupItem id="export-scope-all" value="all" />
                      All tabs
                    </label>
                  </RadioGroup>
                </ProspectListPanelSection>
                <ProspectListPanelDivider />
              </>
            ) : null}

            <ProspectListPanelSection
              title="Search and filters"
              description="Same as your list. Change them there first."
            >
              <dl className="space-y-2 text-sm">
                {details.map(({ label, value }) => (
                  <div key={label} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground shrink-0">{label}</dt>
                    <dd className="min-w-0 truncate tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </ProspectListPanelSection>

            <ProspectListPanelDivider />

            <ProspectListPanelSection
              title="File"
              description="A CSV that opens in Excel, Google Sheets, or your CRM."
            >
              <p className="text-muted-foreground text-sm">
                Name, title, location, profile link, website, match score, why
                they match, stage, and date found. Email and phone are included
                when already found.
              </p>
            </ProspectListPanelSection>
          </PageContent>
        </ScrollArea>
      </PageLayout>
    </aside>
  );
}
