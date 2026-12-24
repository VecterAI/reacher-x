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

const AUTH_RECOVERY_BASE_DELAY_MS = 3_000;
const AUTH_RECOVERY_MAX_DELAY_MS = 30_000;
const PUBLIC_SESSION_RETRY_BASE_DELAY_MS = 5_000;
const PUBLIC_SESSION_RETRY_MAX_DELAY_MS = 30_000;

function captureAuthTokenTelemetry(
  event: ConvexAuthTokenTelemetryEvent,
  recoveryAttempt: number = 0
) {
  if (typeof window === "undefined" || !posthog.__loaded) {
    return;
  }

  const { event: eventName, ...properties } = event;
  posthog.capture(eventName, {
    ...properties,
    ...(recoveryAttempt > 0 ? { recoveryAttempt } : {}),
  });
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
  const [hydrationDone, setHydrationDone] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (attemptedRef.current && retryCount === 0) {
      return;
    }

    if (!hasAuthHintCookie()) {
      delete document.documentElement.dataset.rxSignedIn;
      return;
    }

    document.documentElement.dataset.rxSignedIn = "1";
    attemptedRef.current = true;
    setHydrationDone(false);
    void Promise.resolve(getAuth()).finally(() => {
      setHydrationDone(true);
    });
  }, [getAuth, retryCount]);

  useEffect(() => {
    if (user) {
      document.documentElement.dataset.rxSignedIn = "1";
      return;
    }

    if (!hydrationDone || loading || !hasAuthHintCookie()) {
      return;
    }

    // AuthKit's getAuth() catches request errors and resolves with user=null.
    // Confirm via /api/auth/session before clearing the signed-in hint so a
    // temporary network outage does not discard a valid session hint.
    let cancelled = false;
    let onOnline: (() => void) | null = null;
    let onVisibilityChange: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const triggerRetry = () => {
      if (!cancelled) {
        setRetryCount((count) => count + 1);
      }
    };

    const scheduleRetry = () => {
      if (cancelled) return;
      onOnline = triggerRetry;
      onVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          triggerRetry();
        }
      };
      window.addEventListener("online", onOnline, { once: true });
      document.addEventListener("visibilitychange", onVisibilityChange);
      const delayMs = Math.min(
        PUBLIC_SESSION_RETRY_MAX_DELAY_MS,
        PUBLIC_SESSION_RETRY_BASE_DELAY_MS * 2 ** Math.min(retryCount, 3)
      );
      retryTimer = setTimeout(triggerRetry, delayMs);
    };

    void fetch("/api/auth/session", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (cancelled) return;
        if (!response.ok) {
          scheduleRetry();
          return;
        }
        const session = (await response.json()) as { user?: unknown };
        if (cancelled) return;
        if (session.user) {
          if (retryCount === 0) {
            triggerRetry();
          } else {
            scheduleRetry();
          }
          return;
        }
        delete document.documentElement.dataset.rxSignedIn;
        clearAuthHintCookie();
      })
      .catch(() => {
        scheduleRetry();
      });

    return () => {
      cancelled = true;
      if (onOnline) {
        window.removeEventListener("online", onOnline);
      }
      if (onVisibilityChange) {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
      }
    };
  }, [hydrationDone, loading, retryCount, user]);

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
  const [authRetryVersion, setAuthRetryVersion] = useState(0);
  const recoveryAttemptsRef = useRef(0);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryOnlineListenerRef = useRef<(() => void) | null>(null);

  const clearScheduledRecovery = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    if (recoveryOnlineListenerRef.current) {
      window.removeEventListener("online", recoveryOnlineListenerRef.current);
      recoveryOnlineListenerRef.current = null;
    }
  }, []);

  // Keep the module-level token cache aligned synchronously when auth changes
  // so logout or account switches never hand a stale JWT to Convex.
  syncConvexAuthSession(sessionKey);

  useEffect(() => {
    syncConvexAuthSession(sessionKey);
    recoveryAttemptsRef.current = 0;
    clearScheduledRecovery();
    return () => {
      clearScheduledRecovery();
    };
  }, [clearScheduledRecovery, sessionKey]);

  const loading = isLoading ?? false;
  const authenticated = !!user;

  // Convex's AuthenticationManager clears auth and does not restart when
  // fetchAccessToken returns null after a transient outage. Bumping
  // authRetryVersion changes fetchAccessToken's identity, prompting
  // ConvexProviderWithAuth to cleanly re-run client.setAuth() once recovered.
  const scheduleAuthRecovery = useCallback(() => {
    if (!authenticated || typeof window === "undefined") {
      return;
    }
    if (recoveryTimerRef.current !== null) {
      return;
    }

    const triggerRetry = () => {
      clearScheduledRecovery();
      setAuthRetryVersion((version) => version + 1);
    };

    const delayMs = Math.min(
      AUTH_RECOVERY_MAX_DELAY_MS,
      AUTH_RECOVERY_BASE_DELAY_MS *
        2 ** Math.min(recoveryAttemptsRef.current, 4)
    );
    recoveryAttemptsRef.current += 1;
    recoveryTimerRef.current = setTimeout(triggerRetry, delayMs);
    recoveryOnlineListenerRef.current = triggerRetry;
    window.addEventListener("online", triggerRetry, { once: true });
  }, [authenticated, clearScheduledRecovery]);

  const fetchAccessToken = useCallback(
    async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
      try {
        const token = await fetchConvexAccessToken({
          forceRefreshToken,
          onTelemetry: (event) =>
            captureAuthTokenTelemetry(event, authRetryVersion),
          onTransientFailure: scheduleAuthRecovery,
        });
        if (token) {
          recoveryAttemptsRef.current = 0;
          clearScheduledRecovery();
        }
        return token;
      } catch {
        scheduleAuthRecovery();
        return null;
      }
    },
    [authRetryVersion, clearScheduledRecovery, scheduleAuthRecovery]
  );

  return {
    isLoading: loading,
    isAuthenticated: authenticated,
    fetchAccessToken,
  };
}
