/// <reference types="vite/client" />

import type { WorkId } from "@convex-dev/workpool";
import polarTest from "@convex-dev/polar/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { PLAN_LIMITS } from "./lib/planConstants";
import { TENANT_JOB_PRIORITY } from "./lib/tenantSchedulerCore";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const now = Date.UTC(2026, 11, 17, 1, 16);
const MINUTE_MS = 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  const t = convexTest(schema, modules);
  polarTest.register(t);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "gate-blocked-user",
      email: "gate-blocked@example.test",
    });
    await ctx.db.insert("userPlans", {
      userId,
      tier: "hobby",
      ...PLAN_LIMITS.hobby,
      currentProspectsCount: 0,
      updatedAt: now,
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Gate blocked",
      description: "Gate blocked",
      isDefault: true,
      setupCompletedAt: now - 1,
      prospectingWorkflowStatus: "running",
      updatedAt: now,
    });
    const prospectId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "twitter",
      origin: "workspace_discovery",
      externalId: "gate-blocked-prospect",
      data: {},
      status: "new",
      qualificationStatus: "pending",
      updatedAt: now - MINUTE_MS,
    });
    const circuitId = await ctx.db.insert("providerCircuitStates", {
      provider: "socialapi",
      status: "open",
      reason: "transient",
      consecutiveFailures: 5,
      openedAt: now - 1_000,
      retryAfterAt: now + MINUTE_MS,
      updatedAt: now,
    });
    const tenantKey = `workspace:${String(workspaceId)}`;
    const laneId = await ctx.db.insert("tenantJobLanes", {
      tenantKey,
      workspaceId,
      userId,
      state: "idle",
      pendingCount: 0,
      runningCount: 1,
      minPriority: TENANT_JOB_PRIORITY.background,
      lastDispatchedAt: now,
      updatedAt: now,
    });
    const jobId = await ctx.db.insert("tenantJobs", {
      tenantKey,
      laneId,
      workspaceId,
      userId,
      class: "background",
      kind: "qualification",
      status: "running",
      priority: TENANT_JOB_PRIORITY.background,
      idempotencyKey: "gate-blocked-job",
      payload: {
        kind: "qualification",
        prospectId,
        workspaceId,
        preview: false,
      },
      attemptCount: 1,
      queuedAt: now,
      startedAt: now,
      updatedAt: now,
    });
    return { workspaceId, prospectId, circuitId, jobId };
  });

  const getJob = () =>
    t.run(async (ctx) => (await ctx.db.get("tenantJobs", ids.jobId))!);
  return { t, ...ids, getJob };
}

describe("tenant job status", () => {
  test.each([
    {
      returnValue: {
        workflowId: "",
        blockedReasons: ["provider_circuit_open"],
      },
      status: "cancelled",
      errorMessage:
        "Blocked by the background work gate: provider_circuit_open",
    },
    // Nothing left to do, for example the prospect was already decided.
    {
      returnValue: { workflowId: "" },
      status: "succeeded",
      errorMessage: undefined,
    },
  ])("is $status for $returnValue", async (expected) => {
    const { t, jobId, getJob } = await fixture();
    await t.mutation(internal.tenantScheduler.handleWorkflowAdmissionComplete, {
      workId: "work-1" as WorkId,
      context: { jobId },
      result: { kind: "success", returnValue: expected.returnValue },
    });
    const job = await getJob();
    expect(job.status).toBe(expected.status);
    expect(job.errorMessage).toBe(expected.errorMessage);
  });
});
