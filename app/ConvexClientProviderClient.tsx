"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ConvexProviderWithAuth } from "convex/react";
import {
  AuthKitProvider,
  useAuth as useWorkosAuth,
} from "@workos-inc/authkit-nextjs/components";
import type { NoUserInfo, UserInfo } from "@workos-inc/authkit-nextjs";
import posthog from "posthog-js";
import { convex } from "@/shared/lib/convex";
import {
  clearAuthHintCookie,
  type ConvexAuthTokenTelemetryEvent,
  fetchConvexAccessToken,
  hasAuthHintCookie,
  syncConvexAuthSession,
} from "@/shared/lib/auth/convexAccessToken";

export type AuthKitInitialAuth = Omit<UserInfo | NoUserInfo, "accessToken">;

const ANONYMOUS_INITIAL_AUTH: AuthKitInitialAuth = { user: null };

function captureAuthTokenTelemetry(event: ConvexAuthTokenTelemetryEvent) {
  if (typeof window === "undefined" || !posthog.__loaded) {
    return;
  }

  const { event: eventName, ...properties } = event;
  posthog.capture(eventName, properties);
}

export function ConvexClientProviderClient({
  children,
  initialAuth,
}: {
  children: ReactNode;
  initialAuth: AuthKitInitialAuth;
}) {
  useEffect(() => {
    if (initialAuth.user) {
      document.documentElement.dataset.rxSignedIn = "1";
    }
  }, [initialAuth.user]);

  return (
    <AuthKitProvider initialAuth={initialAuth}>
      <ConvexProviderWithAuth client={convex} useAuth={useAuthFromWorkos}>
        {children}
      </ConvexProviderWithAuth>
    </AuthKitProvider>
  );
}

function PublicSessionHydrator() {
  const { getAuth, loading, user } = useWorkosAuth();
  const attemptedRef = useRef(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (attemptedRef.current) {
      return;
    }

    if (!hasAuthHintCookie()) {
      delete document.documentElement.dataset.rxSignedIn;
      return;
    }

    document.documentElement.dataset.rxSignedIn = "1";
    attemptedRef.current = true;
    void Promise.resolve(getAuth()).finally(() => {
      setHydrated(true);
    });
  }, [getAuth]);

  useEffect(() => {
    if (user) {
      document.documentElement.dataset.rxSignedIn = "1";
      return;
    }

    if (hydrated && !loading) {
      delete document.documentElement.dataset.rxSignedIn;
      clearAuthHintCookie();
    }
  }, [hydrated, loading, user]);

  return null;
}

/**
 * Marketing-route client auth boundary. Renders synchronously as anonymous for
 * static PPR HTML, and hydrates signed-in visitors only when an auth hint
 * cookie is present.
 */
export function PublicConvexClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <AuthKitProvider initialAuth={ANONYMOUS_INITIAL_AUTH}>
      <PublicSessionHydrator />
      <ConvexProviderWithAuth client={convex} useAuth={useAuthFromWorkos}>
        {children}
      </ConvexProviderWithAuth>
    </AuthKitProvider>
  );
}

function useAuthFromWorkos() {
  const { user, sessionId, loading: isLoading } = useWorkosAuth();
  const sessionKey = user ? `${user.id}:${sessionId ?? ""}` : null;

  // Keep the module-level token cache aligned synchronously when auth changes
  // so logout or account switches never hand a stale JWT to Convex.
  syncConvexAuthSession(sessionKey);

  useEffect(() => {
    syncConvexAuthSession(sessionKey);
  }, [sessionKey]);

  const loading = isLoading ?? false;
  const authenticated = !!user;

  const fetchAccessToken = useCallback(
    async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
      try {
        return await fetchConvexAccessToken({
          forceRefreshToken,
          onTelemetry: captureAuthTokenTelemetry,
        });
      } catch {
        return null;
      }
    },
    []
  );

  return {
    isLoading: loading,
    isAuthenticated: authenticated,
    fetchAccessToken,
  };
}
