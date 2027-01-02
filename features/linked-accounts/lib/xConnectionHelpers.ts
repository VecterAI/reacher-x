export type XConnectionCompletionResult = {
  isConnected: boolean;
  status?: "connected" | "expired" | "reconnect_required" | "disconnected";
  missingScopes?: string[];
};

export type XConnectionCompletionToast = {
  kind: "success" | "error";
  title: string;
  description: string;
};

/** Returns true only when X OAuth left the account fully connected. */
export function isXConnectionComplete(
  status: XConnectionCompletionResult
): boolean {
  return Boolean(status.isConnected && status.status === "connected");
}

/** Chooses the user-facing toast shown after exchanging an X OAuth callback. */
export function getXConnectionCompletionToast(
  status: XConnectionCompletionResult
): XConnectionCompletionToast {
  if (isXConnectionComplete(status)) {
    return {
      kind: "success",
      title: "Connected X/Twitter account",
      description: "Your X/Twitter account is ready.",
    };
  }

  if ((status.missingScopes?.length ?? 0) > 0) {
    return {
      kind: "error",
      title: "X/Twitter still needs permission",
      description: "Reconnect X/Twitter and approve all requested permissions.",
    };
  }

  return {
    kind: "error",
    title: "Unable to finish connecting X/Twitter",
    description: "Reconnect your X/Twitter account and try again.",
  };
}
