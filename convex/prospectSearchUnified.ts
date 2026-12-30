"use node";

import { paginationOptsValidator } from "convex/server";
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import {
  getAgentMemoryRag,
  getWorkspaceNamespace,
} from "./agents/outreach/rag";
import { action } from "./lib/functionBuilders";
import { renderProspectExportChunk } from "./lib/prospectExportCsv";
import { PROSPECT_EXPORT_SCAN_PAGE_SIZE } from "./lib/prospectExportScan";
import { mergeTierOrderedProspectIds } from "./lib/prospectSearchMerge";
import { logRagSearch } from "./lib/ragSearchHelpers";
import {
  prospectExportListArgs,
  type PreparedProspectExport,
  type ProspectExportCount,
  type ProspectExportFileResult,
} from "./prospectExports";
import type { OpenedProspectSummary } from "./prospectListFeed";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";
import {
  prospectPlatformValidator,
  prospectStatusValidator,
  prospectTypeValidator,
  prospectVisibilityModeValidator,
} from "./validators";

const CURSOR_PREFIX = "psu1:";
const SEMANTIC_RAG_LIMIT = 120;
const FT_PAGE_BUFFER = 40;
const VECTOR_THRESHOLD = 0.32;
const SEARCH_EXPORT_PAGE_SIZE = 200;
/** Search tops out near 1,100 people (1,024 full-text plus semantic matches). */
const SEARCH_EXPORT_MAX_PAGES = 10;

type UnifiedCursorV1 = {
  v: 1;
  q: string;
  ftCursor: string | null;
  sem: string[];
  pen: string[];
  del: string[];
  ftDone: boolean;
};

function encodeUnifiedCursor(state: UnifiedCursorV1): string {
  return `${CURSOR_PREFIX}${Buffer.from(JSON.stringify(state), "utf8").toString("base64url")}`;
}

function decodeUnifiedCursor(raw: string | undefined): UnifiedCursorV1 | null {
  if (!raw?.startsWith(CURSOR_PREFIX)) {
    return null;
  }
  try {
    const json = Buffer.from(
      raw.slice(CURSOR_PREFIX.length),
      "base64url"
    ).toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const p = parsed as Record<string, unknown>;
    const stringIdList = (x: unknown) =>
      Array.isArray(x) && x.every((id) => typeof id === "string");
    if (
      p.v !== 1 ||
      typeof p.q !== "string" ||
      (p.ftCursor !== null && typeof p.ftCursor !== "string") ||
      typeof p.ftDone !== "boolean" ||
      !stringIdList(p.sem) ||
      !stringIdList(p.pen) ||
      !stringIdList(p.del)
    ) {
      return null;
    }
    return p as UnifiedCursorV1;
  } catch {
    return null;
  }
}

type UnifiedSearchResult = {
  page: OpenedProspectSummary[];
  isDone: boolean;
  continueCursor: string;
};

type UnifiedSearchIdsPage = {
  prospectIds: Id<"prospects">[];
  isDone: boolean;
  continueCursor: string;
};

const searchFilterArgs = {
  workspaceId: v.id("workspaces"),
  status: prospectStatusValidator,
  platform: v.optional(prospectPlatformValidator),
  prospectType: v.optional(prospectTypeValidator),
  fitScoreMin: v.optional(v.number()),
  fitScoreMax: v.optional(v.number()),
  createdAfterMs: v.optional(v.number()),
  createdBeforeMs: v.optional(v.number()),
  visibilityMode: v.optional(prospectVisibilityModeValidator),
  searchQuery: v.string(),
};

/**
 * One page of matching people, best first. The order does not depend on
 * `numItems`, so the list and its export agree. Callers have checked access.
 */
async function searchUnifiedProspectIds(
  ctx: ActionCtx,
  args: ObjectType<typeof searchFilterArgs>,
  {
    numItems,
    cursor,
    requireSemantic = false,
  }: {
    numItems: number;
    cursor: string | undefined;
    /** Fail when semantic search is down, instead of matching text only. */
    requireSemantic?: boolean;
  }
): Promise<UnifiedSearchIdsPage> {
  const q = args.searchQuery.trim();
  if (!q) {
    throw new Error("searchQuery is required");
  }

  const prev = decodeUnifiedCursor(cursor);

  if (prev && prev.q !== q) {
    throw new Error("Search query changed; clear cursor");
  }

  let semanticOrderedIds: Id<"prospects">[] =
    (prev?.sem.map((s) => s as Id<"prospects">) as Id<"prospects">[]) ?? [];
  let ftCursor: string | null = prev?.ftCursor ?? null;
  const pending: string[] = prev?.pen ? [...prev.pen] : [];
  const pendingSet = new Set<string>(pending);
  const delivered = new Set<string>(prev?.del ?? []);
  let ftDone = prev?.ftDone ?? false;

  if (!prev) {
    const searchStartedAt = getCurrentUTCTimestamp();
    try {
      const rag = await getAgentMemoryRag().search(ctx, {
        namespace: getWorkspaceNamespace(
          String(args.workspaceId),
          "prospect_search"
        ),
        query: q,
        limit: SEMANTIC_RAG_LIMIT,
        vectorScoreThreshold: VECTOR_THRESHOLD,
      });
      logRagSearch({
        caller: "prospect_search_unified",
        workspaceId: String(args.workspaceId),
        namespace: "prospect_search",
        limit: SEMANTIC_RAG_LIMIT,
        resultCount: rag.entries.length,
        durationMs: getCurrentUTCTimestamp() - searchStartedAt,
        outcome: "success",
      });

      const seen = new Set<string>();
      const candidateIds: Id<"prospects">[] = [];
      for (const entry of rag.entries) {
        let pid = entry.metadata?.prospectId;
        if (
          typeof pid !== "string" &&
          entry.key?.startsWith("prospect-search:")
        ) {
          pid = entry.key.slice("prospect-search:".length);
        }
        if (typeof pid === "string" && pid.length > 0 && !seen.has(pid)) {
          seen.add(pid);
          candidateIds.push(pid as Id<"prospects">);
        }
      }

      if (candidateIds.length > 0) {
        const filteredRows = (await ctx.runQuery(
          internal.prospectSummaries
            .getFilteredProspectSummariesByProspectIdsInternal,
          {
            workspaceId: args.workspaceId,
            prospectIds: candidateIds,
            status: args.status,
            platform: args.platform,
            prospectType: args.prospectType,
            fitScoreMin: args.fitScoreMin,
            fitScoreMax: args.fitScoreMax,
            createdAfterMs: args.createdAfterMs,
            createdBeforeMs: args.createdBeforeMs,
            visibilityMode: args.visibilityMode,
          }
        )) as Doc<"prospectSummaries">[];

        semanticOrderedIds = filteredRows.map(
          (row: Doc<"prospectSummaries">) => row.prospectId
        );
      } else {
        semanticOrderedIds = [];
      }
    } catch (error) {
      logRagSearch({
        caller: "prospect_search_unified",
        workspaceId: String(args.workspaceId),
        namespace: "prospect_search",
        limit: SEMANTIC_RAG_LIMIT,
        resultCount: 0,
        durationMs: getCurrentUTCTimestamp() - searchStartedAt,
        outcome: "error",
      });
      if (requireSemantic) {
        throw error;
      }
      semanticOrderedIds = [];
    }
  }

  const pushMerged = (ftPage: Doc<"prospectSummaries">[]) => {
    const merged = mergeTierOrderedProspectIds(ftPage, semanticOrderedIds);
    for (const id of merged) {
      const sid = String(id);
      if (!delivered.has(sid) && !pendingSet.has(sid)) {
        pendingSet.add(sid);
        pending.push(sid);
      }
    }
  };

  let guard = 0;
  while (pending.length < numItems && !ftDone && guard < 25) {
    guard += 1;
    const ftRes = (await ctx.runQuery(
      api.prospectSummaries.listWorkspaceProspectSummaries,
      {
        workspaceId: args.workspaceId,
        status: args.status,
        platform: args.platform,
        prospectType: args.prospectType,
        fitScoreMin: args.fitScoreMin,
        fitScoreMax: args.fitScoreMax,
        createdAfterMs: args.createdAfterMs,
        createdBeforeMs: args.createdBeforeMs,
        visibilityMode: args.visibilityMode,
        searchQuery: q,
        paginationOpts: {
          cursor: ftCursor,
          numItems: FT_PAGE_BUFFER,
        },
      }
    )) as {
      page: Doc<"prospectSummaries">[];
      isDone: boolean;
      continueCursor: string;
    };

    pushMerged(ftRes.page);
    ftCursor = ftRes.continueCursor || null;
    ftDone = ftRes.isDone;
    if (ftRes.page.length === 0 && ftRes.isDone) {
      break;
    }
  }

  const pageIds: Id<"prospects">[] = [];
  while (pageIds.length < numItems && pending.length > 0) {
    const next = pending.shift()!;
    pendingSet.delete(next);
    if (!delivered.has(next)) {
      delivered.add(next);
      pageIds.push(next as Id<"prospects">);
    }
  }

  const isDone = ftDone && pending.length === 0;
  const continueCursor = isDone
    ? ""
    : encodeUnifiedCursor({
        v: 1,
        q,
        ftCursor,
        sem: semanticOrderedIds.map(String),
        pen: pending,
        del: [...delivered],
        ftDone,
      });

  return { prospectIds: pageIds, isDone, continueCursor };
}

export const searchProspectsUnified = action({
  args: {
    ...searchFilterArgs,
    paginationOpts: paginationOptsValidator,
    unifiedCursor: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<UnifiedSearchResult> => {
    await ctx.runQuery(
      internal.prospectSummaries.validateWorkspaceProspectAccessInternal,
      { workspaceId: args.workspaceId }
    );
    const { prospectIds, isDone, continueCursor } =
      await searchUnifiedProspectIds(ctx, args, {
        numItems: args.paginationOpts.numItems,
        cursor: args.unifiedCursor,
      });

    const rows: OpenedProspectSummary[] =
      prospectIds.length === 0
        ? []
        : await ctx.runQuery(
            internal.prospectListFeed.getOpenedProspectSummariesInternal,
            { workspaceId: args.workspaceId, prospectIds }
          );
    const byId = new Map(rows.map((r) => [String(r.prospectId), r]));
    const page = prospectIds
      .map((id) => byId.get(String(id)))
      .filter((x): x is OpenedProspectSummary => x !== undefined);

    return { page, isDone, continueCursor };
  },
});

const searchExportArgs = { ...prospectExportListArgs, searchQuery: v.string() };

/** Checks access, then finds every search result, stage by stage. */
async function collectSearchExport(
  ctx: ActionCtx,
  { searchQuery, ...listArgs }: ObjectType<typeof searchExportArgs>
): Promise<{
  prepared: PreparedProspectExport;
  prospectIds: Id<"prospects">[];
}> {
  const prepared: PreparedProspectExport = await ctx.runQuery(
    internal.prospectExports.prepareProspectExportInternal,
    { ...listArgs, nowMs: getCurrentUTCTimestamp() }
  );
  // A set, because someone can change stage between 2 passes.
  const prospectIds = new Set<Id<"prospects">>();
  for (const status of prepared.filters.statuses) {
    let cursor: string | undefined;
    let isDone = false;
    for (let page = 0; page < SEARCH_EXPORT_MAX_PAGES && !isDone; page += 1) {
      const result = await searchUnifiedProspectIds(
        ctx,
        { ...prepared.filters, status, searchQuery },
        { numItems: SEARCH_EXPORT_PAGE_SIZE, cursor, requireSemantic: true }
      );
      for (const id of result.prospectIds) prospectIds.add(id);
      isDone = result.isDone;
      cursor = result.continueCursor;
    }
    // Never hand out a short file as if it were complete.
    if (!isDone) {
      throw new Error("This search has too many results to export");
    }
  }
  return { prepared, prospectIds: [...prospectIds] };
}

/** How many people a search export would hold, for the export panel. */
export const countProspectSearchResults = action({
  args: searchExportArgs,
  handler: async (ctx, args): Promise<ProspectExportCount> => {
    const { prospectIds } = await collectSearchExport(ctx, args);
    return { count: prospectIds.length, isPartial: false };
  },
});

/**
 * Exports every search result as CSV (#244), in the order the list shows
 * them. Search is bounded, so the file always comes back directly.
 */
export const exportProspectSearchResults = action({
  args: searchExportArgs,
  handler: async (ctx, args): Promise<ProspectExportFileResult> => {
    const { prepared, prospectIds } = await collectSearchExport(ctx, args);
    const lines: string[] = [];
    for (
      let start = 0;
      start < prospectIds.length;
      start += PROSPECT_EXPORT_SCAN_PAGE_SIZE
    ) {
      const batch: string[] = await ctx.runQuery(
        internal.prospectExports.getProspectExportLinesInternal,
        {
          workspaceId: prepared.filters.workspaceId,
          prospectIds: prospectIds.slice(
            start,
            start + PROSPECT_EXPORT_SCAN_PAGE_SIZE
          ),
          columns: prepared.filters.columns,
        }
      );
      lines.push(...batch);
    }

    return {
      kind: "file",
      fileName: prepared.fileName,
      csv: renderProspectExportChunk(lines, {
        isFirstChunk: true,
        columns: prepared.filters.columns,
      }),
      rowCount: lines.length,
    };
  },
});
