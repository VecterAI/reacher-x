// @vitest-environment node

import { describe, expect, test } from "vitest";
import {
  getXConnectionCompletionToast,
  isXConnectionComplete,
} from "./xConnectionHelpers";

describe("xConnectionHelpers", () => {
  test("reports success only when the account is fully connected", () => {
    const connected = {
      isConnected: true,
      status: "connected" as const,
      missingScopes: [],
    };
    expect(isXConnectionComplete(connected)).toBe(true);
    expect(getXConnectionCompletionToast(connected)).toEqual({
      kind: "success",
      title: "Connected X/Twitter account",
      description: "Your X/Twitter account is ready.",
    });
  });

  test("reports permission error instead of success when scopes are missing", () => {
    const reconnect = {
      isConnected: false,
      status: "reconnect_required" as const,
      missingScopes: ["media.write"],
    };
    expect(isXConnectionComplete(reconnect)).toBe(false);
    expect(getXConnectionCompletionToast(reconnect)).toEqual({
      kind: "error",
      title: "X/Twitter still needs permission",
      description: "Reconnect X/Twitter and approve all requested permissions.",
    });
  });

  test("reports generic reconnect error for expired or disconnected states", () => {
    const expired = {
      isConnected: false,
      status: "expired" as const,
      missingScopes: [],
    };
    expect(isXConnectionComplete(expired)).toBe(false);
    expect(getXConnectionCompletionToast(expired)).toEqual({
      kind: "error",
      title: "Unable to finish connecting X/Twitter",
      description: "Reconnect your X/Twitter account and try again.",
    });
  });
});
