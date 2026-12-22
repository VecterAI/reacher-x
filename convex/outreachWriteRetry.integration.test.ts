/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import workflowSchema from "../node_modules/@convex-dev/workflow/dist/component/schema.js";
import workpoolSchema from "../node_modules/@convex-dev/workpool/dist/component/schema.js";
import polarSchema from "../node_modules/@convex-dev/polar/dist/component/schema.js";
import { api } from "./_generated/api";
import schema from "./schema";
import { X_CORE_SCOPES } from "./lib/xScopes";
import {
  UNCERTAIN_OUTREACH_WRITE_MESSAGE,
  hasUncertainOutreachWriteOutcome,
} from "./lib/outreachWriteRetryCore";
import { getCurrentUTCTimestamp } from "../shared/lib/utils/time/timeUtils";

const modules = import.meta.glob("./**/*.ts");
const workflowModules = import.meta.glob(
  "../node_modules/@convex-dev/workflow/dist/component/**/*.js"
);
const workpoolModules = import.meta.glob(
  "../node_modules/@convex-dev/workpool/dist/component/**/*.js"
);
const polarModules = import.meta.glob(
  "../node_modules/@convex-dev/polar/dist/component/**/*.js"
);

async function setupPausedPlanWithUncertainTask() {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  t.registerComponent("workflow", workflowSchema, workflowModules);
  t.registerComponent("workflow/workpool", workpoolSchema, workpoolModules);
  t.registerComponent("polar", polarSchema, polarModules);

  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: "retry-guard-owner",
      email: "owner@example.com",
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: "Retry Guard QA",
      description: "Verify uncertain outcome resume guard",
      isDefault: true,
      entitlementSlot: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("userPlans", {
      userId,
      tier: "hobby",
      prospectsLimit: 100,
      workspacesLimit: 1,
      currentProspectsCount: 1,
      updatedAt: 1,
    });
    const prospectId = await ctx.db.insert("prospects", {
      userId,
      workspaceId,
      platform: "twitter",
      externalId: "prospect-1",
      origin: "workspace_discovery",
      status: "new",
      qualificationStatus: "qualified",
      qualifiedAt: getCurrentUTCTimestamp(),
      data: {},
      updatedAt: 1,
    });
    await ctx.db.insert("xAccounts", {
      userId,
      xUserId: "qa-x",
      username: "qa",
      accessToken: "fixture-only",
      refreshToken: "fixture-only",
      tokenType: "bearer",
      expiresAt: Number.MAX_SAFE_INTEGER,
      grantedScopes: [...X_CORE_SCOPES],
      status: "connected",
      updatedAt: 1,
    });
    const planId = await ctx.db.insert("outreachPlans", {
      userId,
      workspaceId,
      prospectId,
      status: "paused",
      strategy: {
        rationale: "Start a useful conversation.",
        valueProposition: "Relevant help",
        tone: "peer",
      },
      version: 1,
      updatedAt: 1,
    });
    const taskId = await ctx.db.insert("outreachTasks", {
      planId,
      order: 1,
      type: "comment",
      targetTweetId: "post-1",
      content: "Great point!",
      description: "Reply to post",
      timing: { type: "immediate" },
      status: "failed",
      errorMessage: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
      resultData: {
        error: {
          classification: "transient_network",
          message: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
          retryable: false,
          details: { uncertainOutcome: true, original: "Request timed out" },
        },
      },
    });
    return { planId, taskId };
  });

  const asOwner = t.withIdentity({ subject: "retry-guard-owner" });
  return { t, asOwner, ...ids };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("resumePlan uncertain outcome guard", () => {
  test("blocks resuming a paused plan when a failed task has an unconfirmed outcome", async () => {
    const { t, asOwner, planId, taskId } =
      await setupPausedPlanWithUncertainTask();

    await expect(asOwner.mutation(api.outreach.resumePlan, { planId })).rejects.toThrow(
      UNCERTAIN_OUTREACH_WRITE_MESSAGE
    );

    const state = await t.run(async (ctx) => ({
      plan: await ctx.db.get(planId),
      task: await ctx.db.get(taskId),
    }));
    expect(state.plan?.status).toBe("paused");
    expect(hasUncertainOutreachWriteOutcome(state.task?.resultData)).toBe(true);
  });

  test("clears uncertainOutcome and resumes the plan when explicitly confirmed", async () => {
    const { t, asOwner, planId, taskId } =
      await setupPausedPlanWithUncertainTask();

    await asOwner.mutation(api.outreach.resumePlan, {
      planId,
      confirmUncertainOutcome: true,
    });

    const state = await t.run(async (ctx) => ({
      plan: await ctx.db.get(planId),
      task: await ctx.db.get(taskId),
    }));
    expect(state.plan?.status).toBe("approved");
    expect(hasUncertainOutreachWriteOutcome(state.task?.resultData)).toBe(false);
    expect(state.task?.resultData).toEqual({
      error: {
        classification: "transient_network",
        message: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
        retryable: false,
        details: { uncertainOutcome: false, original: "Request timed out" },
      },
    });
  });
});
