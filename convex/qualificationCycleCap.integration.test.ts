/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function fixture(prospectCount: number) {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  const testPath = ["@convex-dev/workflow", "test"].join("/");
  const component = await import(testPath);
  component.default.register(t);

  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "cycle-cap-user",
      email: "cycle-cap@example.test",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Cycle Cap Workspace",
      description: "Cycle cap test",
      isDefault: true,
      prospectingWorkflowStartedAt: 1000,
      updatedAt: 1,
    });
    const prospectIds = [];
    for (let i = 0; i < prospectCount; i += 1) {
      prospectIds.push(
        await ctx.db.insert("prospects", {
          userId,
          workspaceId,
          platform: "linkedin",
          externalId: `cycle-cap-${i}`,
          origin: "workspace_discovery",
          data: {},
          status: "new",
          qualificationStatus: "pending",
          updatedAt: 1,
        })
      );
    }
    const previewProspectId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "cycle-cap-preview",
      origin: "setup_preview",
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 1,
    });
    return { userId, workspaceId, prospectIds, previewProspectId };
  });

  return { t, ...ids };
}

test("enforces per-cycle cap, exempts setup_preview, does not double-count retries, and resets next cycle", async () => {
  vi.stubEnv("QUALIFICATION_CHECKS_PER_CYCLE", "2");
  const { t, workspaceId, prospectIds, previewProspectId } = await fixture(3);

  const r1 = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[0] }
  );
  const r2 = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[1] }
  );
  const r3 = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[2] }
  );

  expect(r1.workflowId).not.toBe("");
  expect(r2.workflowId).not.toBe("");
  expect(r3.workflowId).toBe("");

  const p3Before = await t.run((ctx) => ctx.db.get(prospectIds[2]));
  expect(p3Before?.qualificationStatus).toBe("pending");
  expect(p3Before?.qualificationWorkflowId).toBeUndefined();

  // Setup preview bypasses the cap without consuming slots.
  const preview = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: previewProspectId }
  );
  expect(preview.workflowId).not.toBe("");

  // Retrying an already-counted prospect in the same cycle still succeeds.
  await t.run((ctx) =>
    ctx.db.patch(prospectIds[0], { qualificationWorkflowId: undefined })
  );
  const retry = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[0] }
  );
  expect(retry.workflowId).not.toBe("");

  // Starting a new cycle resets the budget so the pending prospect can run.
  await t.run((ctx) =>
    ctx.db.patch(workspaceId, { prospectingWorkflowStartedAt: 2000 })
  );
  const nextCycle = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[2] }
  );
  expect(nextCycle.workflowId).not.toBe("");
});
