import type { Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  matchesProspectSummaryRowFilters,
  resolveProspectSummaryActionableReady,
} from "../prospectSummaries";
import {
  needsProspectContactRead,
  normalizeProspectExportColumns,
  type ProspectExportColumnKey,
} from "../../shared/lib/prospectExportColumns";
import type { prospectExportFiltersValidator } from "../validators";
import { toProspectExportCsvLine } from "./prospectExportCsv";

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

/**
 * Counting reads summaries only, so its pages can be bigger. The exception is
 * `actionable_only`: older summaries without the flag read the prospect doc.
 */
const PROSPECT_EXPORT_COUNT_PAGE_SIZE = 500;

type ProspectTypeValue = Doc<"prospectSummaries">["prospectType"];

/** One index pass: a stage, or a stage and a type for the type sorts. */
type ProspectExportPhase = {
  status: Doc<"prospectSummaries">["status"];
  byType: { prospectType: ProspectTypeValue } | null;
};

/**
 * Type sorts run one index pass per type, in the same order the list uses
 * (`compareProspectRowsForSort`): the chosen type, the other, then unknown.
 * The list mixes "unknown" and a missing type by fit score; here they come
 * as 2 runs, each by fit score, which avoids merging 2 cursors.
 */
function getSortedProspectTypes(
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

/** Every pass of the export, stage by stage, each in the list's sort order. */
function getProspectExportPhases(
  filters: ProspectExportFilters
): ProspectExportPhase[] {
  const types = getSortedProspectTypes(filters);
  return filters.statuses.flatMap((status): ProspectExportPhase[] =>
    types
      ? types.map((prospectType) => ({ status, byType: { prospectType } }))
      : [{ status, byType: null }]
  );
}

/**
 * Picks the index that walks rows in the list's sort order and narrows by as
 * many filters as the index allows. Everything else is checked in code by
 * `matchesProspectSummaryRowFilters`, so no sort has a row cap.
 */
function buildProspectExportPhaseQuery(
  db: QueryCtx["db"],
  filters: ProspectExportFilters,
  { status, byType }: ProspectExportPhase
) {
  const summaries = db.query("prospectSummaries");
  const { workspaceId, platform, fitScoreMin, fitScoreMax } = filters;
  // Actionable people are always ready, so both scan the ready indexes.
  const readyOnly = filters.visibilityMode !== "all";

  if (byType) {
    const { prospectType } = byType;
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

/** One page of the frozen list: the rows that match, and where to go on. */
async function readProspectExportRows(
  db: QueryCtx["db"],
  filters: ProspectExportFilters,
  position: ProspectExportScanPosition,
  numItems: number
): Promise<{
  rows: Doc<"prospectSummaries">[];
  next: ProspectExportScanPosition | null;
}> {
  const phases = getProspectExportPhases(filters);
  const phase = phases.at(position.phase);
  if (!phase) {
    return { rows: [], next: null };
  }
  const result = await buildProspectExportPhaseQuery(
    db,
    filters,
    phase
  ).paginate({ cursor: position.cursor, numItems });

  const actionableOnly = filters.visibilityMode === "actionable_only";
  const rowFilters = {
    ...filters,
    status: phase.status,
    visibilityMode: actionableOnly ? "ready_only" : filters.visibilityMode,
  } as const;
  const matches = result.page.filter((row) =>
    matchesProspectSummaryRowFilters(row, rowFilters)
  );
  const actionable = actionableOnly
    ? await Promise.all(
        matches.map((row) => resolveProspectSummaryActionableReady(db, row))
      )
    : null;

  let next: ProspectExportScanPosition | null = null;
  if (!result.isDone) {
    next = { phase: position.phase, cursor: result.continueCursor };
  } else if (position.phase + 1 < phases.length) {
    next = { phase: position.phase + 1, cursor: null };
  }
  return {
    rows: actionable
      ? matches.filter((_, index) => actionable[index])
      : matches,
    next,
  };
}

/**
 * CSV lines for summary rows, in order. Only reads each person's whole
 * prospect doc when email or phone columns are selected.
 */
export async function renderProspectExportLines(
  db: QueryCtx["db"],
  rows: Doc<"prospectSummaries">[],
  useCaseKey: Doc<"workspaces">["useCaseKey"],
  columns?: readonly ProspectExportColumnKey[]
): Promise<string[]> {
  const selectedColumns = normalizeProspectExportColumns(columns);
  const prospects = needsProspectContactRead(selectedColumns)
    ? await Promise.all(rows.map((row) => db.get(row.prospectId)))
    : null;
  return rows.map((row, index) =>
    toProspectExportCsvLine(
      row,
      prospects ? prospects[index] : null,
      useCaseKey,
      selectedColumns
    )
  );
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
  const { rows, next } = await readProspectExportRows(
    db,
    filters,
    position,
    PROSPECT_EXPORT_SCAN_PAGE_SIZE
  );
  return {
    lines: await renderProspectExportLines(
      db,
      rows,
      useCaseKey,
      filters.columns
    ),
    next,
  };
}

/** Same walk as `scanProspectExportPage`, but only counts the matches. */
export async function countProspectExportPage(
  db: QueryCtx["db"],
  filters: ProspectExportFilters,
  position: ProspectExportScanPosition
): Promise<{ count: number; next: ProspectExportScanPosition | null }> {
  const { rows, next } = await readProspectExportRows(
    db,
    filters,
    position,
    filters.visibilityMode === "actionable_only"
      ? PROSPECT_EXPORT_SCAN_PAGE_SIZE
      : PROSPECT_EXPORT_COUNT_PAGE_SIZE
  );
  return { count: rows.length, next };
}
