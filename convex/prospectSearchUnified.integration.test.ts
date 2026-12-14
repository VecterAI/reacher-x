/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { buildProspectSummaryRecord } from "./lib/readModelHelpers";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seedOwnerAndAttacker() {
  const t = convexTest(schema, modules);
  const { workspaceId, prospectId } = await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      workosUserId: "search-auth-owner",
      email: "owner@example.com",
    });
    await ctx.db.insert("users", {
      workosUserId: "search-auth-attacker",
      email: "attacker@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId: ownerId,
      name: "Owner Workspace",
      description: "Private workspace",
      isDefault: true,
      updatedAt: 1,
    });
    const prospectId = await ctx.db.insert("prospects", {
      workspaceId,
      userId: ownerId,
      platform: "twitter",
      origin: "workspace_discovery",
      externalId: "secret-prospect-1",
      data: {},
      status: "new",
      displayName: "Secret Prospect",
      qualificationScore: 90,
      updatedAt: 1,
    });
    const prospect = (await ctx.db.get(prospectId))!;
    await ctx.db.insert(
      "prospectSummaries",
      buildProspectSummaryRecord(prospect)
    );
    return { workspaceId, prospectId };
  });

  const owner = t.withIdentity({ subject: "search-auth-owner" });
  const attacker = t.withIdentity({ subject: "search-auth-attacker" });
  return { t, owner, attacker, workspaceId, prospectId };
}

test("searchProspectsUnified rejects unauthenticated and cross-workspace callers across cursor bypasses", async () => {
  const { t, owner, attacker, workspaceId, prospectId } =
    await seedOwnerAndAttacker();

  await expect(
    t.action(api.prospectSearchUnified.searchProspectsUnified, {
      workspaceId,
      status: "new",
      searchQuery: "Secret",
      paginationOpts: { numItems: 0, cursor: null },
    })
  ).rejects.toThrow("Not authenticated");

  await expect(
    attacker.action(api.prospectSearchUnified.searchProspectsUnified, {
      workspaceId,
      status: "new",
      searchQuery: "Secret",
      paginationOpts: { numItems: 0, cursor: null },
    })
  ).rejects.toThrow("Not authorized to view this workspace");

  const forgedCursor = `psu1:${Buffer.from(
    JSON.stringify({
      v: 1,
      q: "Secret",
      ftCursor: null,
      sem: [],
      pen: [String(prospectId)],
      del: [],
      ftDone: true,
    }),
    "utf8"
  ).toString("base64url")}`;

  await expect(
    attacker.action(api.prospectSearchUnified.searchProspectsUnified, {
      workspaceId,
      status: "new",
      searchQuery: "Secret",
      paginationOpts: { numItems: 10, cursor: null },
      unifiedCursor: forgedCursor,
    })
  ).rejects.toThrow("Not authorized to view this workspace");

  await expect(
    attacker.query(
      internal.prospectListFeed.getOpenedProspectSummariesInternal,
      {
        workspaceId,
        prospectIds: [prospectId],
      }
    )
  ).rejects.toThrow("Not authorized to view this workspace");

  await expect(
    attacker.query(
      internal.prospectSummaries
        .getFilteredProspectSummariesByProspectIdsInternal,
      {
        workspaceId,
        prospectIds: [prospectId],
      }
    )
  ).rejects.toThrow("Not authorized to view this workspace");

  const ownerResult = await owner.action(
    api.prospectSearchUnified.searchProspectsUnified,
    {
      workspaceId,
      status: "new",
      searchQuery: "Secret",
      paginationOpts: { numItems: 10, cursor: null },
    }
  );
  expect(ownerResult.page.map((row) => row.prospectId)).toEqual([prospectId]);
});
