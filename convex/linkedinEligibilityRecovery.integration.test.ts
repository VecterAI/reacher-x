/// <reference types="vite/client" />
// @vitest-environment node

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import workflowComponentSchema from "../node_modules/@convex-dev/workflow/dist/component/schema.js";
import workpoolComponentSchema from "../node_modules/@convex-dev/workpool/dist/component/schema.js";
import { api, internal } from "./_generated/api";
import { createOutreachPlan } from "./lib/outreachCore";
import {
  UNCERTAIN_OUTREACH_WRITE_MESSAGE,
  hasUncertainOutreachWriteOutcome,
} from "./lib/outreachWriteRetryCore";
import schema from "./schema";

const unipile = vi.hoisted(() => ({
  getProfile: vi.fn(),
  listChats: vi.fn(),
  sendInvitation: vi.fn(),
  sendChat: vi.fn(),
  startChat: vi.fn(),
}));

vi.mock("./lib/unipileClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/unipileClient")>();
  return {
    ...actual,
    getLinkedInUserProfile: unipile.getProfile,
    listLinkedInChatsForAttendeeOrEmpty: unipile.listChats,
    sendLinkedInInvitation: unipile.sendInvitation,
    sendLinkedInChatMessage: unipile.sendChat,
    startLinkedInChat: unipile.startChat,
  };
});

const modules = import.meta.glob("./**/*.ts");
const workflowComponentModules = import.meta.glob(
  "../node_modules/@convex-dev/workflow/dist/component/**/*.js"
);
const workpoolComponentModules = import.meta.glob(
  "../node_modules/@convex-dev/workpool/dist/component/**/*.js"
);

const TEST_STRATEGY = {
  rationale: "Verify LinkedIn relationship eligibility and recovery failures.",
  valueProposition: "Send a useful observation.",
  tone: "peer",
};

function createTest() {
  const t = convexTest(schema, modules);
  t.registerComponent(
    "workflow",
    workflowComponentSchema,
    workflowComponentModules
  );
  t.registerComponent(
    "workflow/workpool",
    workpoolComponentSchema,
    workpoolComponentModules
  );
  return t;
}

async function seedLinkedInOutreach(
  t: ReturnType<typeof createTest>,
  suffix: string
) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      workosUserId: `linkedin-eligibility-${suffix}`,
      email: `linkedin-eligibility-${suffix}@example.com`,
    });
    const workspaceId = await ctx.db.insert("workspaces", {
      userId,
      name: `LinkedIn eligibility ${suffix}`,
      description: "LinkedIn eligibility integration test",
      isDefault: true,
      entitlementSlot: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("userPlans", {
      userId,
      tier: "pro",
      prospectsLimit: -1,
      workspacesLimit: -1,
      currentProspectsCount: 0,
      updatedAt: 1,
    });
    await ctx.db.insert("linkedinAccounts", {
      userId,
      accountId: "linkedin-account-1",
      status: "connected",
      providerId: "urn:li:member:viewer-1",
      updatedAt: 1,
    });
    const prospectId = await ctx.db.insert("prospects", {
      workspaceId,
      userId,
      platform: "linkedin",
      origin: "workspace_discovery",
      externalId: `linkedin-prospect-${suffix}`,
      data: {},
      status: "in_progress",
      qualificationStatus: "qualified",
      displayName: `LinkedIn Prospect ${suffix}`,
      linkedinUserUrn: "urn:li:member:prospect-1",
      socialProfiles: {
        linkedin: {
          url: "https://www.linkedin.com/in/prospect-one",
          username: "prospect-one",
          urn: "urn:li:member:prospect-1",
        },
      },
      updatedAt: 1,
    });
    const planId = await createOutreachPlan(ctx, {
      userId,
      workspaceId,
      prospectId,
      strategy: TEST_STRATEGY,
      tasks: [
        {
          type: "dm",
          description: "Send the approved LinkedIn message.",
          timing: { type: "immediate" },
          content: "A useful observation.",
        },
      ],
    });
    const [task] = await ctx.db
      .query("outreachTasks")
      .withIndex("by_plan_order", (q) => q.eq("planId", planId))
      .collect();
    if (!task) throw new Error("Expected seeded task");
    await ctx.db.patch(planId, {
      status: "executing",
      executionGeneration: 0,
    });
    await ctx.db.patch(task._id, {
      status: "executing",
      approvalContext: { platform: "linkedin", panelMode: "approval" },
    });
    return { planId, prospectId, taskId: task._id, userId, workspaceId };
  });
}

function notConnectedProfile() {
  return {
    provider_id: "urn:li:member:prospect-1",
    public_identifier: "prospect-one",
    first_name: "LinkedIn",
    last_name: "Prospect",
    is_relationship: false,
    can_send_inmail: false,
  };
}

beforeEach(() => {
  for (const mock of Object.values(unipile)) {
    mock.mockReset();
  }
  unipile.listChats.mockResolvedValue([]);
  unipile.getProfile.mockResolvedValue(notConnectedProfile());
  unipile.sendChat.mockResolvedValue({ message_id: "message-1" });
  unipile.startChat.mockResolvedValue({
    chat_id: "new-chat-1",
    message_id: "message-1",
  });
  unipile.sendInvitation.mockResolvedValue({});
});

describe("LinkedIn message eligibility and recovery errors", () => {
  test("blocks a not-connected DM before any provider write", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "not-connected");

    const result = await t.action(
      internal.linkedin.sendLinkedInMessageForOutreachInternal,
      {
        userId: seeded.userId,
        prospectId: seeded.prospectId,
        text: "A useful observation.",
      }
    );

    expect(result).toMatchObject({
      success: false,
      classification: "not_connected",
      retryable: false,
    });
    expect(unipile.listChats).toHaveBeenCalledOnce();
    expect(unipile.getProfile).toHaveBeenCalledOnce();
    expect(unipile.sendChat).not.toHaveBeenCalled();
    expect(unipile.startChat).not.toHaveBeenCalled();
  });

  test("surfaces live profile lookup failures instead of allowing or swallowing them", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "reauth");
    unipile.getProfile.mockRejectedValue({
      body: {
        status: 401,
        type: "errors/expired_credentials",
        detail: "LinkedIn credentials expired.",
      },
    });

    const result = await t.action(
      internal.linkedin.sendLinkedInMessageForOutreachInternal,
      {
        userId: seeded.userId,
        prospectId: seeded.prospectId,
        text: "A useful observation.",
      }
    );

    expect(result).toMatchObject({
      success: false,
      classification: "reauth_required",
      status: 401,
      type: "errors/expired_credentials",
      retryable: false,
    });
    expect(unipile.sendChat).not.toHaveBeenCalled();
    expect(unipile.startChat).not.toHaveBeenCalled();
  });

  test("keeps existing conversations eligible without a relationship lookup", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "existing-chat");
    unipile.listChats.mockResolvedValue([{ id: "existing-chat-1" }]);

    const result = await t.action(
      internal.linkedin.sendLinkedInMessageForOutreachInternal,
      {
        userId: seeded.userId,
        prospectId: seeded.prospectId,
        text: "A useful observation.",
      }
    );

    expect(result).toMatchObject({
      success: true,
      conversationId: "existing-chat-1",
      messageId: "message-1",
    });
    expect(unipile.getProfile).not.toHaveBeenCalled();
    expect(unipile.sendChat).toHaveBeenCalledOnce();
  });

  test("propagates invitation failure details through connect-first recovery", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "invitation-failure");
    unipile.sendInvitation.mockRejectedValue({
      body: {
        status: 429,
        type: "errors/too_many_requests",
        detail: "LinkedIn rate limit reached.",
      },
    });

    const invitation = await t.action(
      internal.linkedin.sendLinkedInRecoveryInvitationInternal,
      {
        userId: seeded.userId,
        prospectId: seeded.prospectId,
      }
    );
    expect(invitation).toEqual({
      outcome: "failed",
      errorClass: "rate_limited",
      errorMessage: "LinkedIn rate limit reached.",
      status: 429,
      type: "errors/too_many_requests",
      retryable: true,
    });

    const recovery = await t.action(
      internal.outreachRecovery.beginLinkedInConnectionThenDmRecovery,
      {
        taskId: seeded.taskId,
        planId: seeded.planId,
        errorMessage: "A LinkedIn connection is required.",
      }
    );
    expect(recovery).toEqual({
      started: false,
      failure: {
        errorClass: "rate_limited",
        errorMessage: "LinkedIn rate limit reached.",
        status: 429,
        type: "errors/too_many_requests",
        retryable: true,
      },
    });
  });

  test("executeDmTask reports the invitation failure instead of a terminal not_connected error", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "execute-dm");
    unipile.sendInvitation.mockRejectedValue({
      body: {
        status: 429,
        type: "errors/too_many_requests",
        detail: "LinkedIn rate limit reached.",
      },
    });

    const result = await t.action(internal.outreachActions.executeDmTask, {
      taskId: seeded.taskId,
      planId: seeded.planId,
      executionGeneration: 0,
    });
    expect(result).toMatchObject({
      success: false,
      errorClass: "rate_limited",
      errorMessage: "LinkedIn rate limit reached.",
      retryable: true,
    });

    const task = await t.run(async (ctx) =>
      ctx.db.get("outreachTasks", seeded.taskId)
    );
    expect(task?.status).toBe("failed");
    expect(task?.errorMessage).toBe("LinkedIn rate limit reached.");
    expect(task?.resultData).toMatchObject({
      error: {
        classification: "rate_limited",
        message: "LinkedIn rate limit reached.",
        retryable: true,
        code: 429,
        details: "errors/too_many_requests",
      },
      platform: "linkedin",
    });
    expect(unipile.sendChat).not.toHaveBeenCalled();
    expect(unipile.startChat).not.toHaveBeenCalled();
  });

  // Fault injection at the action boundary: the provider write was dispatched
  // and then failed with an uncertain outcome. The action must dispatch once,
  // report the outcome as unconfirmed and not mark it safe to retry.
  test.each([
    {
      name: "provider 5xx",
      error: {
        body: {
          status: 503,
          type: "errors/service_unavailable",
          detail: "Service unavailable.",
        },
      },
    },
    { name: "network timeout", error: new Error("request timed out") },
  ])(
    "executeDmTask reports an unconfirmed outcome after a dispatched write fails with $name",
    async ({ error }) => {
      const t = createTest();
      const seeded = await seedLinkedInOutreach(t, "uncertain-dm");
      unipile.getProfile.mockResolvedValue({
        ...notConnectedProfile(),
        is_relationship: true,
      });
      unipile.startChat.mockRejectedValue(error);

      const result = await t.action(internal.outreachActions.executeDmTask, {
        taskId: seeded.taskId,
        planId: seeded.planId,
        executionGeneration: 0,
      });
      expect(result).toMatchObject({
        success: false,
        retryable: false,
        errorMessage: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
      });
      expect(unipile.startChat).toHaveBeenCalledTimes(1);

      const task = await t.run(async (ctx) =>
        ctx.db.get("outreachTasks", seeded.taskId)
      );
      expect(task?.status).toBe("failed");
      expect(task?.errorMessage).toBe(UNCERTAIN_OUTREACH_WRITE_MESSAGE);
      expect(hasUncertainOutreachWriteOutcome(task?.resultData)).toBe(true);
    }
  );

  test("a failed eligibility read is not reported as an unconfirmed send", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "preflight-timeout");
    unipile.getProfile.mockRejectedValue(new Error("request timed out"));

    const result = await t.action(internal.outreachActions.executeDmTask, {
      taskId: seeded.taskId,
      planId: seeded.planId,
      executionGeneration: 0,
    });

    expect(result).toMatchObject({ success: false });
    expect(result).not.toMatchObject({
      errorMessage: UNCERTAIN_OUTREACH_WRITE_MESSAGE,
    });
    const task = await t.run(async (ctx) =>
      ctx.db.get("outreachTasks", seeded.taskId)
    );
    expect(task?.status).toBe("failed");
    expect(hasUncertainOutreachWriteOutcome(task?.resultData)).toBe(false);
    expect(unipile.startChat).not.toHaveBeenCalled();
    expect(unipile.sendInvitation).not.toHaveBeenCalled();
  });

  test("an ambiguous invitation failure needs confirmation before a manual resume", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "uncertain-invitation");
    unipile.sendInvitation.mockRejectedValue(new Error("request timed out"));

    await t.action(internal.outreachActions.executeDmTask, {
      taskId: seeded.taskId,
      planId: seeded.planId,
      executionGeneration: 0,
    });
    const task = await t.run(async (ctx) => {
      await ctx.db.patch(seeded.planId, { status: "paused" });
      return await ctx.db.get("outreachTasks", seeded.taskId);
    });
    expect(hasUncertainOutreachWriteOutcome(task?.resultData)).toBe(true);

    await expect(
      t
        .withIdentity({ subject: "linkedin-eligibility-uncertain-invitation" })
        .mutation(api.outreach.resumePlan, { planId: seeded.planId })
    ).rejects.toThrow(UNCERTAIN_OUTREACH_WRITE_MESSAGE);
    expect(unipile.sendInvitation).toHaveBeenCalledTimes(1);
  });

  test("a failed relationship read keeps an existing conversation eligible", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "relationship-read");
    unipile.getProfile.mockRejectedValue(new Error("request timed out"));
    const args = { userId: seeded.userId, prospectId: seeded.prospectId };

    await expect(
      t.action(internal.linkedin.getLinkedInProspectRelationshipInternal, args)
    ).rejects.toThrow("request timed out");

    unipile.listChats.mockResolvedValue([{ id: "existing-chat-1" }]);
    await expect(
      t.action(internal.linkedin.getLinkedInProspectRelationshipInternal, args)
    ).resolves.toEqual({ status: "unknown", hasExistingConversation: true });
  });

  test("a blocked manual send keeps its user-facing reason", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "manual-send");

    await expect(
      t
        .withIdentity({ subject: "linkedin-eligibility-manual-send" })
        .action(api.linkedin.sendLinkedInMessage, {
          prospectId: seeded.prospectId,
          text: "A useful observation.",
        })
    ).rejects.toMatchObject({
      data: {
        code: "FORBIDDEN",
        message:
          "Connect with this person on LinkedIn before sending a message.",
      },
    });
    expect(unipile.startChat).not.toHaveBeenCalled();
  });
});
