/// <reference types="vite/client" />
import polarTest from "@convex-dev/polar/test";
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
  polarTest.register(t);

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

test("stops early on low-yield cycles, exempts setup_preview, and resumes on next cycle or healthy yield", async () => {
  vi.stubEnv("QUALIFICATION_CHECKS_PER_CYCLE", "10");
  vi.stubEnv("QUALIFICATION_EARLY_STOP_MIN_CHECKS", "3");
  vi.stubEnv("QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT", "5");

  const { t, workspaceId, prospectIds, previewProspectId } = await fixture(5);

  for (let i = 0; i < 3; i += 1) {
    const started = await t.mutation(
      internal.workflows.qualification.startQualificationWorkflowAtomically,
      { workspaceId, prospectId: prospectIds[i] }
    );
    expect(started.workflowId).not.toBe("");
    await t.mutation(internal.prospects.updateProspectQualification, {
      prospectId: prospectIds[i],
      qualificationStatus: "disqualified",
      qualificationScore: 20,
    });
  }

  // 0/3 qualified (<5%) after 3 finished checks triggers early stop.
  const blocked = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[3] }
  );
  expect(blocked.workflowId).toBe("");

  // Setup preview still bypasses early stop.
  const preview = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: previewProspectId }
  );
  expect(preview.workflowId).not.toBe("");

  // Advancing to a new cycle resets counters and lets checks resume.
  await t.run((ctx) =>
    ctx.db.patch(workspaceId, { prospectingWorkflowStartedAt: 2000 })
  );
  const nextCycleStart = await t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId, prospectId: prospectIds[3] }
  );
  expect(nextCycleStart.workflowId).not.toBe("");

  // Re-test healthy yield: 1/3 qualified (33% >= 5%) allows the 4th check.
  const healthy = await fixture(4);
  for (let i = 0; i < 3; i += 1) {
    await healthy.t.mutation(
      internal.workflows.qualification.startQualificationWorkflowAtomically,
      { workspaceId: healthy.workspaceId, prospectId: healthy.prospectIds[i] }
    );
    await healthy.t.mutation(internal.prospects.updateProspectQualification, {
      prospectId: healthy.prospectIds[i],
      qualificationStatus: i === 0 ? "qualified" : "disqualified",
      qualificationScore: i === 0 ? 85 : 20,
      ...(i === 0 ? { qualifiedAt: 1500 } : {}),
    });
  }
  const fourthAllowed = await healthy.t.mutation(
    internal.workflows.qualification.startQualificationWorkflowAtomically,
    { workspaceId: healthy.workspaceId, prospectId: healthy.prospectIds[3] }
  );
  expect(fourthAllowed.workflowId).not.toBe("");
});

test("carries over top-ranked eligible pending prospects when a new cycle starts", async () => {
  vi.stubEnv("QUALIFICATION_CHECKS_PER_CYCLE", "2");
  const { t, userId, workspaceId } = await fixture(0);
  const now = Date.now();

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("keywords", {
      workspaceId,
      type: "social_query",
      value: "strict ai founder",
      discoveryStage: "strict",
      source: "agent",
      status: "active",
    });
    await ctx.db.insert("keywords", {
      workspaceId,
      type: "social_query",
      value: "balanced saas cto",
      discoveryStage: "balanced",
      source: "agent",
      status: "active",
    });
    await ctx.db.insert("keywords", {
      workspaceId,
      type: "social_query",
      value: "broad startup",
      discoveryStage: "broad",
      source: "agent",
      status: "active",
    });

    const broadId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "carry-broad",
      origin: "workspace_discovery",
      matchedKeywords: ["broad startup"],
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 1,
    });
    const strictMultiId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "carry-strict-multi",
      origin: "workspace_discovery",
      discoveryContext: {
        matchedQueries: ["strict ai founder", "balanced saas cto"],
        discoverySnippet: "Hiring ML engineers",
      },
      evidencePosts: [{ id: "e1" }, { id: "e2" }],
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 2,
    });
    const balancedReplyId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "twitter",
      externalId: "carry-balanced-reply",
      origin: "workspace_discovery",
      discoverySource: "conversation_reply",
      matchedKeywords: ["balanced saas cto"],
      evidencePosts: [{ id: "e3" }],
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 3,
    });
    const backoffFailedId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "carry-backoff",
      origin: "workspace_discovery",
      matchedKeywords: ["strict ai founder"],
      qualificationLastFailure: {
        stage: "workflow",
        provider: "convex_workflow",
        code: "qualification_workflow_failed",
        message: "transient",
        workflowAttemptCount: 1,
        nextRetryAt: now + 60_000,
        failedAt: now,
      },
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 4,
    });
    const archivedId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "carry-archived",
      origin: "workspace_discovery",
      matchedKeywords: ["strict ai founder"],
      evidencePosts: [{ id: "e4" }, { id: "e5" }],
      data: {},
      status: "archived",
      qualificationStatus: "pending",
      updatedAt: 5,
    });
    const previewId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "linkedin",
      externalId: "carry-preview",
      origin: "setup_preview",
      matchedKeywords: ["strict ai founder"],
      evidencePosts: [{ id: "e6" }, { id: "e7" }],
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: 6,
    });
    return {
      broadId,
      strictMultiId,
      balancedReplyId,
      backoffFailedId,
      archivedId,
      previewId,
    };
  });

  await t.mutation(internal.workflows.prospecting.updateWorkflowStatus, {
    workspaceId,
    status: "running",
  });

  const scheduledProspectIds = await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return jobs
      .filter((job) => job.name.includes("startQualification"))
      .map((job) => {
        const firstArg = job.args?.[0] as { prospectId?: string } | undefined;
        return firstArg?.prospectId;
      });
  });

  expect(scheduledProspectIds).toEqual([
    ids.strictMultiId,
    ids.balancedReplyId,
  ]);
});
