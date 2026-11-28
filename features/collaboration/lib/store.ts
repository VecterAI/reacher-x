import { atom } from "nanostores";
import { useStore } from "@nanostores/react";
import {
  canMemberManageAccess,
  getDefaultCapabilitiesForRole,
  getSendBehaviorForAccount,
  isSharedWorkspace,
  type AccountSharingMode,
  type ApprovalDraftKind,
  type CollaborationState,
  type ConnectedAccount,
  type MemberCapabilities,
  type ProspectEngagementReason,
  type PrototypePresetId,
  type ThreadVisibility,
  type WorkspaceMember,
  type WorkspaceRole,
} from "./types";

export const PRESET_META: Array<{
  id: PrototypePresetId;
  label: string;
  shortDescription: string;
}> = [
  {
    id: "solo_single",
    label: "Solo (1 account)",
    shortDescription: "Zero team clutter, single account per platform.",
  },
  {
    id: "solo_multi",
    label: "Solo (Multi-account)",
    shortDescription: "Multiple accounts with per-account writing style.",
  },
  {
    id: "team_owner",
    label: "Team Owner (Maya)",
    shortDescription: "Full sharing, permissions, and approval queue.",
  },
  {
    id: "team_editor",
    label: "Team Editor (Alex)",
    shortDescription:
      "Draft from Owner's account for approval, or send directly.",
  },
  {
    id: "team_viewer",
    label: "Team Viewer (Priya)",
    shortDescription: "Clean read-only view for clients or hiring managers.",
  },
];

export const COLLAB_AVATARS = {
  maya: "/media/portraits/aisha-rahman.jpg?v=a596ab8fc99d",
  alex: "/media/portraits/alex-rivera.jpg?v=593ccdaccae3",
  priya: "/media/portraits/aisha-khan.jpg?v=1b8da7a6da13",
  elena: "/media/portraits/elena-cruz.jpg?v=87cb45789639",
  marcus: "/media/portraits/marcus-lee.jpg?v=27e9997d0056",
} as const;

const MAYA_OWNER: WorkspaceMember = {
  id: "mem_maya",
  name: "Maya Chen",
  email: "maya@example.test",
  avatarUrl: COLLAB_AVATARS.maya,
  role: "owner",
  capabilities: getDefaultCapabilitiesForRole("owner"),
  joinedLabel: "Owner",
};

const ALEX_EDITOR: WorkspaceMember = {
  id: "mem_alex",
  name: "Alex Rivera",
  email: "alex@northstar.test",
  avatarUrl: COLLAB_AVATARS.alex,
  role: "editor",
  capabilities: getDefaultCapabilitiesForRole("editor"),
  joinedLabel: "Joined 4d ago",
};

const PRIYA_VIEWER: WorkspaceMember = {
  id: "mem_priya",
  name: "Priya Nair",
  email: "priya@northstar.test",
  avatarUrl: COLLAB_AVATARS.priya,
  role: "viewer",
  capabilities: getDefaultCapabilitiesForRole("viewer"),
  joinedLabel: "Joined 2d ago",
};

const MAYA_PERSONAL_X: ConnectedAccount = {
  id: "acc_maya_x",
  platform: "twitter",
  ownerMemberId: MAYA_OWNER.id,
  displayName: "Maya Chen",
  handle: "@maya_demo",
  avatarUrl: COLLAB_AVATARS.maya,
  accountType: "individual",
  label: "Personal",
  isDefault: true,
  connectedLabel: "Connected 12d ago",
  writingStyleStatus: "ready",
  writingStyleSampleCount: 48,
  writingStyleSummary: "Short, direct founder voice",
  sharingMode: "draft_approval",
};

const TEAM_HIRING_X: ConnectedAccount = {
  id: "acc_company_x",
  platform: "twitter",
  ownerMemberId: MAYA_OWNER.id,
  displayName: "Northstar Engineering",
  handle: "@northstar_eng",
  accountType: "organization",
  label: "Company",
  isDefault: false,
  connectedLabel: "Connected 5d ago",
  writingStyleStatus: "ready",
  writingStyleSampleCount: 31,
  writingStyleSummary: "Clear, crisp engineering updates",
  sharingMode: "shared_send",
};

const MAYA_LINKEDIN: ConnectedAccount = {
  id: "acc_maya_li",
  platform: "linkedin",
  ownerMemberId: MAYA_OWNER.id,
  displayName: "Maya Chen",
  handle: "@fictional-maya-chen",
  avatarUrl: COLLAB_AVATARS.maya,
  accountType: "individual",
  label: "Personal",
  isDefault: true,
  connectedLabel: "Connected 9d ago",
  writingStyleStatus: "ready",
  writingStyleSampleCount: 24,
  writingStyleSummary: "Warm, thoughtful recruiting notes",
  sharingMode: "draft_approval",
};

const ALEX_PERSONAL_X: ConnectedAccount = {
  id: "acc_alex_x",
  platform: "twitter",
  ownerMemberId: ALEX_EDITOR.id,
  displayName: "Alex Rivera",
  handle: "@alexrivera_dev",
  avatarUrl: COLLAB_AVATARS.alex,
  accountType: "individual",
  label: "Personal",
  isDefault: true,
  connectedLabel: "Connected 3d ago",
  writingStyleStatus: "ready",
  writingStyleSampleCount: 19,
  writingStyleSummary: "Friendly, concise developer outreach",
  sharingMode: "private",
};

const ALEX_PERSONAL_LI: ConnectedAccount = {
  id: "acc_alex_li",
  platform: "linkedin",
  ownerMemberId: ALEX_EDITOR.id,
  displayName: "Alex Rivera",
  handle: "@alex-rivera-eng",
  avatarUrl: COLLAB_AVATARS.alex,
  accountType: "individual",
  label: "Personal",
  isDefault: true,
  connectedLabel: "Connected 3d ago",
  writingStyleStatus: "ready",
  writingStyleSampleCount: 15,
  writingStyleSummary: "Concise hiring follow-ups",
  sharingMode: "private",
};

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeHandle(input: string): string {
  return input.trim().toLowerCase().replace(/^@/, "");
}

export function createPresetState(
  presetId: PrototypePresetId
): CollaborationState {
  if (presetId === "solo_single") {
    return {
      presetId,
      workspaceName: "Hiring - frontend engineer",
      currentMemberId: MAYA_OWNER.id,
      members: [MAYA_OWNER],
      pendingInvites: [],
      inviteLink: {
        enabled: false,
        role: "viewer",
        url: "https://app.reacherx.com/join/wk_hiring_fe_9x4k",
      },
      accounts: [
        { ...MAYA_PERSONAL_X, sharingMode: "private" },
        { ...MAYA_LINKEDIN, sharingMode: "private" },
      ],
      workspaceDefaultAccountIds: {
        twitter: MAYA_PERSONAL_X.id,
        linkedin: MAYA_LINKEDIN.id,
      },
      planAccountIds: {},
      prospectAssignees: {},
      threadVisibility: {},
      drafts: [],
      messages: [],
      agentMessages: [],
    };
  }

  if (presetId === "solo_multi") {
    return {
      presetId,
      workspaceName: "Hiring - frontend engineer",
      currentMemberId: MAYA_OWNER.id,
      members: [MAYA_OWNER],
      pendingInvites: [],
      inviteLink: {
        enabled: false,
        role: "viewer",
        url: "https://app.reacherx.com/join/wk_hiring_fe_9x4k",
      },
      accounts: [
        { ...MAYA_PERSONAL_X, sharingMode: "private" },
        { ...TEAM_HIRING_X, sharingMode: "private" },
        { ...MAYA_LINKEDIN, sharingMode: "private" },
      ],
      workspaceDefaultAccountIds: {
        twitter: MAYA_PERSONAL_X.id,
        linkedin: MAYA_LINKEDIN.id,
      },
      planAccountIds: {},
      prospectAssignees: {},
      threadVisibility: {},
      drafts: [],
      messages: [],
      agentMessages: [],
    };
  }

  const currentMemberId =
    presetId === "team_editor"
      ? ALEX_EDITOR.id
      : presetId === "team_viewer"
        ? PRIYA_VIEWER.id
        : MAYA_OWNER.id;

  return {
    presetId,
    workspaceName: "Hiring - frontend engineer",
    currentMemberId,
    members: [MAYA_OWNER, ALEX_EDITOR, PRIYA_VIEWER],
    pendingInvites: [
      {
        id: "inv_1",
        email: "jordan@northstar.test",
        role: "editor",
        invitedByName: MAYA_OWNER.name,
        sentLabel: "Sent 1d ago",
      },
    ],
    inviteLink: {
      enabled: true,
      role: "viewer",
      url: "https://app.reacherx.com/join/wk_hiring_fe_9x4k",
    },
    accounts: [
      MAYA_PERSONAL_X,
      TEAM_HIRING_X,
      MAYA_LINKEDIN,
      ALEX_PERSONAL_X,
      ALEX_PERSONAL_LI,
    ],
    workspaceDefaultAccountIds: {
      twitter: MAYA_PERSONAL_X.id,
      linkedin: MAYA_LINKEDIN.id,
    },
    planAccountIds: {},
    prospectAssignees: {
      use_case_demo_candidates_1: [
        { memberId: MAYA_OWNER.id, reason: "plan_draft" },
        { memberId: ALEX_EDITOR.id, reason: "assigned" },
      ],
      use_case_demo_candidates_7: [
        { memberId: ALEX_EDITOR.id, reason: "draft_dm" },
      ],
      use_case_demo_candidates_3: [
        { memberId: MAYA_OWNER.id, reason: "plan_draft" },
        { memberId: ALEX_EDITOR.id, reason: "draft_dm" },
        { memberId: PRIYA_VIEWER.id, reason: "assigned" },
      ],
      use_case_demo_candidates_2: [
        { memberId: MAYA_OWNER.id, reason: "outreach" },
      ],
      use_case_demo_audience_1: [
        { memberId: MAYA_OWNER.id, reason: "plan_draft" },
        { memberId: ALEX_EDITOR.id, reason: "assigned" },
      ],
      use_case_demo_audience_2: [
        { memberId: ALEX_EDITOR.id, reason: "draft_dm" },
      ],
    },
    threadVisibility: {
      [TEAM_GROUP_THREAD_BASE_ID]: "shared",
    },
    drafts: [
      {
        id: "draft_1",
        kind: "dm",
        prospectId: "use_case_demo_candidates_3",
        prospectName: "Hannah Schmidt",
        prospectHandle: "@hannahschmidt",
        prospectAvatarUrl: "/media/portraits/hannah-schmidt.jpg",
        platform: "twitter",
        accountId: MAYA_PERSONAL_X.id,
        draftedByMemberId: ALEX_EDITOR.id,
        message:
          "Hey Hannah, loved your updated portfolio and founding design work. We are hiring a founding designer and would love to chat for 15 mins this week.",
        status: "pending",
        createdLabel: "14m ago",
      },
      {
        id: "draft_2",
        kind: "dm",
        prospectId: "use_case_demo_candidates_7",
        prospectName: "Chloe Dupont",
        prospectHandle: "@chloedupont",
        prospectAvatarUrl: "/media/portraits/chloe-dupont.jpg",
        platform: "linkedin",
        accountId: MAYA_LINKEDIN.id,
        draftedByMemberId: ALEX_EDITOR.id,
        message:
          "Hi Chloe, saw your note about looking for a founding-engineer seat with real ownership. Would you be open to a quick chat about what we are building?",
        status: "pending",
        createdLabel: "42m ago",
        viaAgent: true,
      },
      {
        id: "draft_3",
        kind: "dm",
        prospectId: "use_case_demo_candidates_2",
        prospectName: "Kwame Mensah",
        prospectHandle: "@kwamemensah",
        prospectAvatarUrl: "/media/portraits/kwame-mensah.jpg",
        platform: "linkedin",
        accountId: MAYA_LINKEDIN.id,
        draftedByMemberId: ALEX_EDITOR.id,
        message:
          "Hi Kwame, we are hiring an early backend engineer with full systems ownership. Want to hop on a quick call this week?",
        status: "declined",
        createdLabel: "3h ago",
        resolvedLabel: "2h ago",
        resolvedByName: MAYA_OWNER.name,
      },
    ],
    messages: [],
    agentMessages: [],
  };
}

export interface ThreadMessageAuthor {
  memberId: string;
  name: string;
  role: WorkspaceRole;
  avatarUrl?: string;
}

export const TEAM_GROUP_THREAD_BASE_ID = "demo_history_team_group";

export const $collaborationPrototypeEnabled = atom<boolean>(false);
export const $shareDialogOpen = atom<boolean>(false);
export const $collaborationState = atom<CollaborationState>(
  createPresetState("solo_single")
);
export const $collaborationThreadAuthors = atom<
  Record<string, ThreadMessageAuthor>
>({});
export const $collaborationTeamThreads = atom<Record<string, string[]>>({});

export function setShareDialogOpen(open: boolean) {
  $shareDialogOpen.set(open);
}

export function registerTeamThread(
  threadId: string,
  participantMemberIds: string[]
) {
  const current = $collaborationTeamThreads.get();
  const existing = current[threadId] ?? [];
  const merged = Array.from(new Set([...existing, ...participantMemberIds]));
  $collaborationTeamThreads.set({
    ...current,
    [threadId]: merged,
  });
}

export function registerThreadMessageAuthor(
  messageId: string,
  author: ThreadMessageAuthor
) {
  $collaborationThreadAuthors.set({
    ...$collaborationThreadAuthors.get(),
    [messageId]: author,
  });
}

export function registerCurrentMemberMessageAuthor(
  threadId: string,
  messageId: string
) {
  if (!$collaborationPrototypeEnabled.get()) return;
  const state = $collaborationState.get();
  if (!isSharedWorkspace(state)) return;
  const member = state.members.find(
    (item) => item.id === state.currentMemberId
  );
  if (!member) return;
  registerThreadMessageAuthor(messageId, {
    memberId: member.id,
    name: member.name,
    role: member.role,
    avatarUrl: member.avatarUrl,
  });
  registerTeamThread(threadId, [member.id]);
}

export function getFirstTeamThreadId(): string | null {
  const threads = Object.keys($collaborationTeamThreads.get());
  return (
    threads.find((id) => id === TEAM_GROUP_THREAD_BASE_ID) ??
    threads.find((id) => id.startsWith(TEAM_GROUP_THREAD_BASE_ID)) ??
    threads[0] ??
    null
  );
}

export function setCollaborationPrototypeEnabled(enabled: boolean) {
  $collaborationPrototypeEnabled.set(enabled);
}

export function switchCollaborationPreset(presetId: PrototypePresetId) {
  $collaborationState.set(createPresetState(presetId));
}

export function resetCollaborationPreset() {
  const current = $collaborationState.get();
  $collaborationState.set(createPresetState(current.presetId));
}

export function inviteMemberByEmail(
  email: string,
  role: Exclude<WorkspaceRole, "owner">
): { ok: boolean; reason?: string } {
  const state = $collaborationState.get();
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) {
    return { ok: false, reason: "Enter a valid email address." };
  }
  const currentMember = state.members.find(
    (member) => member.id === state.currentMemberId
  );
  if (!canMemberManageAccess(currentMember)) {
    return {
      ok: false,
      reason: "You do not have permission to invite people to this workspace.",
    };
  }
  if (
    state.members.some((member) => member.email.toLowerCase() === normalized)
  ) {
    return { ok: false, reason: `${normalized} is already in this workspace.` };
  }
  if (
    state.pendingInvites.some(
      (invite) => invite.email.toLowerCase() === normalized
    )
  ) {
    return { ok: false, reason: `${normalized} already has a pending invite.` };
  }

  $collaborationState.set({
    ...state,
    pendingInvites: [
      {
        id: createId("inv"),
        email: normalized,
        role,
        invitedByName: currentMember?.name ?? "You",
        sentLabel: "Just now",
      },
      ...state.pendingInvites,
    ],
  });
  return { ok: true };
}

export function revokePendingInvite(inviteId: string) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    pendingInvites: state.pendingInvites.filter(
      (invite) => invite.id !== inviteId
    ),
  });
}

export function setInviteLinkEnabled(enabled: boolean) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    inviteLink: { ...state.inviteLink, enabled },
  });
}

export function setInviteLinkRole(role: Exclude<WorkspaceRole, "owner">) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    inviteLink: { ...state.inviteLink, role },
  });
}

export function updateWorkspaceMemberRole(
  memberId: string,
  role: WorkspaceRole
) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    members: state.members.map((member) => {
      if (member.id !== memberId || member.role === "owner") {
        return member;
      }
      return {
        ...member,
        role,
        capabilities: getDefaultCapabilitiesForRole(role),
      };
    }),
  });
}

export function updateWorkspaceMemberCapabilities(
  memberId: string,
  capabilities: MemberCapabilities
) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    members: state.members.map((member) =>
      member.id === memberId ? { ...member, capabilities } : member
    ),
  });
}

export function removeWorkspaceMember(memberId: string) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    members: state.members.filter(
      (member) => member.id !== memberId || member.role === "owner"
    ),
  });
}

const NEXT_MOCK_ACCOUNTS: Record<
  "twitter" | "linkedin",
  Array<{ displayName: string; handle: string; label: string; summary: string }>
> = {
  twitter: [
    {
      displayName: "Northstar Engineering",
      handle: "@northstar_eng",
      label: "Company",
      summary: "Clear, crisp engineering updates",
    },
    {
      displayName: "Maya Labs",
      handle: "@maya_labs",
      label: "Side project",
      summary: "Casual builder-to-builder tone",
    },
  ],
  linkedin: [
    {
      displayName: "Northstar Recruiting",
      handle: "@northstar-hiring",
      label: "Team",
      summary: "Concise hiring outreach",
    },
    {
      displayName: "Maya Chen (Advisor)",
      handle: "@maya-chen-advisor",
      label: "Advisory",
      summary: "Warm founder-to-founder notes",
    },
  ],
};

export function connectAdditionalAccount(
  platform: "twitter" | "linkedin"
): ConnectedAccount {
  const state = $collaborationState.get();
  const existingHandles = new Set(
    state.accounts.map((account) => account.handle.toLowerCase())
  );
  const candidate = NEXT_MOCK_ACCOUNTS[platform].find(
    (item) => !existingHandles.has(item.handle.toLowerCase())
  ) ?? {
    displayName:
      platform === "twitter" ? "Secondary X Account" : "Secondary LinkedIn",
    handle:
      platform === "twitter"
        ? `@account_${state.accounts.length + 1}`
        : `@profile-${state.accounts.length + 1}`,
    label: "Secondary",
    summary: "Learning from recent posts",
  };

  const ownerMember = state.members.find(
    (member) => member.id === state.currentMemberId
  );
  const isOrgAccount =
    candidate.label === "Company" || candidate.label === "Team";

  const newAccount: ConnectedAccount = {
    id: createId("acc"),
    platform,
    ownerMemberId: state.currentMemberId,
    displayName: candidate.displayName,
    handle: candidate.handle,
    avatarUrl: isOrgAccount ? undefined : ownerMember?.avatarUrl,
    accountType: isOrgAccount ? "organization" : "individual",
    label: candidate.label,
    isDefault: !state.accounts.some(
      (account) =>
        account.ownerMemberId === state.currentMemberId &&
        account.platform === platform
    ),
    connectedLabel: "Just now",
    writingStyleStatus: "learning",
    writingStyleSampleCount: 12,
    writingStyleSummary: candidate.summary,
    sharingMode: "private",
  };

  $collaborationState.set({
    ...state,
    accounts: [...state.accounts, newAccount],
  });
  return newAccount;
}

export function disconnectManagedAccount(accountId: string) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    accounts: state.accounts.filter((account) => account.id !== accountId),
  });
}

export function setAccountSharingMode(
  accountId: string,
  sharingMode: AccountSharingMode
) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    accounts: state.accounts.map((account) =>
      account.id === accountId ? { ...account, sharingMode } : account
    ),
  });
}

export function setWorkspaceDefaultAccount(
  platform: "twitter" | "linkedin",
  accountId: string
) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    workspaceDefaultAccountIds: {
      ...state.workspaceDefaultAccountIds,
      [platform]: accountId,
    },
  });
}

export function setPlanAccount(planId: string, accountId: string) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    planAccountIds: {
      ...state.planAccountIds,
      [planId]: accountId,
    },
  });
}

export function toggleProspectAssignee(
  prospectId: string,
  memberId: string,
  reason: ProspectEngagementReason = "assigned"
) {
  const state = $collaborationState.get();
  const existing = state.prospectAssignees[prospectId] ?? [];
  const hasMember = existing.some((entry) => entry.memberId === memberId);
  const nextEntries = hasMember
    ? existing.filter((entry) => entry.memberId !== memberId)
    : [...existing, { memberId, reason }];

  const nextMap = { ...state.prospectAssignees };
  if (nextEntries.length === 0) {
    delete nextMap[prospectId];
  } else {
    nextMap[prospectId] = nextEntries;
  }

  $collaborationState.set({
    ...state,
    prospectAssignees: nextMap,
  });
}

export function ensureProspectEngagement(
  prospectId: string,
  memberId: string,
  reason: ProspectEngagementReason
) {
  const state = $collaborationState.get();
  const existing = state.prospectAssignees[prospectId] ?? [];
  const match = existing.find((entry) => entry.memberId === memberId);
  const nextEntries = match
    ? existing.map((entry) =>
        entry.memberId === memberId ? { ...entry, reason } : entry
      )
    : [...existing, { memberId, reason }];

  $collaborationState.set({
    ...state,
    prospectAssignees: {
      ...state.prospectAssignees,
      [prospectId]: nextEntries,
    },
  });
}

export function setThreadVisibility(
  threadId: string,
  visibility: ThreadVisibility
) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    threadVisibility: {
      ...state.threadVisibility,
      [threadId]: visibility,
    },
  });
  if (visibility === "shared") {
    registerTeamThread(
      threadId,
      state.members.map((member) => member.id)
    );
  }
}

export function getEffectiveThreadVisibility(
  threadId: string | null | undefined,
  state = $collaborationState.get(),
  teamThreads = $collaborationTeamThreads.get()
): ThreadVisibility {
  if (!threadId || !isSharedWorkspace(state)) {
    return "private";
  }
  const explicit = state.threadVisibility[threadId];
  if (explicit) {
    return explicit;
  }
  if (
    threadId.startsWith(TEAM_GROUP_THREAD_BASE_ID) ||
    (teamThreads[threadId]?.length ?? 0) > 1
  ) {
    return "shared";
  }
  return "private";
}

export function queueApprovalDraft(args: {
  kind?: ApprovalDraftKind;
  prospectId?: string;
  planId?: string;
  taskId?: string;
  prospectName: string;
  prospectHandle: string;
  prospectAvatarUrl?: string;
  platform: "twitter" | "linkedin";
  accountId: string;
  message: string;
  viaAgent?: boolean;
}) {
  const state = $collaborationState.get();
  const trimmed = args.message.trim();
  if (!trimmed) return;

  const nextDrafts = [
    {
      id: createId("draft"),
      kind: args.kind ?? "dm",
      prospectId: args.prospectId,
      planId: args.planId,
      taskId: args.taskId,
      prospectName: args.prospectName,
      prospectHandle: args.prospectHandle,
      prospectAvatarUrl: args.prospectAvatarUrl,
      platform: args.platform,
      accountId: args.accountId,
      draftedByMemberId: state.currentMemberId,
      message: trimmed,
      status: "pending" as const,
      createdLabel: "Just now",
      viaAgent: args.viaAgent,
    },
    ...state.drafts,
  ];

  let nextAssignees = state.prospectAssignees;
  if (args.prospectId && isSharedWorkspace(state)) {
    const reason: ProspectEngagementReason =
      args.kind === "plan" ? "plan_draft" : "draft_dm";
    const existing = state.prospectAssignees[args.prospectId] ?? [];
    const hasCurrent = existing.some(
      (entry) => entry.memberId === state.currentMemberId
    );
    nextAssignees = {
      ...state.prospectAssignees,
      [args.prospectId]: hasCurrent
        ? existing.map((entry) =>
            entry.memberId === state.currentMemberId
              ? { ...entry, reason }
              : entry
          )
        : [...existing, { memberId: state.currentMemberId, reason }],
    };
  }

  $collaborationState.set({
    ...state,
    prospectAssignees: nextAssignees,
    drafts: nextDrafts,
  });
}

export function updatePendingDraft(draftId: string, message: string) {
  const trimmed = message.trim();
  if (!trimmed) return;
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    drafts: state.drafts.map((draft) =>
      draft.id === draftId && draft.status === "pending"
        ? { ...draft, message: trimmed, createdLabel: "Updated just now" }
        : draft
    ),
  });
}

export function withdrawPendingDraft(draftId: string) {
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    drafts: state.drafts.filter((draft) => draft.id !== draftId),
  });
}

export function approveApprovalDraft(draftId: string, editedMessage?: string) {
  const state = $collaborationState.get();
  const approver = state.members.find(
    (member) => member.id === state.currentMemberId
  );

  $collaborationState.set({
    ...state,
    drafts: state.drafts.map((draft) =>
      draft.id === draftId && draft.status === "pending"
        ? {
            ...draft,
            message: (editedMessage ?? draft.message).trim(),
            status: "approved",
            resolvedLabel: "Just now",
            resolvedByName: approver?.name ?? "Owner",
          }
        : draft
    ),
  });
}

export function declineApprovalDraft(draftId: string) {
  const state = $collaborationState.get();
  const approver = state.members.find(
    (member) => member.id === state.currentMemberId
  );

  $collaborationState.set({
    ...state,
    drafts: state.drafts.map((draft) =>
      draft.id === draftId && draft.status === "pending"
        ? {
            ...draft,
            status: "declined",
            resolvedLabel: "Just now",
            resolvedByName: approver?.name ?? "Owner",
          }
        : draft
    ),
  });
}

export function resubmitDeclinedDraft(draftId: string, editedMessage: string) {
  const trimmed = editedMessage.trim();
  if (!trimmed) return;
  const state = $collaborationState.get();
  $collaborationState.set({
    ...state,
    drafts: state.drafts.map((draft) =>
      draft.id === draftId && draft.status === "declined"
        ? {
            ...draft,
            message: trimmed,
            status: "pending",
            createdLabel: "Resubmitted just now",
            resolvedLabel: undefined,
            resolvedByName: undefined,
          }
        : draft
    ),
  });
}

/**
 * Shared Agent command handler backed by the exact same store actions as the UI.
 * Returns a natural response string if the prompt matched a collaboration,
 * permissions, multi-account, or approval command; returns null otherwise so
 * normal demo Agent scenarios continue handling unrelated prompts.
 */
export function runCollaborationAgentCommand(prompt: string): string | null {
  if (!$collaborationPrototypeEnabled.get()) {
    return null;
  }

  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();
  const state = $collaborationState.get();
  const currentMember = state.members.find(
    (member) => member.id === state.currentMemberId
  );

  // 1. Invite by email
  const emailMatch = trimmed.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  if (
    emailMatch &&
    (lower.includes("invite") ||
      lower.includes("share") ||
      lower.includes("add "))
  ) {
    const role: Exclude<WorkspaceRole, "owner"> = lower.includes("viewer")
      ? "viewer"
      : "editor";
    const result = inviteMemberByEmail(emailMatch[0], role);
    if (!result.ok) {
      return result.reason ?? "Could not send that invite.";
    }
    return `Invited **${emailMatch[0].toLowerCase()}** as ${role === "viewer" ? "a Viewer" : "an Editor"}. You can see them in Share and Workspace members right away.`;
  }

  // 2. Approve pending draft
  if (
    lower.includes("approve") &&
    (lower.includes("draft") ||
      lower.includes("pending") ||
      lower.includes("reply") ||
      lower.includes("message"))
  ) {
    const pendingForMe = state.drafts.find((draft) => {
      if (draft.status !== "pending") return false;
      const account = state.accounts.find((acc) => acc.id === draft.accountId);
      return (
        account?.ownerMemberId === state.currentMemberId ||
        currentMember?.role === "owner"
      );
    });
    if (!pendingForMe) {
      return "There are no pending drafts waiting for your approval right now.";
    }
    const account = state.accounts.find(
      (acc) => acc.id === pendingForMe.accountId
    );
    approveApprovalDraft(pendingForMe.id);
    return `Approved and sent the drafted reply to **${pendingForMe.prospectName}** from \`${account?.handle ?? "your account"}\`. Your Notifications badge has been updated.`;
  }

  // 3. Change account sharing mode
  const ownedSocial = state.accounts.filter(
    (acc) =>
      acc.ownerMemberId === state.currentMemberId &&
      (acc.platform === "twitter" || acc.platform === "linkedin")
  );
  const mentionedOwnedAccount = ownedSocial.find((acc) =>
    lower.includes(normalizeHandle(acc.handle))
  );
  if (
    (mentionedOwnedAccount ||
      lower.includes("my x") ||
      lower.includes("my linkedin") ||
      lower.includes("account sharing")) &&
    (lower.includes("only me") ||
      lower.includes("private") ||
      lower.includes("approval") ||
      lower.includes("direct"))
  ) {
    const target =
      mentionedOwnedAccount ??
      (lower.includes("linkedin")
        ? ownedSocial.find((acc) => acc.platform === "linkedin")
        : ownedSocial[0]);
    if (!target) {
      return "You do not have a connected social account to update here.";
    }
    const mode: AccountSharingMode =
      lower.includes("private") || lower.includes("only me")
        ? "private"
        : lower.includes("direct")
          ? "shared_send"
          : "draft_approval";
    setAccountSharingMode(target.id, mode);
    const label =
      mode === "private"
        ? "Only me"
        : mode === "shared_send"
          ? "Can send directly"
          : "Draft for my approval";
    return `Updated \`${target.handle}\` workspace access to **${label}**. Your credentials stay private.`;
  }

  // 4. Draft from a specific account handle
  const mentionedAnyAccount = state.accounts.find(
    (acc) =>
      (acc.platform === "twitter" || acc.platform === "linkedin") &&
      lower.includes(normalizeHandle(acc.handle))
  );
  if (
    mentionedAnyAccount &&
    (lower.includes("draft") ||
      lower.includes("reply") ||
      lower.includes("send"))
  ) {
    const behavior = getSendBehaviorForAccount(
      mentionedAnyAccount,
      currentMember,
      state.members
    );
    if (behavior.kind === "blocked") {
      return behavior.reason;
    }
    const sampleText =
      "Hey! Saw your recent frontend work and thought it lined up closely with what we are building. Open to a quick 15-min chat this week?";
    if (behavior.kind === "approval_required") {
      queueApprovalDraft({
        prospectName: "Elena Rostova",
        prospectHandle: "@elena_ui",
        platform:
          mentionedAnyAccount.platform === "linkedin" ? "linkedin" : "twitter",
        accountId: mentionedAnyAccount.id,
        message: sampleText,
        viaAgent: true,
      });
      return `Drafted a reply in \`${mentionedAnyAccount.handle}\`'s writing style and sent it to **${behavior.approverName}** for approval in Notifications.`;
    }
    return `Sent a reply from \`${mentionedAnyAccount.handle}\` matching its writing style (${mentionedAnyAccount.writingStyleSummary ?? "learned style"}).`;
  }

  return null;
}

export interface CollaborationAgentTurnResult {
  handled: boolean;
  reply?: string;
}

/**
 * Shared Agent turn handler for group threads, Viewer read-only Q&A, and
 * collaboration commands backed by the same store as the UI.
 */
export function handleCollaborationAgentTurn(args: {
  threadId: string;
  prompt: string;
}): CollaborationAgentTurnResult {
  if (!$collaborationPrototypeEnabled.get()) {
    return { handled: false };
  }

  const state = $collaborationState.get();
  const currentMember = state.members.find(
    (member) => member.id === state.currentMemberId
  );
  const trimmed = args.prompt.trim();
  const lower = trimmed.toLowerCase();
  const isSharedThread =
    isSharedWorkspace(state) &&
    getEffectiveThreadVisibility(args.threadId, state) === "shared";
  const explicitlyAddressesAgent =
    /\b@?agent\b/i.test(trimmed) ||
    lower.includes("△") ||
    lower.startsWith("summarize") ||
    lower.startsWith("compare") ||
    lower.startsWith("who ") ||
    lower.startsWith("what ") ||
    lower.startsWith("how ");

  // Viewer behavior: allow comments and read-only questions, never mutate.
  if (currentMember?.role === "viewer") {
    const looksLikeMutation =
      /\b(send|dm|message|reply|invite|share|approve|decline|delete|archive|create plan|generate plan|assign)\b/i.test(
        lower
      );
    if (isSharedThread && !explicitlyAddressesAgent && !looksLikeMutation) {
      return { handled: true };
    }
    if (looksLikeMutation) {
      return {
        handled: true,
        reply:
          "I saved your note here for Maya or Alex to act on, since you have view-only access to this workspace. You can still ask me to summarize candidates or compare notes anytime.",
      };
    }
    return {
      handled: true,
      reply:
        "Here is a quick read-only recap: **Viktor Halasz** and **Laura Jiménez** are the highest-scoring matches this week, and 2 drafts are currently waiting for Maya's approval before anything sends.",
    };
  }

  // First try direct collaboration commands (work in private or shared threads).
  const commandReply = runCollaborationAgentCommand(trimmed);
  if (commandReply) {
    return { handled: true, reply: commandReply };
  }

  // In a shared team thread, teammate-to-teammate comments without @Agent
  // stay quiet so the Agent does not interrupt human discussion.
  if (isSharedThread && !explicitlyAddressesAgent) {
    return { handled: true };
  }

  // In a shared thread when @Agent IS addressed for general help, answer concisely.
  if (isSharedThread && explicitlyAddressesAgent) {
    return {
      handled: true,
      reply:
        "Got it. I checked the shared workspace context and kept this thread synced for everyone here. Mention an account handle like `@maya_demo` or `@northstar_eng` if you want me to draft from a specific voice.",
    };
  }

  return { handled: false };
}

export function useCollaborationPrototype() {
  const active = useStore($collaborationPrototypeEnabled);
  const shareDialogOpen = useStore($shareDialogOpen);
  const state = useStore($collaborationState);
  const threadAuthors = useStore($collaborationThreadAuthors);
  const teamThreads = useStore($collaborationTeamThreads);
  const currentMember = state.members.find(
    (member) => member.id === state.currentMemberId
  );
  const isShared = isSharedWorkspace(state);
  const pendingApprovalsForMe = state.drafts.filter((draft) => {
    if (draft.status !== "pending") return false;
    const account = state.accounts.find((acc) => acc.id === draft.accountId);
    return (
      account?.ownerMemberId === state.currentMemberId ||
      currentMember?.role === "owner"
    );
  });
  const myPendingDrafts = state.drafts.filter(
    (draft) =>
      draft.status === "pending" &&
      draft.draftedByMemberId === state.currentMemberId
  );
  const myDeclinedDrafts = state.drafts.filter(
    (draft) =>
      draft.status === "declined" &&
      draft.draftedByMemberId === state.currentMemberId
  );

  return {
    active,
    shareDialogOpen,
    state,
    threadAuthors,
    teamThreads,
    currentMember,
    isShared,
    pendingApprovalsForMe,
    myPendingDrafts,
    myDeclinedDrafts,
  };
}
