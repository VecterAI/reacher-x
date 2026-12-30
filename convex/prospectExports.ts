/**
 * CSV export of a prospect list (#244).
 *
 * The list is frozen when the user hits export: filters, sort and fit range
 * are resolved once and `createdBeforeMs` is capped at the click time, so
 * people added while it runs go in the next export.
 *
 * Small lists (up to PROSPECT_EXPORT_INLINE_ROWS) come back from
 * `exportProspects` as CSV text and nothing is stored. Bigger lists keep the
 * rows read so far as the first chunk file and continue in background steps,
 * one chunk file per step. The browser joins the chunks on download, then
 * dismisses the export, which deletes the files. Anything left is deleted by
 * the hourly sweep 24h after it finished.
 */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./lib/functionBuilders";
import { requireOwnedWorkspace, requireUser } from "./lib/accessHelpers";
import {
  dismissNotificationsByKey,
  upsertNotificationByKey,
} from "./lib/notificationHelpers";
import { deleteProspectExportWithFiles } from "./lib/prospectExportCleanup";
import {
  buildProspectExportFileName,
  buildPersonExportFileName,
  renderProspectExportChunk,
  toProspectExportCsvLine,
} from "./lib/prospectExportCsv";
import {
  countProspectExportPage,
  renderProspectExportLines,
  scanProspectExportPage,
  type ProspectExportFilters,
  type ProspectExportScanPage,
  type ProspectExportScanPosition,
} from "./lib/prospectExportScan";
import { normalizeProspectListSort } from "./lib/prospectListFeedUtils";
import {
  getProspectSummariesByProspectIds,
  getProspectSummaryOrFallback,
  resolveWorkspaceFitRange,
} from "./prospectSummaries";
import {
  prospectExportColumnValidator,
  prospectExportFiltersValidator,
  prospectListSortValidator,
  prospectPlatformValidator,
  prospectStatusValidator,
  prospectTypeValidator,
  prospectVisibilityModeValidator,
} from "./validators";
import { CSV_MIME_TYPE } from "../shared/lib/csv/csv";
import { normalizeProspectExportColumns } from "../shared/lib/prospectExportColumns";
import {
  formatExportCount,
  getProspectExportToastId,
  PROSPECT_EXPORT_TOAST_COPY,
} from "../shared/lib/prospectExportToast";
import {
  getWorkspaceStageLabel,
  getWorkspaceUseCase,
} from "../shared/lib/workspaceUseCases";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

/** Lists up to this size download straight away with nothing stored. */
export const PROSPECT_EXPORT_INLINE_ROWS = 1_000;
/** Rows per background step and chunk file (about 2 MB of CSV). */
export const PROSPECT_EXPORT_CHUNK_ROWS = 2_000;
/** Hard cap per export; keeps the chunk list and the cost bounded. */
export const MAX_PROSPECT_EXPORT_ROWS = 200_000;
export const PROSPECT_EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
/** A replaced export keeps its files this long, so a download can finish. */
const PROSPECT_EXPORT_REPLACED_GRACE_MS = 10 * 60 * 1000;
/**
 * A step that made no progress for this long crashed without reporting it
 * (steps take seconds).
 */
const PROSPECT_EXPORT_STALL_MS = 15 * 60 * 1000;
/** Small, since each export can hold 100 files. */
const PROSPECT_EXPORT_SWEEP_BATCH = 3;
/** Counting for the export panel stops here and reports "at least". */
const PROSPECT_EXPORT_COUNT_LIMIT = 5_000;
/**
 * Page reads per action call. A filter that matches few rows on a big list
 * would otherwise loop for a long time in one action; the next call (or
 * background step) carries on from the cursor.
 */
const PROSPECT_EXPORT_MAX_PAGES_PER_CALL = 60;
/** Enough of the smallest count pages to reach PROSPECT_EXPORT_COUNT_LIMIT. */
const PROSPECT_EXPORT_MAX_COUNT_PAGES = 100;

const scanPositionValidator = v.object({
  phase: v.number(),
  cursor: v.union(v.string(), v.null()),
});

/** The list on screen; `statuses` holds more than 1 stage for "all tabs". */
export const prospectExportListArgs = {
  workspaceId: v.id("workspaces"),
  statuses: v.array(prospectStatusValidator),
  sortBy: v.optional(prospectListSortValidator),
  visibilityMode: v.optional(prospectVisibilityModeValidator),
  platform: v.optional(prospectPlatformValidator),
  prospectType: v.optional(prospectTypeValidator),
  fitScoreMin: v.optional(v.number()),
  fitScoreMax: v.optional(v.number()),
  createdAfterMs: v.optional(v.number()),
  createdBeforeMs: v.optional(v.number()),
  columns: v.optional(v.array(prospectExportColumnValidator)),
};

export type PreparedProspectExport = {
  userId: Id<"users">;
  filters: ProspectExportFilters;
  fileName: string;
  hasRunningExport: boolean;
};

export type ProspectExportFileResult = {
  kind: "file";
  fileName: string;
  csv: string;
  rowCount: number;
};

/** `isPartial` means there are more people than `count`. */
export type ProspectExportCount = { count: number; isPartial: boolean };

export type ProspectExportStartResult =
  | ProspectExportFileResult
  | { kind: "background"; exportId: Id<"prospectExports"> }
  | { kind: "busy" };

function toCsvBlob(text: string): Blob {
  return new Blob([text], { type: CSV_MIME_TYPE });
}

async function getLatestExportForUser(
  db: QueryCtx["db"],
  workspaceId: Id<"workspaces">,
  userId: Id<"users">
) {
  return await db
    .query("prospectExports")
    .withIndex("by_workspace_and_user", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId)
    )
    .order("desc")
    .first();
}

/** Schedules the next step, and a check that fails the export if it stalls. */
async function scheduleExportStep(
  ctx: MutationCtx,
  exportId: Id<"prospectExports">,
  updatedAt: number
): Promise<void> {
  await ctx.scheduler.runAfter(
    0,
    internal.prospectExports.runProspectExportStepInternal,
    { exportId }
  );
  await ctx.scheduler.runAfter(
    PROSPECT_EXPORT_STALL_MS,
    internal.prospectExports.failProspectExportInternal,
    { exportId, ifUpdatedAt: updatedAt }
  );
}

/** Checks access and freezes the list the user sees right now. */
export const prepareProspectExportInternal = internalQuery({
  args: { ...prospectExportListArgs, nowMs: v.number() },
  handler: async (ctx, args): Promise<PreparedProspectExport> => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    const workspace = await requireOwnedWorkspace(ctx, args.workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Not authorized to view this workspace",
    });
    const statuses = [...new Set(args.statuses)];
    if (statuses.length === 0) {
      throw new Error("Choose at least one stage to export");
    }
    const columns =
      args.columns !== undefined
        ? normalizeProspectExportColumns(args.columns)
        : undefined;
    if (columns && columns.length === 0) {
      throw new Error("Choose at least one column to export");
    }
    const { fitScoreMin, fitScoreMax } = await resolveWorkspaceFitRange({
      db: ctx.db,
      workspaceId: args.workspaceId,
      fitScoreMin: args.fitScoreMin,
      fitScoreMax: args.fitScoreMax,
    });
    const latest = await getLatestExportForUser(
      ctx.db,
      args.workspaceId,
      user._id
    );

    return {
      userId: user._id,
      filters: {
        workspaceId: args.workspaceId,
        statuses,
        sortBy: normalizeProspectListSort(args.sortBy),
        visibilityMode: args.visibilityMode ?? "all",
        platform: args.platform,
        prospectType: args.prospectType,
        fitScoreMin,
        fitScoreMax,
        createdAfterMs: args.createdAfterMs,
        createdBeforeMs: Math.min(
          args.createdBeforeMs ?? args.nowMs,
          args.nowMs
        ),
        columns,
      },
      fileName: buildProspectExportFileName({
        workspaceName: workspace.name,
        stageLabel:
          statuses.length === 1
            ? getWorkspaceStageLabel(workspace.useCaseKey, statuses[0])
            : null,
        exportedAtMs: args.nowMs,
      }),
      hasRunningExport: latest?.status === "running",
    };
  },
});

/** One page of the frozen list as CSV lines. Callers have checked access. */
export const scanProspectExportPageInternal = internalQuery({
  args: {
    filters: prospectExportFiltersValidator,
    position: scanPositionValidator,
  },
  handler: async (ctx, args): Promise<ProspectExportScanPage> => {
    const workspace = await ctx.db.get(args.filters.workspaceId);
    if (!workspace) {
      return { lines: [], next: null };
    }
    return await scanProspectExportPage(
      ctx.db,
      args.filters,
      args.position,
      workspace.useCaseKey
    );
  },
});

/**
 * CSV lines for known people, in the given order. Callers have checked access
 * and pass at most PROSPECT_EXPORT_SCAN_PAGE_SIZE ids, since each one reads
 * its whole prospect doc.
 */
export const getProspectExportLinesInternal = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
    prospectIds: v.array(v.id("prospects")),
    columns: v.optional(v.array(prospectExportColumnValidator)),
  },
  handler: async (ctx, args): Promise<string[]> => {
    const workspace = await ctx.db.get(args.workspaceId);
    if (!workspace) {
      return [];
    }
    const summaries = await getProspectSummariesByProspectIds(ctx.db, args);
    return await renderProspectExportLines(
      ctx.db,
      summaries,
      workspace.useCaseKey,
      args.columns
    );
  },
});

/**
 * Reads pages until at least `targetLines` lines, the end of the list, or the
 * per-call page cap. `next` is null only at the end of the list.
 */
async function collectProspectExportLines(
  ctx: ActionCtx,
  filters: ProspectExportFilters,
  start: ProspectExportScanPosition,
  targetLines: number
): Promise<ProspectExportScanPage> {
  const lines: string[] = [];
  let next: ProspectExportScanPosition | null = start;
  for (
    let pages = 0;
    next &&
    lines.length < targetLines &&
    pages < PROSPECT_EXPORT_MAX_PAGES_PER_CALL;
    pages += 1
  ) {
    const page: ProspectExportScanPage = await ctx.runQuery(
      internal.prospectExports.scanProspectExportPageInternal,
      { filters, position: next }
    );
    lines.push(...page.lines);
    next = page.next;
  }
  return { lines, next };
}

export const countProspectExportPageInternal = internalQuery({
  args: {
    filters: prospectExportFiltersValidator,
    position: scanPositionValidator,
  },
  handler: async (ctx, args) =>
    await countProspectExportPage(ctx.db, args.filters, args.position),
});

/**
 * How many people an export would hold, for the export panel. Uses the same
 * walk as the export and stops early on big lists to stay cheap.
 */
export const countProspectExport = action({
  args: prospectExportListArgs,
  handler: async (ctx, args): Promise<ProspectExportCount> => {
    const { filters }: PreparedProspectExport = await ctx.runQuery(
      internal.prospectExports.prepareProspectExportInternal,
      { ...args, nowMs: getCurrentUTCTimestamp() }
    );
    let count = 0;
    let next: ProspectExportScanPosition | null = { phase: 0, cursor: null };
    for (
      let pages = 0;
      next &&
      count < PROSPECT_EXPORT_COUNT_LIMIT &&
      pages < PROSPECT_EXPORT_MAX_COUNT_PAGES;
      pages += 1
    ) {
      const page: { count: number; next: ProspectExportScanPosition | null } =
        await ctx.runQuery(
          internal.prospectExports.countProspectExportPageInternal,
          { filters, position: next }
        );
      count += page.count;
      next = page.next;
    }
    return { count, isPartial: next !== null };
  },
});

/** Exports 1 person as a CSV with the same columns as a list export. */
export const exportProspect = query({
  args: { prospectId: v.id("prospects") },
  handler: async (ctx, args): Promise<ProspectExportFileResult> => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    const prospect = await ctx.db.get(args.prospectId);
    if (!prospect) {
      throw new Error("Person not found");
    }
    const workspace = await requireOwnedWorkspace(ctx, prospect.workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Not authorized to view this workspace",
    });
    const summary = await getProspectSummaryOrFallback(ctx.db, args.prospectId);
    if (!summary) {
      throw new Error("Person not found");
    }
    const line = toProspectExportCsvLine(
      summary,
      prospect,
      workspace.useCaseKey
    );
    return {
      kind: "file",
      fileName: buildPersonExportFileName(summary.displayName),
      csv: renderProspectExportChunk([line], { isFirstChunk: true }),
      rowCount: 1,
    };
  },
});

/**
 * Exports what the list shows (browse mode). Returns the CSV for small lists;
 * for big ones it starts a background export and returns its id. Search
 * results go through `exportProspectSearchResults`.
 */
export const exportProspects = action({
  args: prospectExportListArgs,
  handler: async (ctx, args): Promise<ProspectExportStartResult> => {
    const prepared: PreparedProspectExport = await ctx.runQuery(
      internal.prospectExports.prepareProspectExportInternal,
      { ...args, nowMs: getCurrentUTCTimestamp() }
    );
    const firstPage = await collectProspectExportLines(
      ctx,
      prepared.filters,
      { phase: 0, cursor: null },
      PROSPECT_EXPORT_INLINE_ROWS
    );
    const firstChunk = renderProspectExportChunk(firstPage.lines, {
      isFirstChunk: true,
      columns: prepared.filters.columns,
    });

    if (!firstPage.next) {
      return {
        kind: "file",
        fileName: prepared.fileName,
        csv: firstChunk,
        rowCount: firstPage.lines.length,
      };
    }
    if (prepared.hasRunningExport) {
      return { kind: "busy" };
    }

    const storageId = await ctx.storage.store(toCsvBlob(firstChunk));
    let exportId: Id<"prospectExports"> | null;
    try {
      exportId = await ctx.runMutation(
        internal.prospectExports.startProspectExportInternal,
        {
          userId: prepared.userId,
          filters: prepared.filters,
          fileName: prepared.fileName,
          firstChunkStorageId: storageId,
          rowCount: firstPage.lines.length,
          next: firstPage.next,
        }
      );
    } catch (error) {
      await ctx.storage.delete(storageId);
      throw error;
    }
    if (!exportId) {
      await ctx.storage.delete(storageId);
      return { kind: "busy" };
    }
    return { kind: "background", exportId };
  },
});

export const startProspectExportInternal = internalMutation({
  args: {
    userId: v.id("users"),
    filters: prospectExportFiltersValidator,
    fileName: v.string(),
    firstChunkStorageId: v.id("_storage"),
    rowCount: v.number(),
    next: scanPositionValidator,
  },
  handler: async (ctx, args): Promise<Id<"prospectExports"> | null> => {
    // The workspace may have started deleting since prepare; its cascade
    // would never see a row inserted now.
    const workspace = await ctx.db.get(args.filters.workspaceId);
    if (!workspace || workspace.deletionWorkflowId) {
      throw new Error("Workspace not found");
    }
    const nowMs = getCurrentUTCTimestamp();
    const previous = await ctx.db
      .query("prospectExports")
      .withIndex("by_workspace_and_user", (q) =>
        q.eq("workspaceId", args.filters.workspaceId).eq("userId", args.userId)
      )
      .order("desc")
      .take(PROSPECT_EXPORT_SWEEP_BATCH);
    // Two clicks can race past the check in prepare; only one may run.
    if (previous.some((job) => job.status === "running")) {
      return null;
    }
    // Only the latest export is offered, so older files are dead weight. A
    // finished one may be downloading right now, so the sweep deletes it later.
    for (const job of previous) {
      if (job.status !== "ready") {
        await deleteProspectExportWithFiles(ctx, job);
      } else if (!job.isReplaced) {
        await ctx.db.patch(job._id, {
          isReplaced: true,
          expiresAt: Math.min(
            job.expiresAt,
            nowMs + PROSPECT_EXPORT_REPLACED_GRACE_MS
          ),
        });
        await dismissNotificationsByKey(ctx, {
          userId: job.userId,
          workspaceId: job.workspaceId,
          notificationKey: getProspectExportToastId(job._id),
        });
      }
    }

    const exportId = await ctx.db.insert("prospectExports", {
      workspaceId: args.filters.workspaceId,
      userId: args.userId,
      filters: args.filters,
      fileName: args.fileName,
      status: "running",
      rowCount: args.rowCount,
      chunkStorageIds: [args.firstChunkStorageId],
      scanPhase: args.next.phase,
      scanCursor: args.next.cursor,
      updatedAt: nowMs,
      // Safety net: the sweep removes a job that never finishes.
      expiresAt: nowMs + PROSPECT_EXPORT_TTL_MS,
    });
    await scheduleExportStep(ctx, exportId, nowMs);
    return exportId;
  },
});

export const getProspectExportInternal = internalQuery({
  args: { exportId: v.id("prospectExports") },
  handler: async (ctx, args) => await ctx.db.get(args.exportId),
});

/** Builds one chunk file, records it, and schedules the next step. */
export const runProspectExportStepInternal = internalAction({
  args: { exportId: v.id("prospectExports") },
  handler: async (ctx, args): Promise<null> => {
    const job: Doc<"prospectExports"> | null = await ctx.runQuery(
      internal.prospectExports.getProspectExportInternal,
      { exportId: args.exportId }
    );
    if (!job || job.status !== "running") {
      return null;
    }

    let storageId: Id<"_storage"> | null = null;
    try {
      const remaining = MAX_PROSPECT_EXPORT_ROWS - job.rowCount;
      const page = await collectProspectExportLines(
        ctx,
        job.filters,
        { phase: job.scanPhase, cursor: job.scanCursor },
        Math.min(PROSPECT_EXPORT_CHUNK_ROWS, remaining)
      );
      const lines = page.lines.slice(0, Math.max(0, remaining));
      const reachedCap =
        job.rowCount + lines.length >= MAX_PROSPECT_EXPORT_ROWS;
      const truncated =
        reachedCap && (page.next !== null || page.lines.length > lines.length);
      storageId =
        lines.length > 0
          ? await ctx.storage.store(
              toCsvBlob(
                renderProspectExportChunk(lines, { isFirstChunk: false })
              )
            )
          : null;
      const recorded: boolean = await ctx.runMutation(
        internal.prospectExports.recordProspectExportChunkInternal,
        {
          exportId: args.exportId,
          startedFrom: job.updatedAt,
          storageId,
          addedRows: lines.length,
          next: reachedCap ? null : page.next,
          truncated,
        }
      );
      // The export was dismissed or deleted while this step ran.
      if (!recorded && storageId) {
        await ctx.storage.delete(storageId);
      }
    } catch (error) {
      await ctx.runMutation(
        internal.prospectExports.failProspectExportInternal,
        {
          exportId: args.exportId,
          ifUpdatedAt: job.updatedAt,
          unrecordedStorageId: storageId ?? undefined,
        }
      );
      throw error;
    }
    return null;
  },
});

export const recordProspectExportChunkInternal = internalMutation({
  args: {
    exportId: v.id("prospectExports"),
    /** `updatedAt` when the step began; a slow step can't add rows twice. */
    startedFrom: v.number(),
    storageId: v.union(v.id("_storage"), v.null()),
    addedRows: v.number(),
    next: v.union(scanPositionValidator, v.null()),
    truncated: v.boolean(),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const job = await ctx.db.get(args.exportId);
    if (job?.status !== "running" || job.updatedAt !== args.startedFrom) {
      return false;
    }

    const nowMs = getCurrentUTCTimestamp();
    const chunkStorageIds = args.storageId
      ? [...job.chunkStorageIds, args.storageId]
      : job.chunkStorageIds;
    const rowCount = job.rowCount + args.addedRows;

    if (!args.next) {
      await ctx.db.patch(job._id, {
        status: "ready",
        rowCount,
        chunkStorageIds,
        truncated: args.truncated || undefined,
        updatedAt: nowMs,
        finishedAt: nowMs,
        expiresAt: nowMs + PROSPECT_EXPORT_TTL_MS,
      });
      const workspace = await ctx.db.get(job.workspaceId);
      const useCase = getWorkspaceUseCase(workspace?.useCaseKey);
      const countText = formatExportCount(rowCount, {
        entitySingular: useCase.entitySingular,
        entityPlural: useCase.entityPlural,
      });
      await upsertNotificationByKey(ctx, {
        userId: job.userId,
        workspaceId: job.workspaceId,
        notificationKey: getProspectExportToastId(job._id),
        exportId: job._id,
        type: "prospect_export_ready",
        title: PROSPECT_EXPORT_TOAST_COPY.ready,
        message: args.truncated
          ? `The first ${countText} (${job.fileName}). Use filters to export the rest.`
          : `${countText} ready to download (${job.fileName}).`,
        actionLabel: PROSPECT_EXPORT_TOAST_COPY.download,
      });
      return true;
    }

    await ctx.db.patch(job._id, {
      rowCount,
      chunkStorageIds,
      scanPhase: args.next.phase,
      scanCursor: args.next.cursor,
      updatedAt: nowMs,
    });
    await scheduleExportStep(ctx, job._id, nowMs);
    return true;
  },
});

/**
 * Marks a running export as failed. The finished chunks and the cursor stay,
 * so a retry carries on from there.
 */
export const failProspectExportInternal = internalMutation({
  args: {
    exportId: v.id("prospectExports"),
    /** Only fail if nothing happened since, such as a retry. */
    ifUpdatedAt: v.optional(v.number()),
    /** A file the failed step stored but may not have recorded. */
    unrecordedStorageId: v.optional(v.id("_storage")),
  },
  handler: async (ctx, args): Promise<null> => {
    const job = await ctx.db.get(args.exportId);
    if (
      args.unrecordedStorageId &&
      !job?.chunkStorageIds.includes(args.unrecordedStorageId)
    ) {
      await ctx.storage.delete(args.unrecordedStorageId);
    }
    if (
      job?.status !== "running" ||
      (args.ifUpdatedAt !== undefined && job.updatedAt !== args.ifUpdatedAt)
    ) {
      return null;
    }
    const nowMs = getCurrentUTCTimestamp();
    await ctx.db.patch(job._id, {
      status: "failed",
      updatedAt: nowMs,
      finishedAt: nowMs,
      expiresAt: nowMs + PROSPECT_EXPORT_TTL_MS,
    });
    await upsertNotificationByKey(ctx, {
      userId: job.userId,
      workspaceId: job.workspaceId,
      notificationKey: getProspectExportToastId(job._id),
      exportId: job._id,
      type: "prospect_export_failed",
      title: PROSPECT_EXPORT_TOAST_COPY.failed,
      message: PROSPECT_EXPORT_TOAST_COPY.stoppedDescription,
      actionLabel: PROSPECT_EXPORT_TOAST_COPY.retry,
    });
    return null;
  },
});

/** Resumes a failed export from its last finished chunk. */
export const retryProspectExport = mutation({
  args: { exportId: v.id("prospectExports") },
  handler: async (ctx, args): Promise<null> => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    const job = await ctx.db.get(args.exportId);
    if (!job || job.userId !== user._id) {
      throw new Error("Export not found");
    }
    await requireOwnedWorkspace(ctx, job.workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Not authorized to view this workspace",
    });
    if (job.status !== "failed") {
      return null;
    }
    const nowMs = getCurrentUTCTimestamp();
    await ctx.db.patch(job._id, {
      status: "running",
      updatedAt: nowMs,
      finishedAt: undefined,
      expiresAt: nowMs + PROSPECT_EXPORT_TTL_MS,
    });
    await dismissNotificationsByKey(ctx, {
      userId: job.userId,
      workspaceId: job.workspaceId,
      notificationKey: getProspectExportToastId(job._id),
    });
    await scheduleExportStep(ctx, job._id, nowMs);
    return null;
  },
});

/**
 * The caller's latest background export in this workspace, for the progress
 * toast. Ready exports carry one signed URL per chunk, in file order.
 */
export const getLatestProspectExport = query({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    await requireOwnedWorkspace(ctx, args.workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Not authorized to view this workspace",
    });
    const job = await getLatestExportForUser(
      ctx.db,
      args.workspaceId,
      user._id
    );
    if (!job || job.isReplaced) {
      return null;
    }

    const chunkUrls =
      job.status === "ready"
        ? await Promise.all(
            job.chunkStorageIds.map((storageId) =>
              ctx.storage.getUrl(storageId)
            )
          )
        : [];
    const downloadUrls = chunkUrls.filter((url): url is string => url !== null);
    // A missing chunk would give a broken file; offer nothing instead.
    if (downloadUrls.length !== chunkUrls.length) {
      return null;
    }

    return {
      exportId: job._id,
      status: job.status,
      fileName: job.fileName,
      rowCount: job.rowCount,
      truncated: job.truncated === true,
      downloadUrls,
    };
  },
});

/**
 * Signed download URLs for a finished background export, used when
 * downloading from the Notifications inbox.
 */
export const getProspectExportDownload = query({
  args: { exportId: v.id("prospectExports") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    const job = await ctx.db.get(args.exportId);
    if (!job || job.userId !== user._id) {
      return null;
    }
    await requireOwnedWorkspace(ctx, job.workspaceId, {
      user,
      notFoundMessage: "Workspace not found",
      notAuthorizedMessage: "Not authorized to view this workspace",
    });
    if (job.status !== "ready" || job.isReplaced) {
      return null;
    }

    const chunkUrls = await Promise.all(
      job.chunkStorageIds.map((storageId) => ctx.storage.getUrl(storageId))
    );
    const downloadUrls = chunkUrls.filter((url): url is string => url !== null);
    if (downloadUrls.length !== chunkUrls.length) {
      return null;
    }

    return {
      exportId: job._id,
      fileName: job.fileName,
      rowCount: job.rowCount,
      downloadUrls,
    };
  },
});

/**
 * Removes an export and its files: after the browser saved the file, when the
 * user dismisses a failed one, or to cancel a running one (its next step sees
 * the row is gone and stops).
 */
export const dismissProspectExport = mutation({
  args: { exportId: v.id("prospectExports") },
  handler: async (ctx, args): Promise<null> => {
    const user = await requireUser(ctx, { notFoundMessage: "User not found" });
    const job = await ctx.db.get(args.exportId);
    if (job && job.userId === user._id) {
      await deleteProspectExportWithFiles(ctx, job);
    }
    return null;
  },
});

/** Hourly sweep of exports past `expiresAt`; reschedules while a batch is full. */
export const deleteExpiredProspectExportsInternal = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const expired = await ctx.db
      .query("prospectExports")
      .withIndex("by_expires_at", (q) =>
        q.lt("expiresAt", getCurrentUTCTimestamp())
      )
      .take(PROSPECT_EXPORT_SWEEP_BATCH);
    for (const job of expired) {
      await deleteProspectExportWithFiles(ctx, job);
    }
    if (expired.length === PROSPECT_EXPORT_SWEEP_BATCH) {
      await ctx.scheduler.runAfter(
        0,
        internal.prospectExports.deleteExpiredProspectExportsInternal,
        {}
      );
    }
    return null;
  },
});
