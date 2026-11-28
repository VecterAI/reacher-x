export type WorkspaceRole = "owner" | "editor" | "viewer";

export type AccountPlatform = "twitter" | "linkedin";

export type AccountSharingMode = "private" | "draft_approval" | "shared_send";

export type WritingStyleStatus = "ready" | "learning" | "not_started";

export interface MemberCapabilities {
  canInviteMembers: boolean;
  canEditSettings: boolean;
  requireApprovalToSend: boolean;
}

export interface WorkspaceMember {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  role: WorkspaceRole;
  capabilities: MemberCapabilities;
  joinedLabel: string;
}

export interface WorkspaceInvite {
  id: string;
  email: string;
  role: Exclude<WorkspaceRole, "owner">;
  invitedByName: string;
  sentLabel: string;
}

export interface WorkspaceInviteLink {
  enabled: boolean;
  role: Exclude<WorkspaceRole, "owner">;
  url: string;
}

export interface ConnectedAccount {
  id: string;
  platform: AccountPlatform;
  ownerMemberId: string;
  displayName: string;
  handle: string;
  avatarUrl?: string;
  accountType?: "individual" | "organization";
  label?: string;
  isDefault: boolean;
  connectedLabel: string;
  writingStyleStatus: WritingStyleStatus;
  writingStyleSampleCount: number;
  writingStyleSummary?: string;
  sharingMode: AccountSharingMode;
}

export type ApprovalDraftStatus = "pending" | "approved" | "declined";

export type ApprovalDraftKind = "dm" | "plan" | "task";

export interface ApprovalDraft {
  id: string;
  kind?: ApprovalDraftKind;
  prospectId?: string;
  planId?: string;
  taskId?: string;
  prospectName: string;
  prospectHandle: string;
  prospectAvatarUrl?: string;
  platform: "twitter" | "linkedin";
  accountId: string;
  draftedByMemberId: string;
  message: string;
  status: ApprovalDraftStatus;
  createdLabel: string;
  resolvedLabel?: string;
  resolvedByName?: string;
  viaAgent?: boolean;
}

export type ProspectEngagementReason =
  | "assigned"
  | "plan_draft"
  | "draft_dm"
  | "outreach";

export interface ProspectAssigneeEntry {
  memberId: string;
  reason: ProspectEngagementReason;
}

export function formatProspectEngagementReason(
  reason: ProspectEngagementReason
): string {
  switch (reason) {
    case "assigned":
      return "Assigned";
    case "plan_draft":
      return "Drafted plan";
    case "draft_dm":
      return "Drafted DM";
    case "outreach":
      return "Reaching out";
  }
}

export type ThreadVisibility = "private" | "shared";

export interface OutreachMessage {
  id: string;
  direction: "inbound" | "outbound";
  text: string;
  timestampLabel: string;
  sentFromAccountId?: string;
  authoredByName?: string;
  approvedByName?: string;
  status?: "sent" | "pending_approval";
}

export interface AgentActionLog {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestampLabel: string;
  actionSummary?: string;
}

export type PrototypePresetId =
  | "solo_single"
  | "solo_multi"
  | "team_owner"
  | "team_editor"
  | "team_viewer";

export interface CollaborationState {
  presetId: PrototypePresetId;
  workspaceName: string;
  currentMemberId: string;
  members: WorkspaceMember[];
  pendingInvites: WorkspaceInvite[];
  inviteLink: WorkspaceInviteLink;
  accounts: ConnectedAccount[];
  workspaceDefaultAccountIds: Partial<Record<"twitter" | "linkedin", string>>;
  planAccountIds: Record<string, string>;
  prospectAssignees: Record<string, ProspectAssigneeEntry[]>;
  threadVisibility: Record<string, ThreadVisibility>;
  drafts: ApprovalDraft[];
  messages: OutreachMessage[];
  agentMessages: AgentActionLog[];
}

export type SendBehavior =
  | { kind: "direct"; reason: string }
  | { kind: "approval_required"; approverName: string; reason: string }
  | { kind: "blocked"; reason: string };

/**
 * Default capability presets for each base workspace role.
 * Pros can override individual flags on Editors without inventing extra roles.
 */
export function getDefaultCapabilitiesForRole(
  role: WorkspaceRole
): MemberCapabilities {
  if (role === "owner") {
    return {
      canInviteMembers: true,
      canEditSettings: true,
      requireApprovalToSend: false,
    };
  }
  if (role === "editor") {
    return {
      canInviteMembers: false,
      canEditSettings: false,
      requireApprovalToSend: false,
    };
  }
  return {
    canInviteMembers: false,
    canEditSettings: false,
    requireApprovalToSend: true,
  };
}

export function hasCustomCapabilities(member: WorkspaceMember): boolean {
  if (member.role !== "editor") {
    return false;
  }
  const defaults = getDefaultCapabilitiesForRole(member.role);
  return (
    member.capabilities.canInviteMembers !== defaults.canInviteMembers ||
    member.capabilities.canEditSettings !== defaults.canEditSettings ||
    member.capabilities.requireApprovalToSend !== defaults.requireApprovalToSend
  );
}

export function canMemberManageAccess(
  member: WorkspaceMember | undefined
): boolean {
  if (!member) return false;
  return member.role === "owner" || member.capabilities.canInviteMembers;
}

export function canMemberWrite(member: WorkspaceMember | undefined): boolean {
  if (!member) return false;
  return member.role === "owner" || member.role === "editor";
}

export function isSharedWorkspace(state: CollaborationState): boolean {
  return state.members.length > 1 || state.pendingInvites.length > 0;
}

/**
 * Returns accounts the current member can either send from directly or draft from.
 */
export function getUsableSocialAccountsForMember(
  accounts: ConnectedAccount[],
  member: WorkspaceMember | undefined
): ConnectedAccount[] {
  if (!member) return [];
  const socialAccounts = accounts.filter(
    (account) =>
      account.platform === "twitter" || account.platform === "linkedin"
  );
  if (member.role === "viewer") {
    return [];
  }
  return socialAccounts.filter((account) => {
    if (account.ownerMemberId === member.id) {
      return true;
    }
    return (
      account.sharingMode === "draft_approval" ||
      account.sharingMode === "shared_send"
    );
  });
}

/**
 * Resolves whether sending from a given account happens immediately or enters
 * the account owner's approval queue.
 */
export function getSendBehaviorForAccount(
  account: ConnectedAccount | undefined,
  member: WorkspaceMember | undefined,
  members: WorkspaceMember[]
): SendBehavior {
  if (!member || member.role === "viewer") {
    return {
      kind: "blocked",
      reason: "You have view-only access to this workspace.",
    };
  }
  if (!account) {
    return {
      kind: "blocked",
      reason: "Connect an account to send outreach.",
    };
  }

  const owner = members.find((item) => item.id === account.ownerMemberId);
  const ownerName = owner?.name ?? "the account owner";

  if (account.ownerMemberId === member.id) {
    if (member.capabilities.requireApprovalToSend) {
      const workspaceOwner = members.find((item) => item.role === "owner");
      const approverName = workspaceOwner?.name ?? "the workspace owner";
      return {
        kind: "approval_required",
        approverName,
        reason: `${approverName} reviews your messages before they send.`,
      };
    }
    return { kind: "direct", reason: "Sends immediately from your account." };
  }

  if (account.sharingMode === "private") {
    return {
      kind: "blocked",
      reason: `${ownerName} keeps this account private.`,
    };
  }

  if (
    account.sharingMode === "draft_approval" ||
    member.capabilities.requireApprovalToSend
  ) {
    return {
      kind: "approval_required",
      approverName: ownerName,
      reason: `${ownerName} will review before this sends from ${account.handle}.`,
    };
  }

  return {
    kind: "direct",
    reason: `Shared send enabled by ${ownerName}.`,
  };
}

export function formatRoleLabel(role: WorkspaceRole): string {
  switch (role) {
    case "owner":
      return "Owner";
    case "editor":
      return "Editor";
    case "viewer":
      return "Viewer";
  }
}

export function formatSharingModeLabel(mode: AccountSharingMode): string {
  switch (mode) {
    case "private":
      return "Only me";
    case "draft_approval":
      return "Needs approval";
    case "shared_send":
      return "Can send";
  }
}

/**
 * Perspective-aware access description shown to teammates viewing an account
 * owned by someone else.
 */
export function formatTeammateAccountAccessLabel(
  mode: AccountSharingMode,
  ownerName?: string
): string {
  const firstName = ownerName?.trim().split(/\s+/)[0];
  switch (mode) {
    case "private":
      return "Private";
    case "draft_approval":
      return firstName ? `Needs ${firstName}'s approval` : "Needs approval";
    case "shared_send":
      return "Can send";
  }
}
