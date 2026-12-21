/// <reference types="vite/client" />

import type { WorkId } from "@convex-dev/workpool";
import type { WorkflowId } from "@convex-dev/workflow";
import polarTest from "@convex-dev/polar/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { PLAN_LIMITS } from "./lib/planConstants";
import { QUALIFICATION_MAX_WORKFLOW_ATTEMPTS } from "./lib/qualificationFailureCore";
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

async function fixture(prospect: Partial<Doc<"prospects">> = {}) {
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
      ...prospect,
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

  const getProspect = () =>
    t.run(async (ctx) => (await ctx.db.get("prospects", ids.prospectId))!);
  const getJob = () =>
    t.run(async (ctx) => (await ctx.db.get("tenantJobs", ids.jobId))!);
  const getScheduled = (name: string) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.name.includes(name)
      )
    );
  return { t, ...ids, getProspect, getJob, getScheduled };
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

describe("qualification blocked by an open provider circuit", () => {
  test("is recorded and retried without using up an attempt", async () => {
    const { t, prospectId, workspaceId, getProspect, getScheduled } =
      await fixture();
    expect(
      await t.action(
        internal.workflows.qualification.runQualificationWorkflow,
        { prospectId, workspaceId }
      )
    ).toEqual({ workflowId: "", blockedReasons: ["provider_circuit_open"] });

    const { qualificationLastFailure: failure, ...prospect } =
      await getProspect();
    expect(prospect.qualificationStatus).toBe("pending");
    expect(failure).toMatchObject({
      provider: "socialapi",
      code: "provider_circuit_open",
      workflowAttemptCount: 0,
      failedAt: now,
    });
    expect(failure!.nextRetryAt).toBeGreaterThanOrEqual(now + 5 * MINUTE_MS);
    expect(failure!.nextRetryAt).toBeLessThan(now + 10 * MINUTE_MS);

    const retries = await getScheduled("startQualification");
    expect(retries).toHaveLength(1);
    expect(retries[0].scheduledTime).toBe(failure!.nextRetryAt);
    expect(retries[0].args[0]).toEqual({
      prospectId,
      workspaceId,
      expectedFailureAt: now,
    });
  });

  test("queues a fresh job once the circuit closes", async () => {
    const { t, prospectId, workspaceId, circuitId, getProspect } =
      await fixture();
    await t.run((ctx) =>
      ctx.db.insert("tenantSchedulerControls", {
        key: "global",
        mode: "enforced",
        slotCount: 1,
        baseSlotsPerTenant: 1,
        burstSlotsPerTenant: 1,
        leaseDurationMs: 60 * MINUTE_MS,
        updatedAt: now,
      })
    );
    await t.action(internal.workflows.qualification.runQualificationWorkflow, {
      prospectId,
      workspaceId,
    });
    const failure = (await getProspect()).qualificationLastFailure;

    await t.run((ctx) =>
      ctx.db.patch("providerCircuitStates", circuitId, { status: "closed" })
    );
    vi.setSystemTime(failure!.nextRetryAt!);
    const { workId } = await t.action(
      internal.workflows.qualification.startQualification,
      { prospectId, workspaceId, expectedFailureAt: failure!.failedAt }
    );

    const job = await t.run((ctx) =>
      ctx.db.get("tenantJobs", ctx.db.normalizeId("tenantJobs", workId)!)
    );
    expect(job?.status).toBe("queued");
    // The job key includes updatedAt, so an unchanged value would return the
    // finished job and never run again.
    expect(job?.idempotencyKey).toBe(
      `qualification:${prospectId}:${failure!.nextRetryAt}`
    );
  });

  test("is scheduled again when the retry finds the circuit still open", async () => {
    const { t, prospectId, workspaceId, circuitId, getProspect, getScheduled } =
      await fixture();
    await t.action(internal.workflows.qualification.runQualificationWorkflow, {
      prospectId,
      workspaceId,
    });
    const first = (await getProspect()).qualificationLastFailure!;

    const retryAt = now + 20 * MINUTE_MS;
    vi.setSystemTime(retryAt);
    await t.run((ctx) =>
      ctx.db.patch("providerCircuitStates", circuitId, {
        retryAfterAt: retryAt + MINUTE_MS,
      })
    );
    await t.action(internal.workflows.qualification.startQualification, {
      prospectId,
      workspaceId,
      expectedFailureAt: first.failedAt,
    });

    const second = (await getProspect()).qualificationLastFailure!;
    expect(second).toMatchObject({
      workflowAttemptCount: 0,
      failedAt: retryAt,
    });
    // Open for 20 minutes now, so the wait is longer than the first one.
    expect(second.nextRetryAt).toBeGreaterThanOrEqual(retryAt + 20 * MINUTE_MS);
    const retries = await getScheduled("startQualification");
    expect(retries.map((job) => job.scheduledTime)).toContain(
      second.nextRetryAt
    );
  });

  test("is retried when the circuit opens after the workflow started", async () => {
    const { t, prospectId, jobId, getProspect, getJob, getScheduled } =
      await fixture();
    await t.mutation(
      internal.workflows.qualification.handleQualificationComplete,
      {
        workflowId: "workflow-1" as WorkflowId,
        context: { prospectId, tenantJobId: jobId },
        result: {
          kind: "success",
          returnValue: {
            success: true,
            skipped: true,
            qualified: false,
            blockedReasons: ["provider_circuit_open"],
          },
        },
      }
    );
    expect((await getJob()).status).toBe("cancelled");
    expect((await getProspect()).qualificationLastFailure?.code).toBe(
      "provider_circuit_open"
    );
    expect(await getScheduled("startQualification")).toHaveLength(1);
  });

  test("keeps earlier failed attempts on the counter", async () => {
    const { t, prospectId, getProspect } = await fixture({
      qualificationLastFailure: {
        stage: "workflow",
        provider: "convex_workflow",
        code: "qualification_workflow_failed",
        message: "boom",
        workflowAttemptCount: 3,
        failedAt: 1,
      },
    });
    await t.mutation(
      internal.workflows.qualification.retryQualificationAfterCircuitInternal,
      { prospectId }
    );
    expect((await getProspect()).qualificationLastFailure).toMatchObject({
      code: "provider_circuit_open",
      workflowAttemptCount: 3,
    });
  });

  test.each<[string, Partial<Doc<"prospects">>]>([
    ["archived", { status: "archived" }],
    ["decided", { qualificationStatus: "disqualified" }],
    ["claimed by a newer run", { qualificationWorkflowId: "workflow-2" }],
    ["a setup preview", { origin: "setup_preview" }],
    [
      "at the retry cap",
      {
        qualificationLastFailure: {
          stage: "workflow",
          provider: "convex_workflow",
          code: "qualification_workflow_failed",
          message: "boom",
          workflowAttemptCount: QUALIFICATION_MAX_WORKFLOW_ATTEMPTS,
          failedAt: 1,
        },
      },
    ],
  ])("leaves a prospect alone when it is %s", async (_label, patch) => {
    const { t, prospectId, getProspect, getScheduled } = await fixture(patch);
    const before = await getProspect();
    await t.mutation(
      internal.workflows.qualification.retryQualificationAfterCircuitInternal,
      { prospectId }
    );
    expect(await getProspect()).toEqual(before);
    expect(await getScheduled("startQualification")).toHaveLength(0);
  });
});

describe("enrichment blocked by an open provider circuit", () => {
  test("releases its claim and is retried after the circuit", async () => {
    const { t, prospectId, workspaceId, getProspect, getScheduled } =
      await fixture({
        qualificationStatus: "qualified",
        enrichmentStatus: "pending",
        enrichmentWorkflowId: "pending:claim",
      });
    expect(
      await t.action(internal.workflows.enrichment.runEnrichmentWorkflow, {
        prospectId,
        workspaceId,
        claimToken: "pending:claim",
      })
    ).toEqual({ workflowId: "", blockedReasons: ["provider_circuit_open"] });

    expect((await getProspect()).enrichmentWorkflowId).toBeUndefined();
    const retries = await getScheduled("startEnrichment");
    expect(retries).toHaveLength(1);
    expect(retries[0].scheduledTime).toBeGreaterThanOrEqual(
      now + 5 * MINUTE_MS
    );
    expect(retries[0].args[0]).toMatchObject({ prospectId, workspaceId });
  });

  test("leaves the claim of a newer run alone", async () => {
    const { t, prospectId, getProspect, getScheduled } = await fixture({
      qualificationStatus: "qualified",
      enrichmentStatus: "pending",
      enrichmentWorkflowId: "workflow-2",
    });
    await t.mutation(
      internal.workflows.enrichment.retryEnrichmentAfterCircuitInternal,
      { prospectId, claimToken: "pending:claim" }
    );
    expect((await getProspect()).enrichmentWorkflowId).toBe("workflow-2");
    expect(await getScheduled("startEnrichment")).toHaveLength(0);
  });
});
