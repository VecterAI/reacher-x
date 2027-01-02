import type { Doc } from "../_generated/dataModel";
import {
  getComposerLimitFromEffectiveLimit,
  inferPostLimitFromSubscriptionType,
} from "../../shared/lib/twitter/xPostTextLimit";
import { X_CORE_SCOPES, normalizeXScopes } from "./xScopes";

export type XAccountStatus =
  | "connected"
  | "expired"
  | "reconnect_required"
  | "disconnected";

export type ConnectionStyleSyncIssue = {
  key: string;
  lastError?: string;
  hasExistingStyle?: boolean;
};

export type XConnectionStatus = {
  isConnected: boolean;
  status: XAccountStatus;
  connectedAccountId?: string;
  xUserId?: string;
  screenName?: string;
  name?: string;
  profileImageUrl?: string;
  grantedScopes?: string[];
  missingScopes?: string[];
  expiresAt?: number;
  connectedAt?: number;
  xSubscriptionType?: "None" | "Basic" | "Premium" | "PremiumPlus";
  postComposerMaxLength?: number;
  postComposerCountMode?: "raw" | "x_post";
  verified?: boolean;
  styleSyncIssue?: ConnectionStyleSyncIssue;
};

export function getMissingXScopes(grantedScopes: readonly string[]): string[] {
  const granted = new Set(normalizeXScopes(grantedScopes));
  return [...X_CORE_SCOPES].filter((scope) => !granted.has(scope));
}

/** True when a row was stuck in reconnect_required solely due to a scope alias that is now satisfied. */
export function isStaleMissingScopeReconnectAccount(
  account:
    | Pick<Doc<"xAccounts">, "status" | "grantedScopes" | "lastRefreshError">
    | null
    | undefined
): boolean {
  if (!account || account.status !== "reconnect_required") {
    return false;
  }
  if (getMissingXScopes(account.grantedScopes ?? []).length > 0) {
    return false;
  }
  const lastError = account.lastRefreshError?.toLowerCase() ?? "";
  return lastError.includes("missing required scopes");
}

export function buildDisconnectedXConnectionStatus(): XConnectionStatus {
  return {
    isConnected: false,
    status: "disconnected",
    missingScopes: [...X_CORE_SCOPES],
  };
}

export function toStoredXConnectionStatus(
  account: Doc<"xAccounts"> | null | undefined
): XConnectionStatus {
  if (!account) {
    return buildDisconnectedXConnectionStatus();
  }

  const grantedScopes = normalizeXScopes(account.grantedScopes ?? []);
  const missingScopes = getMissingXScopes(grantedScopes);
  const status: XAccountStatus =
    missingScopes.length > 0
      ? "reconnect_required"
      : isStaleMissingScopeReconnectAccount(account)
        ? "connected"
        : account.status;

  const effectiveLimit = inferPostLimitFromSubscriptionType(
    account.xSubscriptionType
  );
  const composer = getComposerLimitFromEffectiveLimit(effectiveLimit);

  return {
    isConnected: status === "connected",
    status,
    connectedAccountId: String(account._id),
    xUserId: account.xUserId,
    screenName: account.username,
    name: account.displayName,
    profileImageUrl: account.profileImageUrl,
    grantedScopes,
    missingScopes,
    expiresAt: account.expiresAt,
    connectedAt:
      typeof account._creationTime === "number"
        ? account._creationTime
        : undefined,
    xSubscriptionType: account.xSubscriptionType,
    postComposerMaxLength: composer.maxLength,
    postComposerCountMode: composer.characterCountMode,
    verified: account.xVerified === true,
  };
}

export function isStoredXConnectionReadyForSetup(
  status: Pick<XConnectionStatus, "isConnected" | "status" | "missingScopes">
): boolean {
  return (
    status.isConnected &&
    status.status === "connected" &&
    (status.missingScopes?.length ?? 0) === 0
  );
}
