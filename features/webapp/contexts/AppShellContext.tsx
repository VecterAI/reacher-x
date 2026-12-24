"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import { api } from "@/convex/_generated/api";
import { usePreferredShellQueryArgs } from "@/shared/hooks/usePreferredShellQueryArgs";
import { useQueryWithStatus } from "@/shared/hooks/useQueryWithStatus";

function useAppShellStateSubscription() {
  const { isAuthenticated } = useConvexAuth();
  const preferredShellQueryArgs = usePreferredShellQueryArgs();

  return useQueryWithStatus(
    api.shell.getAppShellState,
    isAuthenticated ? preferredShellQueryArgs : "skip"
  );
}

type AppShellQueryResult = ReturnType<typeof useAppShellStateSubscription>;

const AppShellContext = createContext<AppShellQueryResult | null>(null);

/**
 * Holds the single shared `api.shell.getAppShellState` subscription for the
 * authenticated webapp chrome so Header, Sidebar, guards, and alerts share
 * one reactive query result.
 */
export function AppShellProvider({ children }: { children: ReactNode }) {
  const shellStateQuery = useAppShellStateSubscription();

  return (
    <AppShellContext.Provider value={shellStateQuery}>
      {children}
    </AppShellContext.Provider>
  );
}

/**
 * Reads the shared `api.shell.getAppShellState` query result. Falls back to a
 * direct subscription only when rendered outside `AppShellProvider` (such as
 * isolated component tests).
 */
export function useAppShellState(): AppShellQueryResult {
  const context = useContext(AppShellContext);
  const { isAuthenticated } = useConvexAuth();
  const preferredShellQueryArgs = usePreferredShellQueryArgs();
  const fallbackQuery = useQueryWithStatus(
    api.shell.getAppShellState,
    context === null && isAuthenticated ? preferredShellQueryArgs : "skip"
  );

  return context ?? fallbackQuery;
}
