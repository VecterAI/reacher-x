// app/(webapp)/archives/page.tsx
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { getClientErrorMessage } from "@/shared/lib/errors";
import { usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  useActiveUseCaseLabels,
  useConvexReady,
  usePreferredShellQueryArgs,
  useQueryWithStatus,
} from "@/shared/hooks";
import {
  DESKTOP_PANEL_BORDER_CLASS_NAME,
  PageLayout,
  PageHeader,
  PageContent,
} from "@/features/webapp/ui/components";
import { Button } from "@/shared/ui/components/Button";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";
import { InfiniteScrollTrigger } from "@/shared/ui/components/InfiniteScrollTrigger";
import {
  ProspectCard,
  ProspectCardSkeleton,
  ProspectListEmptyState,
  ProspectListExportPanel,
  ProspectListFilterPanel,
  ProspectListSortPanel,
  ProspectPanelRenderer,
  ProspectStatusListToolbar,
  usePanelStack,
  useProspectProfile,
} from "@/features/prospects";
import {
  PROSPECTS_PER_PAGE,
  useProspectListSearch,
} from "@/features/prospects/hooks/useProspectListSearch";
import { useProspectListFilters } from "@/features/prospects/hooks/useProspectListFilters";
import { useProspectListSort } from "@/features/prospects/hooks/useProspectListSort";
import { cn } from "@/shared/lib/utils";
import { useIsMobile } from "@/shared/ui/hooks/useMobile";
import { Archive } from "lucide-react";
import {
  createDefaultProspectListFilters,
  getProspectListFilterArgs,
} from "@/features/prospects/lib/prospectListFilters";
import { DEFAULT_PROSPECT_LIST_SORT } from "@/features/prospects/lib/prospectListSort";
import { buildSetupHref } from "@/shared/lib/urls/setupHref";

type ProspectSummary = Doc<"prospectSummaries">;
type PaginationStatus =
  | "LoadingFirstPage"
  | "CanLoadMore"
  | "LoadingMore"
  | "Exhausted";

export default function ArchivesPage() {
  const router = useRouter();
  const { entityPlural, pageLabels, routes, stageLabels } =
    useActiveUseCaseLabels();
  const { openProspect } = useProspectProfile();
  const { currentPanel } = usePanelStack();
  const isMobile = useIsMobile();
  const [searchQuery, setSearchQuery] = useState("");
  const browseMode = searchQuery.trim() === "";
  const entitiesLower = entityPlural.toLowerCase();
  const preferredShellQueryArgs = usePreferredShellQueryArgs();
  const { isLoading: isConvexReadyLoading, isReady: isConvexReady } =
    useConvexReady();

  const handleProspectClick = (id: Id<"prospects">) => {
    if (isMobile) {
      router.push(routes.detailHref(id));
      return;
    }
    openProspect(id);
  };

  const setupStatusQuery = useQueryWithStatus(
    api.workspaces.getWorkspaceSetupStatus,
    isConvexReady ? preferredShellQueryArgs : "skip"
  );
  const setupStatus = setupStatusQuery.data;
  const workspaceId =
    setupStatus?.status === "complete" ? setupStatus.workspace.id : null;
  const fitScoreRange =
    setupStatus?.status === "complete"
      ? {
          fitScoreMin: setupStatus.workspace.fitScoreMin,
          fitScoreMax: setupStatus.workspace.fitScoreMax,
        }
      : null;

  useEffect(() => {
    if (!setupStatus) return;
    if (
      setupStatus.status === "setup_in_progress" ||
      setupStatus.status === "no_workspace" ||
      setupStatus.status === "needs_icp"
    ) {
      router.replace(
        setupStatus.status === "setup_in_progress"
          ? buildSetupHref(setupStatus.session.threadId)
          : "/agent/setup"
      );
    }
  }, [router, setupStatus]);
  const defaultFilters = useMemo(
    () =>
      createDefaultProspectListFilters([
        fitScoreRange?.fitScoreMin ?? 70,
        fitScoreRange?.fitScoreMax ?? 100,
      ]),
    [fitScoreRange?.fitScoreMax, fitScoreRange?.fitScoreMin]
  );
  const {
    appliedFilters,
    draftFilters,
    setDraftFilters,
    isOpen: isFilterPanelOpen,
    open: openFilterPanel,
    close: closeFilterPanel,
    apply: applyFilters,
    reset: resetFilters,
    canApply: canApplyFilters,
    canReset: canResetFilters,
    activeFilterCount,
  } = useProspectListFilters(defaultFilters);
  const {
    appliedSort,
    draftSort,
    setDraftSort,
    isOpen: isSortPanelOpen,
    open: openSortPanelRaw,
    close: closeSortPanel,
    apply: applySort,
    reset: resetSort,
    canApply: canApplySort,
    canReset: canResetSort,
    isActive: isSortActive,
  } = useProspectListSort(DEFAULT_PROSPECT_LIST_SORT);
  const [isExportPanelOpen, setIsExportPanelOpen] = useState(false);
  // Null until the workspace has loaded, so the page never makes room for a
  // panel that cannot show yet.
  const exportWorkspaceId = isExportPanelOpen ? workspaceId : null;
  const closeExportPanel = useCallback(() => setIsExportPanelOpen(false), []);
  const openFilterPanelWithState = () => {
    closeSortPanel();
    closeExportPanel();
    openFilterPanel();
  };
  const openSortPanel = () => {
    closeFilterPanel();
    closeExportPanel();
    openSortPanelRaw();
  };
  const openExportPanel = () => {
    closeFilterPanel();
    closeSortPanel();
    setIsExportPanelOpen(true);
  };
  const exportStages = useMemo(
    () => [{ status: "archived" as const, label: stageLabels.archived }],
    [stageLabels]
  );
  const appliedFilterArgs = useMemo(
    () => getProspectListFilterArgs(appliedFilters),
    [appliedFilters]
  );

  const prospectsQuery = usePaginatedQuery(
    api.prospectSummaries.listWorkspaceProspectSummaries,
    workspaceId && fitScoreRange && browseMode
      ? {
          workspaceId,
          status: "archived",
          sortBy: appliedSort,
          platform: appliedFilterArgs.platform,
          prospectType: appliedFilterArgs.prospectType,
          fitScoreMin: appliedFilterArgs.fitScoreMin,
          fitScoreMax: appliedFilterArgs.fitScoreMax,
          createdAfterMs: appliedFilterArgs.createdAfterMs,
          createdBeforeMs: appliedFilterArgs.createdBeforeMs,
        }
      : "skip",
    { initialNumItems: PROSPECTS_PER_PAGE }
  );

  const archivedProspects = prospectsQuery.results as ProspectSummary[];
  const browseStatus = prospectsQuery.status as PaginationStatus;

  const {
    displayProspects,
    paginationResultCount,
    isSearchLoading,
    hasMore,
    loadMore,
    isLoadingMore: searchLoadingMore,
    loadMoreError,
  } = useProspectListSearch({
    workspaceId,
    status: "archived",
    platform: appliedFilterArgs.platform,
    prospectType: appliedFilterArgs.prospectType,
    fitScoreMin: appliedFilterArgs.fitScoreMin,
    fitScoreMax: appliedFilterArgs.fitScoreMax,
    createdAfterMs: appliedFilterArgs.createdAfterMs,
    createdBeforeMs: appliedFilterArgs.createdBeforeMs,
    searchQuery,
    browseResults: archivedProspects,
    browseStatus,
    onBrowseLoadMore: () => prospectsQuery.loadMore(PROSPECTS_PER_PAGE),
  });

  const listFirstPageLoading = browseMode
    ? browseStatus === "LoadingFirstPage"
    : isSearchLoading;
  const isWorkspaceReady = setupStatus?.status === "complete";

  const isLoading =
    isConvexReadyLoading ||
    setupStatusQuery.isPending ||
    !isWorkspaceReady ||
    (workspaceId !== null && listFirstPageLoading);
  const isLoadingMore = browseMode
    ? browseStatus === "LoadingMore"
    : searchLoadingMore;
  const hasOpenPanel = currentPanel !== null;
  const showFilterAsPrimaryPanel = isFilterPanelOpen;
  const showSortAsPrimaryPanel = isSortPanelOpen;
  const showProspectPanel =
    hasOpenPanel &&
    !showFilterAsPrimaryPanel &&
    !showSortAsPrimaryPanel &&
    !exportWorkspaceId;
  const showEmptyState =
    isWorkspaceReady &&
    browseMode &&
    !isLoading &&
    archivedProspects.length === 0;
  const showSearchNoMatch =
    isWorkspaceReady &&
    !browseMode &&
    !isSearchLoading &&
    displayProspects.length === 0;
  const exportKnownCounts = useMemo<
    Partial<Record<"archived", number>> | undefined
  >(() => {
    if (browseMode && browseStatus === "Exhausted") {
      return { archived: archivedProspects.length };
    }
    if (!browseMode && !isSearchLoading && !hasMore) {
      return { archived: displayProspects.length };
    }
    return undefined;
  }, [
    archivedProspects.length,
    browseMode,
    browseStatus,
    displayProspects.length,
    hasMore,
    isSearchLoading,
  ]);
  const exportDisabled = isLoading || showEmptyState || showSearchNoMatch;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 md:flex-row md:items-stretch">
      <PageLayout
        className={cn(
          "flex h-full min-h-0 w-full max-w-none flex-1 basis-0 flex-col overflow-hidden border-none",
          isMobile &&
            (showProspectPanel ||
              showFilterAsPrimaryPanel ||
              showSortAsPrimaryPanel ||
              exportWorkspaceId !== null) &&
            "hidden md:flex"
        )}
      >
        <PageHeader title={pageLabels.archives} />
        <PageContent className="flex min-h-0 flex-1 flex-col p-0">
          <ScrollArea native scrollFade={false} className="min-w-0 flex-1">
            {setupStatusQuery.isError ? (
              <div className="px-4 pt-4">
                <div className="rounded-lg border border-dashed p-6 text-center">
                  <p className="text-sm font-medium">Could not load archives</p>
                  <p className="text-muted-foreground mt-1 text-sm">
                    {getClientErrorMessage(
                      setupStatusQuery.error,
                      "Please try again."
                    )}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => router.refresh()}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <ProspectStatusListToolbar
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  searchPlaceholder={`Search archived ${entitiesLower}...`}
                  filterActiveCount={activeFilterCount}
                  sortActive={isSortActive}
                  onOpenFilters={openFilterPanelWithState}
                  onOpenSort={openSortPanel}
                  onOpenExport={openExportPanel}
                  exportDisabled={exportDisabled}
                />

                <div className="px-4 pt-4 pb-4">
                  {isLoading ? (
                    <div
                      className={cn(
                        "grid gap-3 pb-8",
                        "grid-cols-1",
                        "md:[grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr))]"
                      )}
                    >
                      <ProspectCardSkeleton />
                      <ProspectCardSkeleton />
                      <ProspectCardSkeleton />
                    </div>
                  ) : showEmptyState ? (
                    <ProspectListEmptyState
                      title={`No archived ${entitiesLower}`}
                      icon={
                        <Archive className="text-muted-foreground size-12" />
                      }
                    />
                  ) : showSearchNoMatch ? (
                    <p className="text-muted-foreground py-8 text-center text-sm">
                      No archived {entitiesLower} match your search
                    </p>
                  ) : (
                    <div className="pb-8">
                      <ul
                        aria-busy={isLoadingMore}
                        className={cn(
                          "grid gap-3",
                          "grid-cols-1",
                          "md:[grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr))]"
                        )}
                      >
                        {displayProspects.map((prospect) => (
                          <li key={prospect._id}>
                            <ProspectCard
                              prospect={prospect}
                              highlightKeywords={prospect.matchedKeywords}
                              onClick={() =>
                                handleProspectClick(prospect.prospectId)
                              }
                            />
                          </li>
                        ))}
                      </ul>

                      <InfiniteScrollTrigger
                        hasMore={hasMore}
                        isLoading={isLoadingMore}
                        loadMoreError={loadMoreError}
                        onLoadMore={loadMore}
                        resultCount={paginationResultCount}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </ScrollArea>
        </PageContent>
      </PageLayout>

      {showProspectPanel && (
        <ProspectPanelRenderer className={DESKTOP_PANEL_BORDER_CLASS_NAME} />
      )}

      <ProspectListFilterPanel
        open={isFilterPanelOpen}
        onClose={closeFilterPanel}
        onApply={applyFilters}
        onReset={resetFilters}
        canApply={canApplyFilters}
        canReset={canResetFilters}
        workspaceId={workspaceId}
        status="archived"
        defaultFilters={defaultFilters}
        draftFilters={draftFilters}
        onDraftFiltersChange={setDraftFilters}
        className={DESKTOP_PANEL_BORDER_CLASS_NAME}
      />
      <ProspectListSortPanel
        open={isSortPanelOpen}
        onClose={closeSortPanel}
        onApply={applySort}
        onReset={resetSort}
        canApply={canApplySort}
        canReset={canResetSort}
        draftSort={draftSort}
        onDraftSortChange={setDraftSort}
        className={DESKTOP_PANEL_BORDER_CLASS_NAME}
      />
      {exportWorkspaceId ? (
        <ProspectListExportPanel
          onClose={closeExportPanel}
          workspaceId={exportWorkspaceId}
          stages={exportStages}
          activeStatus="archived"
          filters={appliedFilters}
          defaultFilters={defaultFilters}
          filterArgs={appliedFilterArgs}
          sortBy={appliedSort}
          searchQuery={searchQuery}
          knownCounts={exportKnownCounts}
          canResetFiltersAndSort={
            searchQuery.trim().length > 0 ||
            activeFilterCount > 0 ||
            isSortActive
          }
          onResetFiltersAndSort={() => {
            setSearchQuery("");
            resetFilters();
            resetSort();
          }}
          className={DESKTOP_PANEL_BORDER_CLASS_NAME}
        />
      ) : null}
    </div>
  );
}
