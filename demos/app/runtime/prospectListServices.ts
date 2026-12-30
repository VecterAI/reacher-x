import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import type { FunctionArgs } from "convex/server";
import {
  buildPersonExportFileName,
  buildProspectExportFileName,
  renderProspectExportChunk,
  toProspectExportCsvLine,
} from "@/convex/lib/prospectExportCsv";
import type { ProspectExportFileResult } from "@/convex/prospectExports";
import { getWorkspaceStageLabel } from "@/shared/lib/workspaceUseCases";
import { getCurrentUTCTimestamp } from "@/shared/lib/utils/time/timeUtils";
import { buildProspectSummaryRecord } from "@/convex/lib/readModelHelpers";
import { buildOutreachProgressSummary } from "@/convex/lib/outreachProgressHelpers";
import {
  compareProspectRowsForSort,
  isInFitScoreRange,
  normalizeProspectListSort,
} from "@/convex/lib/prospectListFeedUtils";
import type { LocalClient } from "./LocalClient";
import type { createAppFixtures } from "./appFixtures";
import { paginateLocalRows } from "./paginationHelpers";

type State = ReturnType<typeof createAppFixtures>;
type ListArgs = FunctionArgs<
  typeof api.prospectSummaries.listWorkspaceProspectSummaries
>;

export function registerProspectListServices(
  client: LocalClient,
  state: State
) {
  const selectRows = (args: Omit<ListArgs, "paginationOpts">) => {
    const needle = args.searchQuery?.trim().toLowerCase();
    return state.prospects
      .map((prospect): Doc<"prospectSummaries"> => {
        const plan = state.plans.get(prospect._id);
        return {
          ...buildProspectSummaryRecord(prospect),
          _id: `${prospect._id}_summary` as Doc<"prospectSummaries">["_id"],
          _creationTime: prospect._creationTime,
          outreachProgress:
            plan && buildOutreachProgressSummary(plan.plan, plan.tasks),
        };
      })
      .filter(
        (row) =>
          row.workspaceId === args.workspaceId &&
          (!args.status || row.status === args.status) &&
          (!args.platform || row.platform === args.platform) &&
          (!args.prospectType || row.prospectType === args.prospectType) &&
          isInFitScoreRange(
            row.sortQualificationScore,
            args.fitScoreMin ?? 0,
            args.fitScoreMax ?? 100
          ) &&
          (args.createdAfterMs === undefined ||
            row.prospectCreatedAt >= args.createdAfterMs) &&
          (args.createdBeforeMs === undefined ||
            row.prospectCreatedAt < args.createdBeforeMs) &&
          (!args.qualifiedOnly || row.qualificationStatus === "qualified") &&
          (args.visibilityMode !== "ready_only" ||
            row.readyQualifiedEnriched) &&
          (args.visibilityMode !== "actionable_only" || row.actionableReady) &&
          (!needle || row.searchText.toLowerCase().includes(needle))
      )
      .sort((left, right) =>
        compareProspectRowsForSort(
          left,
          right,
          normalizeProspectListSort(args.sortBy)
        )
      );
  };
  const list = (args: ListArgs) => {
    const rows = selectRows(args);
    return paginateLocalRows(rows, args.paginationOpts);
  };
  client.register(
    api.prospectSummaries.getWorkspaceProspectStageCountsSnapshot,
    (args) => {
      const rows = selectRows(args);
      return {
        new: rows.filter((row) => row.status === "new").length,
        contacted: rows.filter((row) => row.status === "contacted").length,
        in_progress: rows.filter((row) => row.status === "in_progress").length,
      };
    }
  );
  const listWithOpened = (args: ListArgs) => {
    const result = list(args);
    return {
      ...result,
      page: result.page.map((row) => ({
        ...row,
        opened: state.openedProspectIds.has(row.prospectId),
      })),
    };
  };
  client.register(
    api.prospectListFeed.listStableWorkspaceProspectSummaries,
    listWithOpened
  );
  client.register(api.prospectSummaries.listWorkspaceProspectSummaries, list);
  client.register(api.prospectSearchUnified.searchProspectsUnified, (args) =>
    listWithOpened({
      ...args,
      paginationOpts: {
        ...args.paginationOpts,
        cursor: args.unifiedCursor ?? args.paginationOpts.cursor,
      },
    })
  );

  type ExportArgs = FunctionArgs<
    typeof api.prospectSearchUnified.exportProspectSearchResults
  >;
  const selectExportRows = ({
    statuses,
    ...args
  }: Omit<ExportArgs, "searchQuery"> & { searchQuery?: string }) =>
    statuses.flatMap((status) => selectRows({ ...args, status }));
  const toExportFile = (
    rows: Doc<"prospectSummaries">[],
    fileName: string,
    columns?: ExportArgs["columns"]
  ): ProspectExportFileResult => {
    const prospects = new Map(state.prospects.map((item) => [item._id, item]));
    const lines = rows.map((row) =>
      toProspectExportCsvLine(
        row,
        prospects.get(row.prospectId) ?? null,
        state.workspaces.find((item) => item._id === row.workspaceId)
          ?.useCaseKey,
        columns
      )
    );
    return {
      kind: "file",
      fileName,
      csv: renderProspectExportChunk(lines, { isFirstChunk: true, columns }),
      rowCount: rows.length,
    };
  };
  const exportList = (
    args: Omit<ExportArgs, "searchQuery"> & { searchQuery?: string }
  ) => {
    const workspace = state.workspaces.find(
      (item) => item._id === args.workspaceId
    );
    return toExportFile(
      selectExportRows(args),
      buildProspectExportFileName({
        workspaceName: workspace?.name ?? "",
        stageLabel:
          args.statuses.length === 1
            ? getWorkspaceStageLabel(workspace?.useCaseKey, args.statuses[0])
            : null,
        exportedAtMs: getCurrentUTCTimestamp(),
      }),
      args.columns
    );
  };
  const countExport = (
    args: Omit<ExportArgs, "searchQuery"> & { searchQuery?: string }
  ) => ({ count: selectExportRows(args).length, isPartial: false });
  client.register(api.prospectExports.countProspectExport, countExport);
  client.register(
    api.prospectSearchUnified.countProspectSearchResults,
    countExport
  );
  client.register(api.prospectExports.exportProspects, exportList);
  client.register(
    api.prospectSearchUnified.exportProspectSearchResults,
    exportList
  );
  client.register(api.prospectExports.exportProspect, ({ prospectId }) => {
    const prospect = state.prospects.find((item) => item._id === prospectId);
    if (!prospect) throw new Error("Person not found");
    const row = selectRows({ workspaceId: prospect.workspaceId }).find(
      (item) => item.prospectId === prospectId
    );
    return toExportFile(
      row ? [row] : [],
      buildPersonExportFileName(prospect.displayName ?? "")
    );
  });
  // Demo lists are small, so exports never run in the background here.
  client.register(api.prospectExports.getLatestProspectExport, () => null);
}
