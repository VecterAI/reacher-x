"use client";

import { useConvexAuth } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useQueryWithStatus } from "./useQueryWithStatus";
import { useViewerUserRecord } from "./useViewerUserRecord";

export function useSetupThreadDraft(threadId?: string | null) {
  const { isAuthenticated, isLoading: authLoading } = useConvexAuth();
  const { isProvisioning } = useViewerUserRecord();
  const setupDraftQuery = useQueryWithStatus(
    api.setupSessions.getSetupSessionState,
    threadId && isAuthenticated ? { threadId } : "skip"
  );

  return {
    setupDraft: setupDraftQuery.data ?? null,
    isLoading:
      Boolean(threadId) &&
      (authLoading ||
        (isAuthenticated && setupDraftQuery.isPending) ||
        (isProvisioning && setupDraftQuery.data === null)),
    error: setupDraftQuery.isError ? setupDraftQuery.error : null,
  };
}
