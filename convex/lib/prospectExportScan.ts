import type { Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { matchesProspectSummaryRowFilters } from "../prospectSummaries";
import type { prospectExportFiltersValidator } from "../validators";
import { toProspectExportCsvLine } from "./prospectExportCsv";
import { isProspectActionableReady } from "./readModelHelpers";

export type ProspectExportFilters = Infer<
  typeof prospectExportFiltersValidator
>;

/** Where a scan resumes: which index pass, and the Convex cursor inside it. */
export type ProspectExportScanPosition = {
  phase: number;
  cursor: string | null;
};

export type ProspectExportScanPage = {
  lines: string[];
  next: ProspectExportScanPosition | null;
};

/**
 * Summary rows read per page. Each matched row also reads its whole prospect
 * doc (email and phone live there), so this keeps one query under the 16 MiB
 * read limit with prospect docs up to about 300 KB.
 */
export const PROSPECT_EXPORT_SCAN_PAGE_SIZE = 50;

type ProspectTypeValue = Doc<"prospectSummaries">["prospectType"];

/**
 * Type sorts run one index pass per type, in the same order the list uses
 * (`compareProspectRowsForSort`): the chosen type, the other, then unknown.
 * The list mixes "unknown" and a missing type by fit score; here they come
 * as 2 runs, each by fit score, which avoids merging 2 cursors.
 */
function getProspectTypePhases(
  filters: ProspectExportFilters
): ProspectTypeValue[] | null {
  if (
    filters.sortBy !== "individuals_first" &&
    filters.sortBy !== "organizations_first"
  ) {
    return null;
  }
  if (filters.prospectType !== undefined) {
    return [filters.prospectType];
  }
  return filters.sortBy === "individuals_first"
    ? ["individual", "organization", "unknown", undefined]
    : ["organization", "individual", "unknown", undefined];
}

export function countProspectExportScanPhases(
  filters: ProspectExportFilters
): number {
  return getProspectTypePhases(filters)?.length ?? 1;
}

/**
 * Picks the index that walks rows in the list's sort order and narrows by as
 * many filters as the index allows. Everything else is checked in code by
 * `matchesProspectSummaryRowFilters`, so no sort has a row cap.
 */
function buildProspectExportPhaseQuery(
  db: QueryCtx["db"],
  filters: ProspectExportFilters,
  phase: number
) {
  const summaries = db.query("prospectSummaries");
  const { workspaceId, status, platform, fitScoreMin, fitScoreMax } = filters;
  // Actionable people are always ready, so both scan the ready indexes.
  const readyOnly = filters.visibilityMode !== "all";
  const typePhases = getProspectTypePhases(filters);

  if (typePhases) {
    const prospectType = typePhases[phase];
    const query =
      platform !== undefined
        ? summaries.withIndex("by_workspace_platform_status_type_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("platform", platform)
              .eq("status", status)
              .eq("prospectType", prospectType)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          )
        : summaries.withIndex("by_workspace_status_type_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("status", status)
              .eq("prospectType", prospectType)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          );
    return query.order("desc");
  }

  if (filters.sortBy === "newest_first" || filters.sortBy === "oldest_first") {
    const createdAfter = Math.round(filters.createdAfterMs ?? 0);
    const createdBefore = Math.round(filters.createdBeforeMs);
    const query =
      platform !== undefined
        ? readyOnly
          ? summaries.withIndex(
              "by_workspace_platform_status_ready_created",
              (q) =>
                q
                  .eq("workspaceId", workspaceId)
                  .eq("platform", platform)
                  .eq("status", status)
                  .eq("readyQualifiedEnriched", true)
                  .gte("prospectCreatedAt", createdAfter)
                  .lt("prospectCreatedAt", createdBefore)
            )
          : summaries.withIndex("by_workspace_platform_status_created", (q) =>
              q
                .eq("workspaceId", workspaceId)
                .eq("platform", platform)
                .eq("status", status)
                .gte("prospectCreatedAt", createdAfter)
                .lt("prospectCreatedAt", createdBefore)
            )
        : readyOnly
          ? summaries.withIndex("by_workspace_status_ready_created", (q) =>
              q
                .eq("workspaceId", workspaceId)
                .eq("status", status)
                .eq("readyQualifiedEnriched", true)
                .gte("prospectCreatedAt", createdAfter)
                .lt("prospectCreatedAt", createdBefore)
            )
          : summaries.withIndex("by_workspace_status_created", (q) =>
              q
                .eq("workspaceId", workspaceId)
                .eq("status", status)
                .gte("prospectCreatedAt", createdAfter)
                .lt("prospectCreatedAt", createdBefore)
            );
    return query.order(filters.sortBy === "newest_first" ? "desc" : "asc");
  }

  const query =
    platform !== undefined
      ? readyOnly
        ? summaries.withIndex("by_workspace_platform_status_ready_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("platform", platform)
              .eq("status", status)
              .eq("readyQualifiedEnriched", true)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          )
        : summaries.withIndex("by_workspace_platform_status_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("platform", platform)
              .eq("status", status)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          )
      : readyOnly
        ? summaries.withIndex("by_workspace_status_ready_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("status", status)
              .eq("readyQualifiedEnriched", true)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          )
        : summaries.withIndex("by_workspace_status_score", (q) =>
            q
              .eq("workspaceId", workspaceId)
              .eq("status", status)
              .gte("sortQualificationScore", fitScoreMin)
              .lte("sortQualificationScore", fitScoreMax)
          );
  return query.order(filters.sortBy === "lowest_fit_first" ? "asc" : "desc");
}

/**
 * Reads one page of the frozen list and renders the matches as CSV lines.
 * A page can hold fewer lines than rows read (or none); keep calling with
 * `next` until it is null.
 */
export async function scanProspectExportPage(
  db: QueryCtx["db"],
  filters: ProspectExportFilters,
  position: ProspectExportScanPosition,
  useCaseKey: Doc<"workspaces">["useCaseKey"]
): Promise<ProspectExportScanPage> {
  const result = await buildProspectExportPhaseQuery(
    db,
    filters,
    position.phase
  ).paginate({
    cursor: position.cursor,
    numItems: PROSPECT_EXPORT_SCAN_PAGE_SIZE,
  });

  const actionableOnly = filters.visibilityMode === "actionable_only";
  const rowFilters = {
    ...filters,
    visibilityMode: actionableOnly ? "ready_only" : filters.visibilityMode,
  } as const;
  const matches = result.page.filter((row) =>
    matchesProspectSummaryRowFilters(row, rowFilters)
  );
  const prospects = await Promise.all(
    matches.map((row) => db.get(row.prospectId))
  );

  const lines: string[] = [];
  matches.forEach((row, index) => {
    const prospect = prospects[index];
    if (actionableOnly) {
      // Older rows may lack `actionableReady`; same fallback as the list.
      const actionable =
        row.actionableReady ??
        (prospect ? isProspectActionableReady(prospect) : true);
      if (!actionable) {
        return;
      }
    }
    lines.push(toProspectExportCsvLine(row, prospect, useCaseKey));
  });

  let next: ProspectExportScanPosition | null = null;
  if (!result.isDone) {
    next = { phase: position.phase, cursor: result.continueCursor };
  } else if (position.phase + 1 < countProspectExportScanPhases(filters)) {
    next = { phase: position.phase + 1, cursor: null };
  }

  return { lines, next };
}
