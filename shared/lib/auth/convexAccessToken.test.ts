// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  clearConvexAccessTokenCache,
  consumeFastAccessTokenCookie,
  fetchConvexAccessToken,
  hasAuthHintCookie,
  isAccessTokenFresh,
  syncConvexAuthSession,
  WORKOS_JWT_COOKIE_NAME,
} from "./convexAccessToken";

function createJwt(expSeconds: number): string {
  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ exp: expSeconds })}.sig`;
}

function clearCookies() {
  document.cookie = `${WORKOS_JWT_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  document.cookie = `${WORKOS_JWT_COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  document.cookie =
    "rx-auth=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
}

beforeEach(() => {
  (
    window as unknown as {
      happyDOM?: { setURL: (url: string) => void };
    }
  ).happyDOM?.setURL("https://www.reacherx.com/agent/setup");
  clearCookies();
  syncConvexAuthSession(null);
  clearConvexAccessTokenCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("convexAccessToken", () => {
  test("validates JWT freshness with expiry buffer", () => {
    const nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    expect(isAccessTokenFresh(createJwt(nowSec + 60), nowMs)).toBe(true);
    expect(isAccessTokenFresh(createJwt(nowSec + 10), nowMs)).toBe(false);
    expect(isAccessTokenFresh(null, nowMs)).toBe(false);
    expect(isAccessTokenFresh("opaque-token", nowMs)).toBe(true);
  });

  test("consumes fast cookie immediately without hitting the network", async () => {
    const freshToken = createJwt(Math.floor(Date.now() / 1000) + 120);
    document.cookie = `${WORKOS_JWT_COOKIE_NAME}=${freshToken}; Path=/`;
    expect(hasAuthHintCookie()).toBe(true);

    const fetchMock = vi.fn<typeof fetch>();
    const token = await fetchConvexAccessToken({ fetchImpl: fetchMock });

    expect(token).toBe(freshToken);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(consumeFastAccessTokenCookie()).toBeNull();
  });

  test("reuses cached fresh token until forced refresh", async () => {
    syncConvexAuthSession("user-1:sess-1");
    const tokenA = createJwt(Math.floor(Date.now() / 1000) + 120);
    const tokenB = createJwt(Math.floor(Date.now() / 1000) + 240);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: tokenA }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: tokenB }), { status: 200 })
      );

    expect(await fetchConvexAccessToken({ fetchImpl: fetchMock })).toBe(tokenA);
    expect(await fetchConvexAccessToken({ fetchImpl: fetchMock })).toBe(tokenA);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(
      await fetchConvexAccessToken({
        forceRefreshToken: true,
        fetchImpl: fetchMock,
      })
    ).toBe(tokenB);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/auth/token?forceRefresh=1");
  });

  test("retries once fast on transient 5xx and reports failure after retry", async () => {
    const freshToken = createJwt(Math.floor(Date.now() / 1000) + 120);
    const telemetry = vi.fn();

    const recoveredFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("error", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: freshToken }), {
          status: 200,
        })
      );

    expect(
      await fetchConvexAccessToken({
        fetchImpl: recoveredFetch,
        retryDelayMs: 0,
        onTelemetry: telemetry,
      })
    ).toBe(freshToken);
    expect(recoveredFetch).toHaveBeenCalledTimes(2);

    syncConvexAuthSession("user-2:sess-2");
    const failingFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("network_down"));

    expect(
      await fetchConvexAccessToken({
        fetchImpl: failingFetch,
        retryDelayMs: 0,
        onTelemetry: telemetry,
      })
    ).toBeNull();
    expect(failingFetch).toHaveBeenCalledTimes(2);
    expect(telemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "convex_auth_token_fetch_failed",
        reason: "network_down",
      })
    );
  });

  test("invokes fetch without binding an options object as `this`", async () => {
    const freshToken = createJwt(Math.floor(Date.now() / 1000) + 120);
    const strictFetch = function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit
    ) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return Promise.resolve(
        new Response(JSON.stringify({ accessToken: freshToken }), {
          status: 200,
        })
      );
    } as typeof fetch;

    expect(await fetchConvexAccessToken({ fetchImpl: strictFetch })).toBe(
      freshToken
    );
  });

  test("clears cached token when the active session changes", async () => {
    syncConvexAuthSession("user-a:sess-a");
    const tokenA = createJwt(Math.floor(Date.now() / 1000) + 120);
    const tokenB = createJwt(Math.floor(Date.now() / 1000) + 120);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: tokenA }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: tokenB }), { status: 200 })
      );

    expect(await fetchConvexAccessToken({ fetchImpl: fetchMock })).toBe(tokenA);
    syncConvexAuthSession("user-b:sess-b");
    expect(await fetchConvexAccessToken({ fetchImpl: fetchMock })).toBe(tokenB);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("discards an in-flight token result when the session changes mid-request", async () => {
    syncConvexAuthSession("user-a:sess-a");
    const tokenA = createJwt(Math.floor(Date.now() / 1000) + 120);
    const tokenB = createJwt(Math.floor(Date.now() / 1000) + 120);

    let resolveFirstFetch: ((response: Response) => void) | undefined;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirstFetch = resolve;
          })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: tokenB }), { status: 200 })
      );

    const pendingFirst = fetchConvexAccessToken({ fetchImpl: fetchMock });
    syncConvexAuthSession("user-b:sess-b");
    resolveFirstFetch?.(
      new Response(JSON.stringify({ accessToken: tokenA }), { status: 200 })
    );

    expect(await pendingFirst).toBeNull();
    expect(await fetchConvexAccessToken({ fetchImpl: fetchMock })).toBe(tokenB);
  });

  test("notifies onTransientFailure only for retryable outages, not confirmed signed-out responses", async () => {
    const onTransientFailure = vi.fn();

    const signedOutFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ accessToken: null }), { status: 200 })
      );
    expect(
      await fetchConvexAccessToken({
        fetchImpl: signedOutFetch,
        retryDelayMs: 0,
        onTransientFailure,
      })
    ).toBeNull();
    expect(onTransientFailure).not.toHaveBeenCalled();

    const outageFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    expect(
      await fetchConvexAccessToken({
        fetchImpl: outageFetch,
        retryDelayMs: 0,
        onTransientFailure,
      })
    ).toBeNull();
    expect(onTransientFailure).toHaveBeenCalledOnce();
  });
});
