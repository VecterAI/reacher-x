export const WORKOS_JWT_COOKIE_NAME = "workos-access-token";
export const AUTH_HINT_COOKIE_NAME = "rx-auth";

const TOKEN_EXPIRY_BUFFER_SECONDS = 20;
const TOKEN_FETCH_TIMEOUT_MS = 8_000;
const TOKEN_RETRY_DELAY_MS = 400;
const SLOW_TOKEN_FETCH_THRESHOLD_MS = 2_000;

export type ConvexAuthTokenTelemetryEvent =
  | {
      event: "convex_auth_token_fetch_slow";
      durationMs: number;
      forceRefreshToken: boolean;
      attempt: number;
    }
  | {
      event: "convex_auth_token_fetch_failed";
      durationMs: number;
      forceRefreshToken: boolean;
      status?: number;
      reason: string;
    };

export type FetchConvexAccessTokenOptions = {
  forceRefreshToken?: boolean;
  onTelemetry?: (event: ConvexAuthTokenTelemetryEvent) => void;
  onTransientFailure?: () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
};

let activeSessionKey: string | null = null;
let cachedToken: string | null = null;
let inFlightNormalFetch: Promise<string | null> | null = null;
let inFlightForcedFetch: Promise<string | null> | null = null;
let cacheEpoch = 0;

function base64UrlDecode(segment: string): string | null {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padding = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padding);

  try {
    if (typeof atob === "function") {
      return atob(padded);
    }
    return Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return null;
  }
}

export function decodeJwtExpSeconds(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  const decoded = base64UrlDecode(parts[1]);
  if (!decoded) {
    return null;
  }

  try {
    const payload = JSON.parse(decoded) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp
      : null;
  } catch {
    return null;
  }
}

export function isAccessTokenFresh(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  bufferSeconds: number = TOKEN_EXPIRY_BUFFER_SECONDS
): token is string {
  if (!token) {
    return false;
  }

  const expSeconds = decodeJwtExpSeconds(token);
  if (expSeconds === null) {
    // Preserve opaque non-JWT tokens rather than looping on refreshes.
    return true;
  }

  return expSeconds > Math.floor(nowMs / 1000) + bufferSeconds;
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined" || typeof document.cookie !== "string") {
    return null;
  }

  const entries = document.cookie.split(";");
  for (const entry of entries) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    if (key !== name) {
      continue;
    }
    const rawValue = trimmed.slice(separatorIndex + 1);
    if (!rawValue) {
      return null;
    }
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }

  return null;
}

function expireCookie(name: string, includeRootPath: boolean): void {
  if (typeof document === "undefined") {
    return;
  }

  const isSecure =
    typeof window !== "undefined" && window.location?.protocol === "https:";
  const parts = [
    `${name}=`,
    ...(includeRootPath ? ["Path=/"] : []),
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ...(isSecure ? ["Secure"] : []),
  ];
  document.cookie = parts.join("; ");
}

export function consumeFastAccessTokenCookie(): string | null {
  const token = readCookie(WORKOS_JWT_COOKIE_NAME);
  if (!token) {
    return null;
  }

  // WorkOS's getJwtCookie omits Path=/, while our callback sets Path=/.
  // Expire both variants so the short-lived cookie is always cleared cleanly.
  expireCookie(WORKOS_JWT_COOKIE_NAME, true);
  expireCookie(WORKOS_JWT_COOKIE_NAME, false);
  return token;
}

export function hasAuthHintCookie(): boolean {
  return (
    Boolean(readCookie(WORKOS_JWT_COOKIE_NAME)) ||
    readCookie(AUTH_HINT_COOKIE_NAME) === "1"
  );
}

export function clearAuthHintCookie(): void {
  expireCookie(AUTH_HINT_COOKIE_NAME, true);
}

export function clearConvexAccessTokenCache(): void {
  cachedToken = null;
  inFlightNormalFetch = null;
  inFlightForcedFetch = null;
  cacheEpoch += 1;
}

export function syncConvexAuthSession(sessionKey: string | null): void {
  if (activeSessionKey === sessionKey) {
    return;
  }

  activeSessionKey = sessionKey;
  clearConvexAccessTokenCache();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchTokenOnce(args: {
  url: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<
  | { kind: "ok"; token: string | null }
  | { kind: "retryable_error"; status?: number; reason: string }
> {
  const { url, fetchImpl, timeoutMs } = args;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Call as a free function so native window.fetch never receives `args` as
    // `this`, which throws TypeError: Illegal invocation in browsers.
    const response = await fetchImpl(url, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });

    if (response.status >= 500) {
      return {
        kind: "retryable_error",
        status: response.status,
        reason: `http_${response.status}`,
      };
    }

    if (!response.ok) {
      return { kind: "ok", token: null };
    }

    const body = (await response.json()) as { accessToken?: unknown };
    const token =
      typeof body.accessToken === "string" && body.accessToken.length > 0
        ? body.accessToken
        : null;
    return { kind: "ok", token };
  } catch (error) {
    const reason =
      error instanceof Error
        ? error.name === "AbortError"
          ? "timeout"
          : error.message
        : "network_error";
    return { kind: "retryable_error", reason };
  } finally {
    clearTimeout(timer);
  }
}

async function runTokenRequestWithRetry(args: {
  forceRefreshToken: boolean;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  retryDelayMs: number;
  onTelemetry?: (event: ConvexAuthTokenTelemetryEvent) => void;
  onTransientFailure?: () => void;
  epoch: number;
}): Promise<string | null> {
  const url = args.forceRefreshToken
    ? "/api/auth/token?forceRefresh=1"
    : "/api/auth/token";
  const startedAt = Date.now();
  let lastStatus: number | undefined;
  let lastReason = "unknown";

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (args.epoch !== cacheEpoch) {
      return null;
    }

    const result = await fetchTokenOnce({
      url,
      fetchImpl: args.fetchImpl,
      timeoutMs: args.timeoutMs,
    });

    if (args.epoch !== cacheEpoch) {
      return null;
    }

    if (result.kind === "ok") {
      const durationMs = Date.now() - startedAt;
      if (durationMs > SLOW_TOKEN_FETCH_THRESHOLD_MS) {
        args.onTelemetry?.({
          event: "convex_auth_token_fetch_slow",
          durationMs,
          forceRefreshToken: args.forceRefreshToken,
          attempt,
        });
      }

      cachedToken = result.token;
      return result.token;
    }

    lastStatus = result.status;
    lastReason = result.reason;

    if (attempt === 1) {
      await delay(args.retryDelayMs);
    }
  }

  if (args.epoch !== cacheEpoch) {
    return null;
  }

  args.onTelemetry?.({
    event: "convex_auth_token_fetch_failed",
    durationMs: Date.now() - startedAt,
    forceRefreshToken: args.forceRefreshToken,
    status: lastStatus,
    reason: lastReason,
  });
  args.onTransientFailure?.();

  return null;
}

export async function fetchConvexAccessToken(
  options: FetchConvexAccessTokenOptions = {}
): Promise<string | null> {
  const forceRefreshToken = Boolean(options.forceRefreshToken);
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? TOKEN_FETCH_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? TOKEN_RETRY_DELAY_MS;

  if (!forceRefreshToken) {
    const fastToken = consumeFastAccessTokenCookie();
    if (isAccessTokenFresh(fastToken)) {
      cachedToken = fastToken;
      return fastToken;
    }

    if (isAccessTokenFresh(cachedToken)) {
      return cachedToken;
    }

    if (inFlightForcedFetch) {
      return inFlightForcedFetch;
    }
    if (inFlightNormalFetch) {
      return inFlightNormalFetch;
    }

    const epoch = cacheEpoch;
    inFlightNormalFetch = runTokenRequestWithRetry({
      forceRefreshToken: false,
      fetchImpl,
      timeoutMs,
      retryDelayMs,
      onTelemetry: options.onTelemetry,
      onTransientFailure: options.onTransientFailure,
      epoch,
    }).finally(() => {
      if (epoch === cacheEpoch) {
        inFlightNormalFetch = null;
      }
    });
    return inFlightNormalFetch;
  }

  if (inFlightForcedFetch) {
    return inFlightForcedFetch;
  }

  const epoch = cacheEpoch;
  inFlightForcedFetch = runTokenRequestWithRetry({
    forceRefreshToken: true,
    fetchImpl,
    timeoutMs,
    retryDelayMs,
    onTelemetry: options.onTelemetry,
    onTransientFailure: options.onTransientFailure,
    epoch,
  }).finally(() => {
    if (epoch === cacheEpoch) {
      inFlightForcedFetch = null;
    }
  });
  return inFlightForcedFetch;
}
