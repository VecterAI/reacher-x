/// <reference types="vite/client" />
// @vitest-environment node

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import workflowComponentSchema from "../node_modules/@convex-dev/workflow/dist/component/schema.js";
import workpoolComponentSchema from "../node_modules/@convex-dev/workpool/dist/component/schema.js";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createOutreachPlan } from "./lib/outreachCore";
import {
  UNCERTAIN_CONNECTION_REQUEST_MESSAGE,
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

/** Fail after the client has handed the message to the provider. */
function failAfterDispatch(error: unknown) {
  return async (args: { onDispatch?: () => void }) => {
    args.onDispatch?.();
    throw error;
  };
}

async function executeSeededDm(
  t: ReturnType<typeof createTest>,
  seeded: Awaited<ReturnType<typeof seedLinkedInOutreach>>
) {
  const result = await t.action(internal.outreachActions.executeDmTask, {
    taskId: seeded.taskId,
    planId: seeded.planId,
    executionGeneration: 0,
  });
  const { task, monitors } = await t.run(async (ctx) => ({
    task: await ctx.db.get("outreachTasks", seeded.taskId),
    monitors: await ctx.db.query("outreachRecoveryMonitors").collect(),
  }));
  return { result, task, monitors };
}

async function seedConversation(
  t: ReturnType<typeof createTest>,
  seeded: Awaited<ReturnType<typeof seedLinkedInOutreach>>,
  overrides: { accountId?: string; prospectId?: Id<"prospects"> } = {}
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("platformConversations", {
      userId: seeded.userId,
      workspaceId: seeded.workspaceId,
      prospectId: seeded.prospectId,
      platform: "linkedin",
      conversationId: "cached-chat-1",
      accountId: "linkedin-account-1",
      updatedAt: 1,
      ...overrides,
    });
  });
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
      dispatched: true,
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
        dispatched: true,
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
      unipile.startChat.mockImplementation(failAfterDispatch(error));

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
    ).rejects.toThrow(UNCERTAIN_CONNECTION_REQUEST_MESSAGE);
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

describe("LinkedIn send access basis", () => {
  test("does not silently send an InMail to a non-connection even when can_send_inmail is true", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "no-silent-inmail");
    unipile.getProfile.mockResolvedValue({
      ...notConnectedProfile(),
      can_send_inmail: true,
    });
    unipile.sendInvitation.mockResolvedValue({
      invitation_id: "inv-connect-first",
    });

    const { result } = await executeSeededDm(t, seeded);

    expect(result).toMatchObject({ success: false, recoveryStarted: true });
    expect(unipile.startChat).not.toHaveBeenCalled();
    expect(unipile.sendInvitation).toHaveBeenCalledTimes(1);
  });

  test("starts a standard chat for a connected prospect", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "connected-chat");
    unipile.getProfile.mockResolvedValue({
      ...notConnectedProfile(),
      is_relationship: true,
      can_send_inmail: true,
    });

    const { result } = await executeSeededDm(t, seeded);

    expect(result).toMatchObject({ success: true });
    expect(unipile.startChat).toHaveBeenCalledTimes(1);
  });

  test("a failed attachment download is a plain failure", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "attachment-download");
    unipile.listChats.mockResolvedValue([{ id: "existing-chat-1" }]);
    unipile.sendChat.mockRejectedValue(
      new Error("Failed to fetch attachment: 404")
    );

    const { task } = await executeSeededDm(t, seeded);

    expect(task?.status).toBe("failed");
    expect(hasUncertainOutreachWriteOutcome(task?.resultData)).toBe(false);
  });
});

describe("LinkedIn panel and send use the same conversation access", () => {
  const openPanel = (
    t: ReturnType<typeof createTest>,
    suffix: string,
    prospectId: Id<"prospects">
  ) =>
    t
      .withIdentity({ subject: `linkedin-eligibility-${suffix}` })
      .action(api.linkedin.getLinkedInConversationPanelContext, { prospectId });

  test("a cached conversation stays open for an unconnected prospect", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "cached-chat");
    await seedConversation(t, seeded);

    const panel = await openPanel(t, "cached-chat", seeded.prospectId);
    expect(panel?.eligibility.enabled).toBe(true);

    await executeSeededDm(t, seeded);
    expect(unipile.sendChat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ chatId: "cached-chat-1" })
    );
    expect(unipile.getProfile).not.toHaveBeenCalled();
  });

  test("a chat without the optional attendee provider id counts as existing", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "no-attendee-id");
    unipile.listChats.mockResolvedValue([{ id: "existing-chat-1" }]);

    const panel = await openPanel(t, "no-attendee-id", seeded.prospectId);
    expect(panel?.eligibility.enabled).toBe(true);

    const { result } = await executeSeededDm(t, seeded);
    expect(result).toMatchObject({
      success: true,
      conversationId: "existing-chat-1",
    });
  });

  test("a failed relationship lookup leaves the composer off with an unknown reason", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "lookup-failure");
    unipile.getProfile.mockRejectedValue(new Error("request timed out"));

    const panel = await openPanel(t, "lookup-failure", seeded.prospectId);
    expect(panel?.eligibility).toMatchObject({
      enabled: false,
      reasonCode: "unknown",
    });
  });

  test("a conversation from another LinkedIn account grants no access", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "other-account");
    await seedConversation(t, seeded, { accountId: "linkedin-account-old" });

    const panel = await openPanel(t, "other-account", seeded.prospectId);
    expect(panel?.eligibility).toMatchObject({
      enabled: false,
      reasonCode: "not_allowed",
    });
    await executeSeededDm(t, seeded);
    expect(unipile.sendChat).not.toHaveBeenCalled();
  });

  test("a new chat does not inherit another account's messages", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "old-history");
    await seedConversation(t, seeded, { accountId: "linkedin-account-old" });
    await t.run(async (ctx) => {
      await ctx.db.insert("platformConversationMessages", {
        userId: seeded.userId,
        prospectId: seeded.prospectId,
        platform: "linkedin",
        conversationId: "cached-chat-1",
        messageId: "old-message-1",
        text: "Sent from the previous account.",
        direction: "sent",
        createdAtMs: 1,
        updatedAt: 1,
      });
    });
    unipile.getProfile.mockResolvedValue({
      ...notConnectedProfile(),
      is_relationship: true,
    });

    const { result } = await executeSeededDm(t, seeded);
    expect(result).toMatchObject({ conversationId: "new-chat-1" });

    const messages = await t.run(async (ctx) =>
      ctx.db.query("platformConversationMessages").collect()
    );
    expect(
      messages.map((message) => [message.conversationId, message.messageId])
    ).toEqual([
      ["cached-chat-1", "old-message-1"],
      ["new-chat-1", "message-1"],
    ]);
  });

  test("a conversation id from another prospect is not used", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "other-prospect");
    const other = await seedLinkedInOutreach(t, "other-prospect-owner");
    await seedConversation(t, seeded, { prospectId: other.prospectId });

    await expect(
      t
        .withIdentity({ subject: "linkedin-eligibility-other-prospect" })
        .action(api.linkedin.sendLinkedInMessage, {
          prospectId: seeded.prospectId,
          conversationId: "cached-chat-1",
          text: "A useful observation.",
        })
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(unipile.sendChat).not.toHaveBeenCalled();
  });
});

describe("connect-first recovery", () => {
  const pausePlan = (
    t: ReturnType<typeof createTest>,
    planId: Id<"outreachPlans">
  ) => t.run(async (ctx) => ctx.db.patch(planId, { status: "paused" }));

  test("a local invitation failure keeps the original reason", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "local-invitation");
    // The account disconnects between the access check and the invitation.
    unipile.getProfile.mockImplementation(async () => {
      await t.run(async (ctx) => {
        const account = await ctx.db.query("linkedinAccounts").first();
        if (account) {
          await ctx.db.patch(account._id, { status: "reconnect_required" });
        }
      });
      return notConnectedProfile();
    });

    const { task } = await executeSeededDm(t, seeded);

    expect(unipile.sendInvitation).not.toHaveBeenCalled();
    expect(task?.resultData).toMatchObject({
      error: { classification: "not_connected" },
    });
    expect(hasUncertainOutreachWriteOutcome(task?.resultData)).toBe(false);
  });

  test("a pending request is monitored without sending another", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "pending");
    unipile.getProfile.mockResolvedValue({
      ...notConnectedProfile(),
      invitation: { type: "SENT", status: "PENDING" },
    });

    const { result, task, monitors } = await executeSeededDm(t, seeded);

    expect(result).toMatchObject({ recoveryStarted: true });
    expect(unipile.sendInvitation).not.toHaveBeenCalled();
    expect(task?.status).toBe("waiting_connection");
    expect(monitors).toMatchObject([
      { kind: "linkedin_connection_then_dm", status: "active" },
    ]);
  });

  test.each([
    {
      name: "the request did go out",
      profile: { invitation: { type: "SENT", status: "PENDING" } },
      invitations: 1,
      messages: 0,
      status: "waiting_connection",
    },
    {
      name: "the request was already accepted",
      profile: { is_relationship: true },
      invitations: 1,
      messages: 1,
      status: "completed",
    },
    {
      name: "the request never went out",
      profile: {},
      invitations: 2,
      messages: 0,
      status: "waiting_connection",
    },
  ])(
    "an unconfirmed invitation continues after the owner confirms and $name",
    async (scenario) => {
      vi.useFakeTimers();
      try {
        const t = createTest();
        const seeded = await seedLinkedInOutreach(t, "confirmed");
        unipile.sendInvitation.mockRejectedValueOnce(
          new Error("request timed out")
        );
        await executeSeededDm(t, seeded);
        await pausePlan(t, seeded.planId);

        const owner = t.withIdentity({
          subject: "linkedin-eligibility-confirmed",
        });
        await expect(
          owner.mutation(api.outreach.resumePlan, { planId: seeded.planId })
        ).rejects.toThrow(UNCERTAIN_CONNECTION_REQUEST_MESSAGE);
        await owner.mutation(api.outreach.resumePlan, {
          planId: seeded.planId,
          confirmUncertainOutcome: true,
        });

        // Stand in for the workflow starting the task again.
        await t.run(async (ctx) => {
          await ctx.db.patch(seeded.planId, { status: "executing" });
          await ctx.db.patch(seeded.taskId, { status: "executing" });
        });
        unipile.getProfile.mockResolvedValue({
          ...notConnectedProfile(),
          ...scenario.profile,
        });
        const { task } = await executeSeededDm(t, seeded);

        expect(unipile.sendInvitation).toHaveBeenCalledTimes(
          scenario.invitations
        );
        expect(unipile.startChat).toHaveBeenCalledTimes(scenario.messages);
        expect(task?.status).toBe(scenario.status);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  test("automatic recovery and the agent cannot bypass the owner", async () => {
    const t = createTest();
    const seeded = await seedLinkedInOutreach(t, "bypass");
    unipile.sendInvitation.mockRejectedValue(new Error("request timed out"));
    await executeSeededDm(t, seeded);
    await pausePlan(t, seeded.planId);
    unipile.getProfile.mockResolvedValue({
      ...notConnectedProfile(),
      is_relationship: true,
    });

    await expect(
      t.mutation(internal.outreach.setPlanLifecycleInternal, {
        planId: seeded.planId,
        action: "resume",
      })
    ).rejects.toThrow(UNCERTAIN_CONNECTION_REQUEST_MESSAGE);
    await expect(
      t.mutation(internal.outreachRecovery.resetFailedLinkedInDmForRecovery, {
        planId: seeded.planId,
        taskId: seeded.taskId,
      })
    ).resolves.toEqual({ applied: false });
    const recovery = await t.action(
      internal.outreachRecovery.recoverFailedLinkedInOutreach,
      { dryRun: false }
    );
    expect(recovery.decisions).toMatchObject([{ outcome: "requires_review" }]);
  });

  test("a superseded unconfirmed task does not hold up the plan", async () => {
    vi.useFakeTimers();
    try {
      const t = createTest();
      const seeded = await seedLinkedInOutreach(t, "superseded");
      unipile.sendInvitation.mockRejectedValue(new Error("request timed out"));
      await executeSeededDm(t, seeded);
      await pausePlan(t, seeded.planId);
      await t.run(async (ctx) =>
        ctx.db.patch(seeded.taskId, { supersededAt: 1 })
      );

      await t
        .withIdentity({ subject: "linkedin-eligibility-superseded" })
        .mutation(api.outreach.resumePlan, { planId: seeded.planId });
    } finally {
      vi.useRealTimers();
    }
  });
});
