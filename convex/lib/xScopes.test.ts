// @vitest-environment node

import { describe, expect, test } from "vitest";
import type { Doc } from "../_generated/dataModel";
import {
  getMissingXScopes,
  isStaleMissingScopeReconnectAccount,
  toStoredXConnectionStatus,
} from "./xConnectionStateCore";
import { parseGrantedScopes } from "./xdkClient";
import {
  X_CORE_SCOPES,
  hasRequiredXScope,
  normalizeXScope,
  normalizeXScopes,
} from "./xScopes";

const SCOPES_WITH_MEDIA_ALIAS = X_CORE_SCOPES.map((scope) =>
  scope === "media.write" ? "media" : scope
);

function buildStoredAccount(
  overrides: Partial<Doc<"xAccounts">> = {}
): Doc<"xAccounts"> {
  return {
    _id: "x_account_1" as Doc<"xAccounts">["_id"],
    _creationTime: 1_700_000_000_000,
    userId: "user_1" as Doc<"xAccounts">["userId"],
    xUserId: "12345",
    username: "builder",
    accessToken: "encrypted-access",
    refreshToken: "encrypted-refresh",
    expiresAt: 1_900_000_000_000,
    grantedScopes: [...SCOPES_WITH_MEDIA_ALIAS],
    tokenType: "bearer",
    status: "reconnect_required",
    lastRefreshError: "Missing required scopes: media.write",
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("X OAuth scope normalization", () => {
  test("maps media alias to media.write and deduplicates", () => {
    expect(normalizeXScope("media")).toBe("media.write");
    expect(normalizeXScope("media.write")).toBe("media.write");
    expect(normalizeXScope(" dm.write ")).toBe("dm.write");
    expect(
      normalizeXScopes(["tweet.read", "media", "media.write", "", "dm.write"])
    ).toEqual(["tweet.read", "media.write", "dm.write"]);
    expect(hasRequiredXScope(["media"], "media.write")).toBe(true);
    expect(hasRequiredXScope(["tweet.read"], "media.write")).toBe(false);
  });

  test("parseGrantedScopes normalizes media alias from token payloads", () => {
    const parsed = parseGrantedScopes({
      access_token: "token",
      token_type: "bearer",
      expires_in: 7200,
      scope: "tweet.read media dm.write offline.access",
    });

    expect(parsed).toEqual([
      "tweet.read",
      "media.write",
      "dm.write",
      "offline.access",
    ]);
  });

  test("getMissingXScopes accepts media alias while flagging genuinely missing scopes", () => {
    expect(getMissingXScopes(SCOPES_WITH_MEDIA_ALIAS)).toEqual([]);

    const missingDm = SCOPES_WITH_MEDIA_ALIAS.filter(
      (scope) => scope !== "dm.write"
    );
    expect(getMissingXScopes(missingDm)).toEqual(["dm.write"]);

    const missingMedia = X_CORE_SCOPES.filter(
      (scope) => scope !== "media.write"
    );
    expect(getMissingXScopes(missingMedia)).toEqual(["media.write"]);
  });

  test("toStoredXConnectionStatus resolves stale media.write reconnect rows as connected", () => {
    const staleRow = buildStoredAccount();
    expect(isStaleMissingScopeReconnectAccount(staleRow)).toBe(true);

    const status = toStoredXConnectionStatus(staleRow);
    expect(status.status).toBe("connected");
    expect(status.isConnected).toBe(true);
    expect(status.missingScopes).toEqual([]);
    expect(status.grantedScopes).toContain("media.write");
    expect(status.grantedScopes).not.toContain("media");
  });

  test("toStoredXConnectionStatus preserves real reconnect_required states", () => {
    const invalidTokenRow = buildStoredAccount({
      lastRefreshError: "Value passed for the token was invalid.",
    });
    expect(isStaleMissingScopeReconnectAccount(invalidTokenRow)).toBe(false);
    expect(toStoredXConnectionStatus(invalidTokenRow).status).toBe(
      "reconnect_required"
    );
    expect(toStoredXConnectionStatus(invalidTokenRow).isConnected).toBe(false);

    const missingDmRow = buildStoredAccount({
      grantedScopes: SCOPES_WITH_MEDIA_ALIAS.filter(
        (scope) => scope !== "dm.write"
      ),
      lastRefreshError: "Missing required scopes: dm.write",
    });
    expect(isStaleMissingScopeReconnectAccount(missingDmRow)).toBe(false);
    const dmStatus = toStoredXConnectionStatus(missingDmRow);
    expect(dmStatus.status).toBe("reconnect_required");
    expect(dmStatus.isConnected).toBe(false);
    expect(dmStatus.missingScopes).toEqual(["dm.write"]);
  });
});
