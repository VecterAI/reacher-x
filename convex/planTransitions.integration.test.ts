/// <reference types="vite/client" />

import polarTest from "@convex-dev/polar/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import workflowSchema from "../node_modules/@convex-dev/workflow/dist/component/schema.js";
import workpoolSchema from "../node_modules/@convex-dev/workpool/dist/component/schema.js";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getUtcMonthBounds } from "./lib/planCycleUtils";
import { PLAN_LIMITS } from "./lib/planConstants";
import schema from "./schema";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const modules = import.meta.glob("./**/*.ts");
const workflowModules = import.meta.glob(
  "../node_modules/@convex-dev/workflow/dist/component/**/*.js"
);
const workpoolModules = import.meta.glob(
  "../node_modules/@convex-dev/workpool/dist/component/**/*.js"
);

function createTransitionTestHarness() {
  const t = convexTest(schema, modules);
  polarTest.register(t);
  t.registerComponent("workflow", workflowSchema, workflowModules);
  t.registerComponent("workflow/workpool", workpoolSchema, workpoolModules);
  return t;
}

async function seedWorkspaceWithMonitor(
  t: ReturnType<typeof convexTest>,
  args: {
    userId: Id<"users">;
    name: string;
    status: Doc<"workspaces">["prospectingWorkflowStatus"];
    pauseReason?: Doc<"workspaces">["prospectingWorkflowPauseReason"];
    pausedAt?: number;
    deletionStartedAt?: number;
    monitorStatus: Doc<"socialQueryMonitors">["status"];
    updatedAt: number;
  }
) {
  return await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      userId: args.userId,
      name: args.name,
      description: "Find software engineers building developer tools.",
      improvedDescription:
        "Find senior software engineers building developer tools.",
      isDefault: false,
      icps: [
        {
          title: "Senior Developer Tools Engineer",
          description: "Engineers building CLI and SDK products.",
          painPoints: ["Slow local feedback loops"],
          channels: ["twitter", "linkedin"],
          syntheticPosts: ["Shipping a new CLI developer tool this week"],
        },
      ],
      setupCompletedAt: args.updatedAt,
      prospectingWorkflowStatus: args.status,
      prospectingWorkflowPauseReason: args.pauseReason,
      prospectingWorkflowPausedAt: args.pausedAt,
      deletionStartedAt: args.deletionStartedAt,
      updatedAt: args.updatedAt,
    });

    const monitorId = await ctx.db.insert("socialQueryMonitors", {
      workspaceId,
      userId: args.userId,
      monitorId: `monitor-${args.name}`,
      query: "developer tools",
      refreshFrequency: 86400,
      status: args.monitorStatus,
    });

    return { workspaceId, monitorId };
  });
}

async function seedBaseTester(t: ReturnType<typeof convexTest>) {
  const now = getCurrentUTCTimestamp();
  const currentWindow = getUtcMonthBounds(now);
  const previousWindow = getUtcMonthBounds(currentWindow.cycleStart - 1);
  const email = "plan-transition@example.com";

  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "workos-plan-transition",
      email,
    });

    await ctx.db.insert("userPlans", {
      userId,
      tier: "base",
      prospectsLimit: PLAN_LIMITS.base.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.base.workspacesLimit,
      currentProspectsCount: 0,
      currentProspectsCycleStart: currentWindow.cycleStart,
      currentProspectsCycleEnd: currentWindow.cycleEnd,
      subscriptionTier: "free",
      updatedAt: now,
    });

    await ctx.db.insert("complimentaryPlanGrants", {
      userId,
      tier: "base",
      createdAt: now,
    });

    await ctx.db.insert("planUsageCycles", {
      userId,
      tier: "base",
      cycleStart: currentWindow.cycleStart,
      cycleEnd: currentWindow.cycleEnd,
      prospectsUsed: 0,
      prospectsLimit: PLAN_LIMITS.base.prospectsLimit,
      workspacesUsed: 0,
      workspacesLimit: PLAN_LIMITS.base.workspacesLimit,
      isCurrent: true,
      updatedAt: now,
    });

    await ctx.db.insert("planUsageCycles", {
      userId,
      tier: "hobby",
      cycleStart: previousWindow.cycleStart,
      cycleEnd: previousWindow.cycleEnd,
      prospectsUsed: 25,
      prospectsLimit: PLAN_LIMITS.hobby.prospectsLimit,
      workspacesUsed: 1,
      workspacesLimit: PLAN_LIMITS.hobby.workspacesLimit,
      isCurrent: false,
      updatedAt: previousWindow.cycleEnd,
    });

    return userId;
  });

  return { currentWindow, email, previousWindow, seededAt: now, userId };
}

describe("trusted plan transitions", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  test("granting Pro updates the canonical plan and current usage snapshot atomically", async () => {
    const t = convexTest(schema, modules);
    polarTest.register(t);
    const seeded = await seedBaseTester(t);

    await t.mutation(internal.testerPlans.grantTesterPlanByEmail, {
      email: seeded.email,
      tier: "pro",
      durationDays: 30,
    });

    const state = await t.run(async (ctx) => {
      const plan = await ctx.db
        .query("userPlans")
        .withIndex("by_user", (q) => q.eq("userId", seeded.userId))
        .unique();
      const currentCycle = await ctx.db
        .query("planUsageCycles")
        .withIndex("by_user_is_current", (q) =>
          q.eq("userId", seeded.userId).eq("isCurrent", true)
        )
        .unique();
      const previousCycle = await ctx.db
        .query("planUsageCycles")
        .withIndex("by_user_cycle_start", (q) =>
          q
            .eq("userId", seeded.userId)
            .eq("cycleStart", seeded.previousWindow.cycleStart)
        )
        .unique();

      return { currentCycle, plan, previousCycle };
    });

    expect(state.plan).toMatchObject({
      tier: "pro",
      prospectsLimit: PLAN_LIMITS.pro.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.pro.workspacesLimit,
      subscriptionTier: "free",
    });
    // A complimentary Pro grant (no Polar subscription) now runs one quota
    // window for the whole grant term instead of resetting on calendar months.
    const proGrantTermEnd = seeded.seededAt + 30 * 24 * 60 * 60 * 1000;
    expect(state.currentCycle).toMatchObject({
      tier: "pro",
      cycleStart: seeded.seededAt,
      cycleEnd: proGrantTermEnd,
      prospectsLimit: PLAN_LIMITS.pro.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.pro.workspacesLimit,
      isCurrent: true,
    });
    expect(state.previousCycle).toMatchObject({
      tier: "hobby",
      prospectsLimit: PLAN_LIMITS.hobby.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.hobby.workspacesLimit,
      isCurrent: false,
    });
  });

  test("revoking tester access uses the same transition and clears paid limits", async () => {
    const t = convexTest(schema, modules);
    polarTest.register(t);
    const seeded = await seedBaseTester(t);

    await t.mutation(internal.testerPlans.revokeTesterPlanByEmail, {
      email: seeded.email,
    });

    const state = await t.run(async (ctx) => {
      const plan = await ctx.db
        .query("userPlans")
        .withIndex("by_user", (q) => q.eq("userId", seeded.userId))
        .unique();
      const currentCycle = await ctx.db
        .query("planUsageCycles")
        .withIndex("by_user_is_current", (q) =>
          q.eq("userId", seeded.userId).eq("isCurrent", true)
        )
        .unique();
      return { currentCycle, plan };
    });

    expect(state.plan).toMatchObject({
      tier: "free",
      prospectsLimit: PLAN_LIMITS.free.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.free.workspacesLimit,
    });
    expect(state.plan?.externalSubscriptionId).toBeUndefined();
    expect(state.currentCycle).toMatchObject({
      tier: "free",
      prospectsLimit: PLAN_LIMITS.free.prospectsLimit,
      workspacesLimit: PLAN_LIMITS.free.workspacesLimit,
      isCurrent: true,
    });
  });

  test("manually paused and stopped workspaces stay dormant across a downgrade and upgrade", async () => {
    const t = createTransitionTestHarness();
    const seeded = await seedBaseTester(t);
    const pausedAt = seeded.seededAt - 10_000;

    const paused = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "paused-ws",
      status: "paused",
      pauseReason: "manual",
      pausedAt,
      monitorStatus: "paused",
      updatedAt: seeded.seededAt,
    });
    const stopped = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "stopped-ws",
      status: "stopped",
      monitorStatus: "paused",
      updatedAt: seeded.seededAt,
    });

    // Downgrade to free (prospectsLimit: 0 -> capacity blocked).
    await t.mutation(internal.testerPlans.revokeTesterPlanByEmail, {
      email: seeded.email,
    });
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: paused.workspaceId,
      }
    );
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: stopped.workspaceId,
      }
    );

    const afterDowngrade = await t.run(async (ctx) => ({
      pausedWs: await ctx.db.get(paused.workspaceId),
      pausedMonitor: await ctx.db.get(paused.monitorId),
      stoppedWs: await ctx.db.get(stopped.workspaceId),
      stoppedMonitor: await ctx.db.get(stopped.monitorId),
    }));

    expect(afterDowngrade.pausedWs?.prospectingWorkflowStatus).toBe("paused");
    expect(afterDowngrade.pausedWs?.prospectingWorkflowPauseReason).toBe(
      "manual"
    );
    expect(afterDowngrade.pausedWs?.prospectingWorkflowPausedAt).toBe(pausedAt);
    expect(afterDowngrade.pausedWs?.prospectingLimitCycleStart).toBeUndefined();
    expect(afterDowngrade.pausedMonitor?.status).toBe("paused");

    expect(afterDowngrade.stoppedWs?.prospectingWorkflowStatus).toBe("stopped");
    expect(
      afterDowngrade.stoppedWs?.prospectingLimitCycleStart
    ).toBeUndefined();
    expect(afterDowngrade.stoppedMonitor?.status).toBe("paused");

    // Upgrade to Pro on a new cycle window.
    vi.advanceTimersByTime(60_000);
    await t.mutation(internal.testerPlans.grantTesterPlanByEmail, {
      email: seeded.email,
      tier: "pro",
      durationDays: 30,
    });
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: paused.workspaceId,
      }
    );
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: stopped.workspaceId,
      }
    );

    const afterUpgrade = await t.run(async (ctx) => ({
      pausedWs: await ctx.db.get(paused.workspaceId),
      pausedMonitor: await ctx.db.get(paused.monitorId),
      stoppedWs: await ctx.db.get(stopped.workspaceId),
      stoppedMonitor: await ctx.db.get(stopped.monitorId),
    }));

    expect(afterUpgrade.pausedWs?.prospectingWorkflowStatus).toBe("paused");
    expect(afterUpgrade.pausedWs?.prospectingWorkflowPauseReason).toBe(
      "manual"
    );
    expect(afterUpgrade.pausedWs?.prospectingWorkflowPausedAt).toBe(pausedAt);
    expect(afterUpgrade.pausedWs?.prospectingWorkflowId).toBeUndefined();
    expect(afterUpgrade.pausedMonitor?.status).toBe("paused");

    expect(afterUpgrade.stoppedWs?.prospectingWorkflowStatus).toBe("stopped");
    expect(afterUpgrade.stoppedWs?.prospectingWorkflowId).toBeUndefined();
    expect(afterUpgrade.stoppedMonitor?.status).toBe("paused");

    // Direct monitor resume must also refuse non-running workspaces.
    expect(
      await t.mutation(
        internal.socialapiMonitors.resumeWorkspaceMonitorsInternal,
        { workspaceId: paused.workspaceId }
      )
    ).toEqual({ resumedCount: 0 });
  });

  test("deleting workspaces are never marked limit_reached, restarted, or monitor-resumed", async () => {
    const t = createTransitionTestHarness();
    const seeded = await seedBaseTester(t);
    const deletionStartedAt = seeded.seededAt - 5_000;

    const deletingPaused = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "deleting-paused",
      status: "paused",
      pauseReason: "manual",
      pausedAt: deletionStartedAt - 1_000,
      deletionStartedAt,
      monitorStatus: "paused",
      updatedAt: seeded.seededAt,
    });
    const deletingRunning = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "deleting-running",
      status: "running",
      deletionStartedAt,
      monitorStatus: "paused",
      updatedAt: seeded.seededAt,
    });

    await t.mutation(internal.testerPlans.revokeTesterPlanByEmail, {
      email: seeded.email,
    });

    const downgradeResult1 = await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      { workspaceId: deletingPaused.workspaceId }
    );
    const downgradeResult2 = await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      { workspaceId: deletingRunning.workspaceId }
    );
    expect(downgradeResult1).toEqual({
      ok: false,
      reason: "workspace_deleting",
    });
    expect(downgradeResult2).toEqual({
      ok: false,
      reason: "workspace_deleting",
    });

    vi.advanceTimersByTime(60_000);
    await t.mutation(internal.testerPlans.grantTesterPlanByEmail, {
      email: seeded.email,
      tier: "pro",
      durationDays: 30,
    });

    const upgradeResult1 = await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      { workspaceId: deletingPaused.workspaceId }
    );
    const upgradeResult2 = await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      { workspaceId: deletingRunning.workspaceId }
    );
    expect(upgradeResult1).toEqual({
      ok: false,
      reason: "workspace_deleting",
    });
    expect(upgradeResult2).toEqual({
      ok: false,
      reason: "workspace_deleting",
    });

    // Even a direct monitor-resume or save mutation must refuse deleting workspaces.
    expect(
      await t.mutation(
        internal.socialapiMonitors.resumeWorkspaceMonitorsInternal,
        { workspaceId: deletingPaused.workspaceId }
      )
    ).toEqual({ resumedCount: 0 });
    expect(
      await t.mutation(internal.socialapiMonitors.saveMonitor, {
        workspaceId: deletingPaused.workspaceId,
        userId: seeded.userId,
        monitorId: "post-delete-monitor",
        query: "developer tools",
        refreshFrequency: 86400,
        purpose: "conversation_seed",
      })
    ).toBeNull();

    const state = await t.run(async (ctx) => ({
      deletingPausedWs: await ctx.db.get(deletingPaused.workspaceId),
      deletingPausedMonitor: await ctx.db.get(deletingPaused.monitorId),
      deletingRunningWs: await ctx.db.get(deletingRunning.workspaceId),
      deletingRunningMonitor: await ctx.db.get(deletingRunning.monitorId),
    }));

    expect(state.deletingPausedWs?.prospectingWorkflowStatus).toBe("paused");
    expect(state.deletingPausedWs?.prospectingWorkflowPauseReason).toBe(
      "manual"
    );
    expect(state.deletingPausedWs?.prospectingWorkflowId).toBeUndefined();
    expect(state.deletingPausedMonitor?.status).toBe("paused");

    expect(state.deletingRunningWs?.prospectingWorkflowStatus).toBe("running");
    expect(state.deletingRunningWs?.prospectingLimitCycleStart).toBeUndefined();
    expect(state.deletingRunningWs?.prospectingWorkflowId).toBeUndefined();
    expect(state.deletingRunningMonitor?.status).toBe("paused");
  });

  test("running workspaces that hit the limit still restart with active monitors on a new cycle", async () => {
    const t = createTransitionTestHarness();
    const seeded = await seedBaseTester(t);

    const running = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "running-ws",
      status: "running",
      monitorStatus: "active",
      updatedAt: seeded.seededAt,
    });

    await t.mutation(internal.testerPlans.revokeTesterPlanByEmail, {
      email: seeded.email,
    });
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: running.workspaceId,
      }
    );

    const afterDowngrade = await t.run(async (ctx) => ({
      workspace: await ctx.db.get(running.workspaceId),
      monitor: await ctx.db.get(running.monitorId),
    }));
    expect(afterDowngrade.workspace?.prospectingWorkflowStatus).toBe(
      "limit_reached"
    );
    expect(typeof afterDowngrade.workspace?.prospectingLimitCycleStart).toBe(
      "number"
    );
    expect(afterDowngrade.monitor?.status).toBe("paused");

    vi.advanceTimersByTime(60_000);
    await t.mutation(internal.testerPlans.grantTesterPlanByEmail, {
      email: seeded.email,
      tier: "pro",
      durationDays: 30,
    });
    await t.action(
      internal.workspaces.reconcileWorkspaceCapacityStateInternal,
      {
        workspaceId: running.workspaceId,
      }
    );

    const afterUpgrade = await t.run(async (ctx) => ({
      workspace: await ctx.db.get(running.workspaceId),
      monitor: await ctx.db.get(running.monitorId),
    }));
    expect(afterUpgrade.workspace?.prospectingWorkflowStatus).toBe("running");
    expect(afterUpgrade.workspace?.prospectingWorkflowId).toEqual(
      expect.any(String)
    );
    expect(afterUpgrade.workspace?.prospectingLimitCycleStart).toBeUndefined();
    expect(afterUpgrade.monitor?.status).toBe("active");
  });

  test("startProspectingWorkflow and startProspectingWorkflowInternal refuse deleting workspaces", async () => {
    const t = createTransitionTestHarness();
    const seeded = await seedBaseTester(t);

    const deleting = await seedWorkspaceWithMonitor(t, {
      userId: seeded.userId,
      name: "deleting-start-refused",
      status: "paused",
      pauseReason: "manual",
      pausedAt: seeded.seededAt - 1_000,
      deletionStartedAt: seeded.seededAt,
      monitorStatus: "paused",
      updatedAt: seeded.seededAt,
    });

    const authed = t.withIdentity({ subject: "workos-plan-transition" });
    const publicResult = await authed.action(
      api.workspaces.startProspectingWorkflow,
      { workspaceId: deleting.workspaceId }
    );
    expect(publicResult).toEqual({
      success: false,
      outcome: "workspace_deleting",
      error: "This workspace is being deleted.",
    });

    const internalResult = await t.action(
      internal.workspaces.startProspectingWorkflowInternal,
      { workspaceId: deleting.workspaceId }
    );
    expect(internalResult).toEqual({
      success: false,
      outcome: "workspace_deleting",
      error: "This workspace is being deleted.",
    });

    const state = await t.run(async (ctx) => ({
      workspace: await ctx.db.get(deleting.workspaceId),
      monitor: await ctx.db.get(deleting.monitorId),
    }));
    expect(state.workspace?.prospectingWorkflowStatus).toBe("paused");
    expect(state.workspace?.prospectingWorkflowId).toBeUndefined();
    expect(state.monitor?.status).toBe("paused");
  });
});
