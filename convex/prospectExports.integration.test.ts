/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { buildProspectSummaryRecord } from "./lib/readModelHelpers";
import { PROSPECT_EXPORT_INLINE_ROWS } from "./prospectExports";
import schema from "./schema";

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

function dataLines(csv: string): string[] {
  return csv
    .split("\r\n")
    .filter((line) => line.length > 0)
    .slice(1);
}

test("small lists come back as CSV with contact details and nothing stored", async () => {
  const { t, owner, workspaceId } = await seedWorkspace([
    { name: "Ada", score: 95, email: "ada@example.com", phone: "+1 555 0100" },
    { name: "=Bob", score: 80 },
    { name: "Low fit", score: 40 },
    { name: "Archived", status: "archived" },
  ]);

  const result = await owner.action(api.prospectExports.exportProspects, {
    workspaceId,
    status: "new",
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
    status: "new",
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
    status: "new",
  });
  expect(result.kind).toBe("background");

  await t.finishAllScheduledFunctions(vi.runAllTimers);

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
    status: "new",
  });
  if (result.kind !== "background") throw new Error("expected background");

  await owner.mutation(api.prospectExports.dismissProspectExport, {
    exportId: result.exportId,
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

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
        status: "new",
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
      status: "new",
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
  const search = {
    workspaceId,
    status: "new" as const,
    searchQuery: "Designer",
  };

  const result = await owner.action(
    api.prospectSearchUnified.exportProspectSearchResults,
    search
  );

  expect(result.rowCount).toBe(matching);
  const names = dataLines(result.csv).map((line) => line.split(",")[0]);
  expect(new Set(names).size).toBe(matching);
  expect(names.every((name) => /^Designer \d+$/.test(name))).toBe(true);
  expect(result.csv).toContain("designer7@example.com");

  const firstListPage = await owner.action(
    api.prospectSearchUnified.searchProspectsUnified,
    { ...search, paginationOpts: { numItems: 10, cursor: null } }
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
  const search = { workspaceId, status: "new" as const, searchQuery: "Ada" };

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
