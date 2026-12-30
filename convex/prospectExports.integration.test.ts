/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { buildProspectSummaryRecord } from "./lib/readModelHelpers";
import { PROSPECT_EXPORT_INLINE_ROWS } from "./prospectExports";
import schema from "./schema";

const semanticSearch = vi.hoisted(() => ({
  run: null as null | (() => Promise<void>),
}));
vi.mock("./agents/outreach/rag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agents/outreach/rag")>()),
  getAgentMemoryRag: () => ({
    search: async () => {
      await semanticSearch.run?.();
      return { entries: [] };
    },
  }),
}));

const modules = import.meta.glob("./**/*.ts");

type SeedPerson = {
  name: string;
  score?: number;
  status?: Doc<"prospects">["status"];
  prospectType?: Doc<"prospects">["prospectType"];
  email?: string;
  phone?: string;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  semanticSearch.run = null;
  vi.useRealTimers();
});

async function seedWorkspace(people: SeedPerson[]) {
  const t = convexTest(schema, modules);
  const workspaceId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "export-owner",
      email: "owner@example.com",
    });
    await ctx.db.insert("users", {
      workosUserId: "export-stranger",
      email: "stranger@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Acme Studio",
      description: "Export test",
      isDefault: true,
      updatedAt: 1,
    });
    for (const [index, person] of people.entries()) {
      const prospectId = await ctx.db.insert("prospects", {
        workspaceId,
        userId,
        platform: "linkedin",
        origin: "workspace_discovery",
        externalId: `export-${index}`,
        data: {},
        status: person.status ?? "new",
        displayName: person.name,
        prospectType: person.prospectType,
        qualificationScore: person.score ?? 90,
        email: person.email,
        phone: person.phone,
        updatedAt: index,
      });
      const prospect = (await ctx.db.get(prospectId))!;
      await ctx.db.insert(
        "prospectSummaries",
        buildProspectSummaryRecord(prospect)
      );
    }
    return workspaceId;
  });
  // Exports skip people created at or after the click. convex-test bumps
  // creation times past the frozen clock, so click well after seeding.
  vi.advanceTimersByTime(60_000);
  return {
    t,
    workspaceId,
    owner: t.withIdentity({ subject: "export-owner" }),
    stranger: t.withIdentity({ subject: "export-stranger" }),
  };
}

/**
 * Runs scheduled steps as they come due. Running every timer at once would
 * jump the clock to the stall check before the steps get to finish.
 */
async function runBackgroundSteps(
  t: Awaited<ReturnType<typeof seedWorkspace>>["t"]
) {
  for (let step = 0; step < 10; step += 1) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

function dataLines(csv: string): string[] {
  return csv
    .split("\r\n")
    .filter((line) => line.length > 0)
    .slice(1);
}

test("small lists come back as CSV with contact details and nothing stored", async () => {
  const { t, owner, workspaceId } = await seedWorkspace([
    { name: "Ada", score: 95, email: "ada@example.com", phone: "+1-555-0100" },
    { name: "=Bob", score: 80 },
    { name: "Low fit", score: 40 },
    { name: "Archived", status: "archived" },
  ]);

  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
  });

  expect(result.kind).toBe("file");
  if (result.kind !== "file") return;
  expect(result.fileName).toMatch(/^acme-studio-new-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(result.rowCount).toBe(2);
  expect(result.csv.startsWith("\uFEFFName,Title,Location,")).toBe(true);
  const [ada, bob] = dataLines(result.csv);
  expect(ada).toContain("Ada,");
  expect(ada).toContain("LinkedIn");
  expect(ada.endsWith(",ada@example.com,+1 555 0100")).toBe(true);
  // Formula-looking names are neutralized for spreadsheets.
  expect(bob.startsWith("'=Bob,")).toBe(true);

  const stored = await t.run(async (ctx) => ({
    exports: await ctx.db.query("prospectExports").collect(),
    files: await ctx.db.system.query("_storage").collect(),
  }));
  expect(stored).toEqual({ exports: [], files: [] });
});

test("type sorts list individuals, then organizations, then unknown", async () => {
  const { owner, workspaceId } = await seedWorkspace([
    { name: "Org", prospectType: "organization", score: 99 },
    { name: "Unknown", score: 98 },
    { name: "Person low", prospectType: "individual", score: 75 },
    { name: "Person high", prospectType: "individual", score: 90 },
  ]);

  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
    sortBy: "individuals_first",
  });

  if (result.kind !== "file") throw new Error("expected a file");
  expect(dataLines(result.csv).map((line) => line.split(",")[0])).toEqual([
    "Person high",
    "Person low",
    "Org",
    "Unknown",
  ]);
});

test("big lists finish in the background as chunk files that join into one CSV", async () => {
  const total = PROSPECT_EXPORT_INLINE_ROWS + 50;
  const { t, owner, workspaceId } = await seedWorkspace(
    Array.from({ length: total }, (_, index) => ({ name: `Person ${index}` }))
  );

  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
  });
  expect(result.kind).toBe("background");

  await runBackgroundSteps(t);

  const latest = await owner.query(
    api.prospectExports.getLatestProspectExport,
    {
      workspaceId,
    }
  );
  expect(latest).toMatchObject({
    status: "ready",
    rowCount: total,
    truncated: false,
  });
  expect(latest?.downloadUrls).toHaveLength(2);

  const csv = await t.run(async (ctx) => {
    const job = (await ctx.db.query("prospectExports").first())!;
    const parts = await Promise.all(
      job.chunkStorageIds.map(async (id) => (await ctx.storage.get(id))!.text())
    );
    return parts.join("");
  });
  expect(csv.match(/Name,Title,/g)).toHaveLength(1);
  expect(new Set(dataLines(csv)).size).toBe(total);

  await owner.mutation(api.prospectExports.dismissProspectExport, {
    exportId: latest!.exportId,
  });
  const left = await t.run(async (ctx) => ({
    exports: await ctx.db.query("prospectExports").collect(),
    files: await ctx.db.system.query("_storage").collect(),
  }));
  expect(left).toEqual({ exports: [], files: [] });
});

test("cancelling a running export stops it and leaves no files", async () => {
  const { t, owner, workspaceId } = await seedWorkspace(
    Array.from({ length: PROSPECT_EXPORT_INLINE_ROWS + 10 }, (_, index) => ({
      name: `Person ${index}`,
    }))
  );
  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
  });
  if (result.kind !== "background") throw new Error("expected background");

  await owner.mutation(api.prospectExports.dismissProspectExport, {
    exportId: result.exportId,
  });
  await runBackgroundSteps(t);

  const files = await t.run((ctx) => ctx.db.system.query("_storage").collect());
  expect(files).toEqual([]);
  expect(
    await owner.query(api.prospectExports.getLatestProspectExport, {
      workspaceId,
    })
  ).toBeNull();
});

test("the sweep deletes expired exports and their files", async () => {
  const { t, workspaceId } = await seedWorkspace([]);
  await t.run(async (ctx) => {
    const userId = (await ctx.db.query("users").first())!._id;
    const storageId: Id<"_storage"> = await ctx.storage.store(
      new Blob(["Name\r\n"])
    );
    await ctx.db.insert("prospectExports", {
      workspaceId,
      userId,
      filters: {
        workspaceId,
        statuses: ["new"],
        sortBy: "best_fit_first",
        visibilityMode: "all",
        fitScoreMin: 70,
        fitScoreMax: 100,
        createdBeforeMs: Date.now(),
      },
      fileName: "old.csv",
      status: "ready",
      rowCount: 0,
      chunkStorageIds: [storageId],
      scanPhase: 0,
      scanCursor: null,
      updatedAt: Date.now(),
      expiresAt: Date.now() - 1,
    });
  });

  await t.mutation(
    internal.prospectExports.deleteExpiredProspectExportsInternal,
    {}
  );

  const left = await t.run(async (ctx) => ({
    exports: await ctx.db.query("prospectExports").collect(),
    files: await ctx.db.system.query("_storage").collect(),
  }));
  expect(left).toEqual({ exports: [], files: [] });
});

test("only the workspace owner can export", async () => {
  const { stranger, workspaceId } = await seedWorkspace([{ name: "Ada" }]);
  await expect(
    stranger.action(api.prospectExports.exportProspects, {
      workspaceId,
      statuses: ["new"],
    })
  ).rejects.toThrow("Not authorized to view this workspace");
});

test("search exports hold every match, in the order the list shows them", async () => {
  // More than one export page, so the cursor handoff is covered too.
  const matching = 230;
  const { t, owner, workspaceId } = await seedWorkspace([
    ...Array.from({ length: matching }, (_, index) => ({
      name: `Designer ${index}`,
      email: `designer${index}@example.com`,
    })),
    { name: "Plumber" },
    { name: "Designer archived", status: "archived" as const },
    { name: "Designer low fit", score: 40 },
  ]);
  const search = { workspaceId, searchQuery: "Designer" };

  const result = await owner.action(
    api.prospectSearchUnified.exportProspectSearchResults,
    { ...search, statuses: ["new"] }
  );

  expect(result.rowCount).toBe(matching);
  const names = dataLines(result.csv).map((line) => line.split(",")[0]);
  expect(new Set(names).size).toBe(matching);
  expect(names.every((name) => /^Designer \d+$/.test(name))).toBe(true);
  expect(result.csv).toContain("designer7@example.com");

  const firstListPage = await owner.action(
    api.prospectSearchUnified.searchProspectsUnified,
    { ...search, status: "new", paginationOpts: { numItems: 10, cursor: null } }
  );
  expect(names.slice(0, 10)).toEqual(
    firstListPage.page.map((row) => row.displayName)
  );

  const files = await t.run(
    async (ctx) => await ctx.db.system.query("_storage").collect()
  );
  expect(files).toEqual([]);
});

test("search exports reject people who don't own the workspace", async () => {
  const { t, stranger, workspaceId } = await seedWorkspace([{ name: "Ada" }]);
  const search = {
    workspaceId,
    statuses: ["new" as const],
    searchQuery: "Ada",
  };

  await expect(
    stranger.action(
      api.prospectSearchUnified.exportProspectSearchResults,
      search
    )
  ).rejects.toThrow("Not authorized to view this workspace");
  await expect(
    t.action(api.prospectSearchUnified.exportProspectSearchResults, search)
  ).rejects.toThrow("Not authenticated");
});

test("a search export fails instead of leaving out semantic matches", async () => {
  const { owner, workspaceId } = await seedWorkspace([{ name: "Ada" }]);
  semanticSearch.run = async () => {
    throw new Error("Search is down");
  };
  const search = { workspaceId, searchQuery: "Ada" };

  for (const run of [
    api.prospectSearchUnified.exportProspectSearchResults,
    api.prospectSearchUnified.countProspectSearchResults,
  ]) {
    await expect(
      owner.action(run, { ...search, statuses: ["new"] })
    ).rejects.toThrow("Search is down");
  }
  // The list itself still falls back to text matches.
  const list = await owner.action(
    api.prospectSearchUnified.searchProspectsUnified,
    { ...search, status: "new", paginationOpts: { numItems: 10, cursor: null } }
  );
  expect(list.page).toHaveLength(1);
});

test("someone who changes stage during a search export comes once", async () => {
  const { t, owner, workspaceId } = await seedWorkspace([{ name: "Ada" }]);
  let passes = 0;
  semanticSearch.run = async () => {
    passes += 1;
    if (passes !== 2) return;
    await t.run(async (ctx) => {
      const summary = (await ctx.db.query("prospectSummaries").first())!;
      await ctx.db.patch(summary._id, { status: "contacted" });
    });
  };

  const result = await owner.action(
    api.prospectSearchUnified.exportProspectSearchResults,
    { workspaceId, searchQuery: "Ada", statuses: ["new", "contacted"] }
  );
  expect(passes).toBe(2);
  expect(result.rowCount).toBe(1);
});

test("all tabs export stage by stage, and the count matches the file", async () => {
  const { owner, workspaceId } = await seedWorkspace([
    { name: "Talking", status: "in_progress" },
    { name: "Fresh low", score: 75 },
    { name: "Fresh high", score: 95 },
    { name: "Messaged", status: "contacted", score: 99 },
    { name: "Archived", status: "archived" },
  ]);
  const list = {
    workspaceId,
    statuses: ["new" as const, "contacted" as const, "in_progress" as const],
  };

  const result = await owner.action(api.prospectExports.exportProspects, list);
  if (result.kind !== "file") throw new Error("expected a file");
  expect(dataLines(result.csv).map((line) => line.split(",")[0])).toEqual([
    "Fresh high",
    "Fresh low",
    "Messaged",
    "Talking",
  ]);
  expect(result.fileName).toMatch(/^acme-studio-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(
    await owner.action(api.prospectExports.countProspectExport, list)
  ).toEqual({ count: 4, isPartial: false });

  const search = { ...list, searchQuery: "Fresh" };
  expect(
    await owner.action(
      api.prospectSearchUnified.countProspectSearchResults,
      search
    )
  ).toEqual({ count: 2, isPartial: false });
});

test("a new export replaces the finished one, whose files go shortly after", async () => {
  const { t, owner, workspaceId } = await seedWorkspace(
    Array.from({ length: PROSPECT_EXPORT_INLINE_ROWS + 10 }, (_, index) => ({
      name: `Person ${index}`,
    }))
  );
  for (let run = 0; run < 2; run += 1) {
    const result = await owner.action(api.prospectExports.exportProspects, {
      workspaceId,
      statuses: ["new"],
    });
    expect(result.kind).toBe("background");
    await runBackgroundSteps(t);
  }

  const countStored = () =>
    t.run(async (ctx) => ({
      exports: (await ctx.db.query("prospectExports").collect()).length,
      files: (await ctx.db.system.query("_storage").collect()).length,
    }));
  const getLatest = () =>
    owner.query(api.prospectExports.getLatestProspectExport, { workspaceId });
  // A download of the first one may still be running.
  expect(await countStored()).toEqual({ exports: 2, files: 4 });

  const latest = await getLatest();
  await owner.mutation(api.prospectExports.dismissProspectExport, {
    exportId: latest!.exportId,
  });
  // The replaced one is never offered again.
  expect(await getLatest()).toBeNull();

  vi.advanceTimersByTime(11 * 60 * 1000);
  await t.mutation(
    internal.prospectExports.deleteExpiredProspectExportsInternal,
    {}
  );
  expect(await countStored()).toEqual({ exports: 0, files: 0 });
});

test("1 person exports with the same columns, for the owner only", async () => {
  const { t, owner, stranger } = await seedWorkspace([
    { name: "José Núñez", email: "jose@example.com" },
  ]);
  const prospectId = await t.run(
    async (ctx) => (await ctx.db.query("prospects").first())!._id
  );

  const file = await owner.query(api.prospectExports.exportProspect, {
    prospectId,
  });
  expect(file.fileName).toBe("josé-núñez.csv");
  expect(dataLines(file.csv)).toHaveLength(1);
  expect(file.csv).toContain("jose@example.com");

  await expect(
    stranger.query(api.prospectExports.exportProspect, { prospectId })
  ).rejects.toThrow("Not authorized to view this workspace");
});

test("a stalled export fails, and a retry carries on to a complete file", async () => {
  const total = PROSPECT_EXPORT_INLINE_ROWS + 50;
  const { t, owner, workspaceId } = await seedWorkspace(
    Array.from({ length: total }, (_, index) => ({ name: `Person ${index}` }))
  );
  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
  });
  if (result.kind !== "background") throw new Error("expected background");
  const { exportId } = result;
  const job = (await t.run((ctx) => ctx.db.get(exportId)))!;

  // A check from an older step leaves a live export alone.
  await t.mutation(internal.prospectExports.failProspectExportInternal, {
    exportId,
    ifUpdatedAt: job.updatedAt - 1,
  });
  expect((await t.run((ctx) => ctx.db.get(exportId)))?.status).toBe("running");

  await t.mutation(internal.prospectExports.failProspectExportInternal, {
    exportId,
    ifUpdatedAt: job.updatedAt,
  });
  expect(
    await owner.query(api.prospectExports.getLatestProspectExport, {
      workspaceId,
    })
  ).toMatchObject({ status: "failed", downloadUrls: [] });

  vi.advanceTimersByTime(1000);
  await owner.mutation(api.prospectExports.retryProspectExport, { exportId });
  // The stalled step comes back late; its rows must not be added twice.
  expect(
    await t.mutation(
      internal.prospectExports.recordProspectExportChunkInternal,
      {
        exportId,
        startedFrom: job.updatedAt,
        storageId: null,
        addedRows: 50,
        next: null,
        truncated: false,
      }
    )
  ).toBe(false);
  await runBackgroundSteps(t);
  expect(
    await owner.query(api.prospectExports.getLatestProspectExport, {
      workspaceId,
    })
  ).toMatchObject({ status: "ready", rowCount: total });

  // The checks left over from finished steps change nothing.
  vi.advanceTimersByTime(60 * 60 * 1000);
  await t.finishInProgressScheduledFunctions();
  expect((await t.run((ctx) => ctx.db.get(exportId)))?.status).toBe("ready");
});

test("selected columns filter CSV header and rows and reject empty lists", async () => {
  const { owner, workspaceId } = await seedWorkspace([
    { name: "Ada", score: 95, email: "ada@example.com", phone: "+1-555-0100" },
  ]);
  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
    columns: ["fitScore", "name"],
  });
  if (result.kind !== "file") throw new Error("expected file");
  const lines = result.csv
    .replace(/^\uFEFF/, "")
    .split("\r\n")
    .filter((line) => line.length > 0);
  // Ordered canonically regardless of input order, with contact fields omitted.
  expect(lines).toEqual(["Name,Fit score", "Ada,95"]);

  await expect(
    owner.action(api.prospectExports.exportProspects, {
      workspaceId,
      statuses: ["new"],
      columns: [],
    })
  ).rejects.toThrow("Choose at least one column to export");
});

test("background exports notify on ready and failed, and clear on retry or dismiss", async () => {
  const total = PROSPECT_EXPORT_INLINE_ROWS + 50;
  const { t, owner, stranger, workspaceId } = await seedWorkspace(
    Array.from({ length: total }, (_, index) => ({ name: `Person ${index}` }))
  );
  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    statuses: ["new"],
  });
  if (result.kind !== "background") throw new Error("expected background");
  const { exportId } = result;
  const job = (await t.run((ctx) => ctx.db.get(exportId)))!;

  await t.mutation(internal.prospectExports.failProspectExportInternal, {
    exportId,
    ifUpdatedAt: job.updatedAt,
  });
  const failedNotifications = await owner.query(
    api.outreach.listPendingNotifications,
    { workspaceId }
  );
  expect(failedNotifications).toHaveLength(1);
  expect(failedNotifications[0]).toMatchObject({
    type: "prospect_export_failed",
    exportId,
    actionLabel: "Try again",
  });

  vi.advanceTimersByTime(1000);
  await owner.mutation(api.prospectExports.retryProspectExport, { exportId });
  expect(
    await owner.query(api.outreach.listPendingNotifications, { workspaceId })
  ).toHaveLength(0);

  await runBackgroundSteps(t);
  const readyNotifications = await owner.query(
    api.outreach.listPendingNotifications,
    { workspaceId }
  );
  expect(readyNotifications).toHaveLength(1);
  expect(readyNotifications[0]).toMatchObject({
    type: "prospect_export_ready",
    exportId,
    actionLabel: "Download",
  });

  expect(
    await stranger.query(api.prospectExports.getProspectExportDownload, {
      exportId,
    })
  ).toBeNull();
  const download = await owner.query(
    api.prospectExports.getProspectExportDownload,
    { exportId }
  );
  expect(download).toMatchObject({ exportId, rowCount: total });
  expect(download?.downloadUrls.length).toBeGreaterThan(0);

  await owner.mutation(api.prospectExports.dismissProspectExport, { exportId });
  expect(
    await owner.query(api.outreach.listPendingNotifications, { workspaceId })
  ).toHaveLength(0);
});
