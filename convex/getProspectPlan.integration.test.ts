/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seedProspectWithCompletedPlan(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const workosUserId = "completed-plan-viewer";
    const userId = await ctx.db.insert("users", {
      workosUserId,
      email: "viewer@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Test workspace",
      description: "Completed plan panel regression workspace",
      isDefault: true,
      entitlementSlot: 1,
      updatedAt: 1,
    });
    const prospectId = await ctx.db.insert("prospects", {
      workspaceId,
      userId,
      platform: "twitter",
      origin: "workspace_discovery",
      externalId: "completed-plan-prospect",
      data: {},
      status: "contacted",
      qualificationStatus: "qualified",
      displayName: "Alex Rivera",
      updatedAt: 1,
    });
    const completedPlanId = await ctx.db.insert("outreachPlans", {
      prospectId,
      workspaceId,
      userId,
      status: "completed",
      strategy: {
        rationale: "Congratulate them on the launch and ask a quick question.",
        valueProposition: "Relevant follow-up.",
        tone: "peer",
      },
      version: 1,
      updatedAt: 2,
    });
    const completedTaskId = await ctx.db.insert("outreachTasks", {
      planId: completedPlanId,
      order: 1,
      type: "dm",
      description: "Send congratulatory DM",
      content: "Congrats on shipping v2!",
      status: "completed",
      timing: { type: "immediate" },
      executedAt: 2,
    });
    await ctx.db.insert("outreachTasks", {
      planId: completedPlanId,
      order: 2,
      type: "comment",
      description: "Superseded draft comment",
      status: "skipped",
      timing: { type: "immediate" },
      supersededAt: 2,
    });

    return {
      completedPlanId,
      completedTaskId,
      prospectId,
      userId,
      workspaceId,
      workosUserId,
    };
  });
}

describe("outreach:getProspectPlan", () => {
  test("hides completed plans by default and returns them when includeCompleted is true", async () => {
    const t = convexTest(schema, modules);
    const seeded = await seedProspectWithCompletedPlan(t);
    const authenticated = t.withIdentity({ subject: seeded.workosUserId });

    const defaultResult = await authenticated.query(
      api.outreach.getProspectPlan,
      { prospectId: seeded.prospectId }
    );
    expect(defaultResult).toBeNull();

    const completedResult = await authenticated.query(
      api.outreach.getProspectPlan,
      { prospectId: seeded.prospectId, includeCompleted: true }
    );
    expect(completedResult).not.toBeNull();
    expect(completedResult?.plan._id).toBe(seeded.completedPlanId);
    expect(completedResult?.plan.status).toBe("completed");
    expect(completedResult?.tasks).toHaveLength(1);
    expect(completedResult?.tasks[0]?._id).toBe(seeded.completedTaskId);
    expect(completedResult?.tasks[0]?.status).toBe("completed");
  }, 15_000);

  test("prefers an active plan over an older completed plan even when includeCompleted is true", async () => {
    const t = convexTest(schema, modules);
    const seeded = await seedProspectWithCompletedPlan(t);

    const activePlanId = await t.run(async (ctx) => {
      const planId = await ctx.db.insert("outreachPlans", {
        prospectId: seeded.prospectId,
        workspaceId: seeded.workspaceId,
        userId: seeded.userId,
        status: "draft",
        strategy: {
          rationale: "Follow up after their new announcement.",
          valueProposition: "Second touch.",
          tone: "peer",
        },
        version: 1,
        updatedAt: 3,
      });
      await ctx.db.insert("outreachTasks", {
        planId,
        order: 1,
        type: "dm",
        description: "Send follow-up DM",
        status: "pending",
        timing: { type: "immediate" },
      });
      return planId;
    });

    const authenticated = t.withIdentity({ subject: seeded.workosUserId });
    const result = await authenticated.query(api.outreach.getProspectPlan, {
      prospectId: seeded.prospectId,
      includeCompleted: true,
    });

    expect(result?.plan._id).toBe(activePlanId);
    expect(result?.plan.status).toBe("draft");
  });
});
