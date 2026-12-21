import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import polarTest from "@convex-dev/polar/test";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLAN_LIMITS } from "./lib/planConstants";
import { QUALIFICATION_MAX_WORKFLOW_ATTEMPTS } from "./lib/qualificationFailureCore";
import { QUALIFICATION_STALE_PENDING_MS } from "./workflows/qualificationRecovery";

const modules = import.meta.glob("./**/*.ts");
const BATCH_SIZE = 25;
const now = new Date("2026-12-19T06:00:00.000Z").getTime();

type Failure = NonNullable<Doc<"prospects">["qualificationLastFailure"]>;
const failure = (overrides: Partial<Failure>): Failure => ({
  stage: "workflow",
  provider: "system",
  code: "qualification_workflow_failed",
  message: "failed",
  workflowAttemptCount: 1,
  failedAt: now - 2 * QUALIFICATION_STALE_PENDING_MS,
  ...overrides,
});

function setup() {
  const t = convexTest(schema, modules);
  polarTest.register(t);
  return t;
}
type Harness = ReturnType<typeof setup>;

async function seedWorkspace(
  t: Harness,
  suffix: string,
  options: { paused?: boolean; tier?: "free" | "hobby" } = {}
) {
  return await t.run(async (ctx) => {
    const tier = options.tier ?? "hobby";
    const userId = await ctx.db.insert("users", {
      workosUserId: `recovery-starvation-${suffix}`,
      email: `recovery-starvation-${suffix}@example.test`,
    });
    await ctx.db.insert("userPlans", {
      userId,
      tier,
      ...PLAN_LIMITS[tier],
      currentProspectsCount: 0,
      updatedAt: 1,
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: suffix,
      description: "Recovery starvation test workspace",
      isDefault: true,
      prospectingWorkflowStatus: options.paused ? "paused" : "running",
      updatedAt: 1,
    });
    return { userId, workspaceId };
  });
}

async function seedPending(
  t: Harness,
  workspace: { userId: Id<"users">; workspaceId: Id<"workspaces"> },
  options: { count: number; ageMs: number; failure?: Failure }
) {
  return await t.run(async (ctx) => {
    const ids: Id<"prospects">[] = [];
    for (let index = 0; index < options.count; index += 1) {
      ids.push(
        await ctx.db.insert("prospects", {
          ...workspace,
          platform: "twitter",
          origin: "workspace_discovery",
          externalId: `pending-${workspace.workspaceId}-${options.ageMs}-${index}`,
          data: {},
          status: "new",
          qualificationStatus: "pending",
          qualificationLastFailure: options.failure,
          updatedAt: now - options.ageMs,
        })
      );
    }
    return ids;
  });
}

const runRecovery = (t: Harness) =>
  t.action(
    internal.workflows.qualificationRecovery
      .recoverStalePendingQualificationsCron,
    {}
  );

const HOUR = 60 * 60 * 1000;

describe("qualification recovery queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    { name: "a paused workspace", workspace: { paused: true } },
    { name: "a workspace at its limit", workspace: { tier: "free" as const } },
    {
      name: "the retry cap",
      workspace: {},
      failure: failure({
        workflowAttemptCount: QUALIFICATION_MAX_WORKFLOW_ATTEMPTS,
      }),
    },
    {
      name: "a retry that is not due",
      workspace: {},
      failure: failure({ nextRetryAt: now + 24 * HOUR }),
    },
  ])(
    "a full batch held back by $name does not block the prospect behind it",
    async ({ workspace, failure: lastFailure }) => {
      const t = setup();
      const blocked = await seedPending(
        t,
        await seedWorkspace(t, "blocked", workspace),
        { count: BATCH_SIZE, ageMs: 2 * HOUR, failure: lastFailure }
      );
      const [waiting] = await seedPending(
        t,
        await seedWorkspace(t, "waiting"),
        { count: 1, ageMs: HOUR }
      );

      expect(await runRecovery(t)).toMatchObject({
        checked: BATCH_SIZE,
        scheduled: 0,
      });
      vi.setSystemTime(now + 5 * 60 * 1000);
      expect(await runRecovery(t)).toMatchObject({ checked: 1, scheduled: 1 });

      const after = await t.run(async (ctx) => ({
        blocked: await ctx.db.get(blocked[0]),
        waiting: await ctx.db.get(waiting),
      }));
      // Stale-work cleanup reads updatedAt, so a check must not refresh it.
      expect(after.blocked?.updatedAt).toBe(now - 2 * HOUR);
      expect(after.waiting?.updatedAt).toBe(now + 5 * 60 * 1000);
    }
  );

  test("a workflow that is still running does not hold its slot in the batch", async () => {
    const t = setup();
    const [prospectId] = await seedPending(t, await seedWorkspace(t, "busy"), {
      count: 1,
      ageMs: HOUR,
    });
    const list = () =>
      t.query(
        internal.prospects.listStalePendingQualificationCandidatesInternal,
        { cutoff: now - QUALIFICATION_STALE_PENDING_MS, limit: BATCH_SIZE }
      );
    const mark = (expectedUpdatedAt: number) =>
      t.mutation(internal.prospects.markQualificationRecoveryCheckedInternal, {
        prospectId,
        expectedUpdatedAt,
        now,
      });

    await mark(now);
    expect(await list()).toHaveLength(1);
    await mark(now - HOUR);
    expect(await list()).toHaveLength(0);
  });

  test("does not re-mark a prospect whose recovery marker changed mid-check", async () => {
    const t = setup();
    const [prospectId] = await seedPending(
      t,
      await seedWorkspace(t, "marker-race"),
      { count: 1, ageMs: HOUR }
    );
    await t.run((ctx) =>
      ctx.db.patch(prospectId, { qualificationRecoveryCheckedAt: undefined })
    );

    await t.mutation(
      internal.prospects.markQualificationRecoveryCheckedInternal,
      {
        prospectId,
        expectedUpdatedAt: now - HOUR,
        expectedCheckedAt: now - 2 * HOUR,
        now,
      }
    );

    const prospect = await t.run((ctx) => ctx.db.get(prospectId));
    expect(prospect?.qualificationRecoveryCheckedAt).toBeUndefined();
  });

  test("a held back prospect is picked up by itself once it can run", async () => {
    const t = setup();
    const workspace = await seedWorkspace(t, "resumed", { paused: true });
    await seedPending(t, workspace, { count: 1, ageMs: HOUR });
    expect(await runRecovery(t)).toMatchObject({ checked: 1, scheduled: 0 });

    await t.run((ctx) =>
      ctx.db.patch(workspace.workspaceId, {
        prospectingWorkflowStatus: "running",
      })
    );
    vi.setSystemTime(now + QUALIFICATION_STALE_PENDING_MS);
    expect(await runRecovery(t)).toMatchObject({ checked: 1, scheduled: 1 });
  });

  test("prospects never checked before go ahead of ones already held back", async () => {
    const t = setup();
    await seedPending(t, await seedWorkspace(t, "held", { paused: true }), {
      count: BATCH_SIZE,
      ageMs: 3 * HOUR,
    });
    await runRecovery(t);
    const fresh = await seedPending(t, await seedWorkspace(t, "fresh"), {
      count: 2,
      ageMs: 0,
    });

    vi.setSystemTime(now + HOUR);
    expect(await runRecovery(t)).toMatchObject({
      checked: BATCH_SIZE,
      scheduled: fresh.length,
    });
  });

  test("recently edited prospects do not use up the slots of held back ones", async () => {
    const t = setup();
    const workspace = await seedWorkspace(t, "edited");
    const edited = await seedPending(t, workspace, { count: 5, ageMs: 0 });
    const [heldBack] = await seedPending(t, workspace, {
      count: 1,
      ageMs: HOUR,
    });
    await seedPending(t, workspace, { count: BATCH_SIZE, ageMs: 2 * HOUR });
    await t.run(async (ctx) => {
      for (const id of edited) {
        await ctx.db.patch(id, { qualificationRecoveryCheckedAt: 1 });
      }
      await ctx.db.patch(heldBack, { qualificationRecoveryCheckedAt: 2 });
    });

    const candidates = await t.query(
      internal.prospects.listStalePendingQualificationCandidatesInternal,
      { cutoff: now - QUALIFICATION_STALE_PENDING_MS, limit: BATCH_SIZE }
    );
    expect(candidates).toHaveLength(BATCH_SIZE);
    expect(candidates.map((row) => row.prospectId)).toContain(heldBack);
  });

  test("a held back prospect still gets a turn while new ones keep filling the batch", async () => {
    const t = setup();
    const resumed = await seedWorkspace(t, "resumed", { paused: true });
    const [heldBack] = await seedPending(t, resumed, {
      count: 1,
      ageMs: HOUR,
    });
    await runRecovery(t);
    await t.run((ctx) =>
      ctx.db.patch(resumed.workspaceId, {
        prospectingWorkflowStatus: "running",
      })
    );
    await seedPending(t, await seedWorkspace(t, "busy"), {
      count: 2 * BATCH_SIZE,
      ageMs: 3 * HOUR,
    });

    vi.setSystemTime(now + QUALIFICATION_STALE_PENDING_MS);
    expect(await runRecovery(t)).toMatchObject({ scheduled: BATCH_SIZE });
    const prospect = await t.run((ctx) => ctx.db.get(heldBack));
    expect(prospect?.updatedAt).toBe(now + QUALIFICATION_STALE_PENDING_MS);
  });
});
