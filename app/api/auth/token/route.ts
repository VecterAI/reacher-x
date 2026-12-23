import { refreshSession, withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextRequest } from "next/server";
import {
  AUTH_HINT_COOKIE_NAME,
  isAccessTokenFresh,
} from "@/shared/lib/auth/convexAccessToken";

const REFRESH_TIMEOUT_MS = 8_000;
const AUTH_HINT_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
};

function isHttpsRequest(requestUrl: string): boolean {
  try {
    return new URL(requestUrl).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

function applyAuthHintCookie(
  response: NextResponse,
  requestUrl: string,
  hasSession: boolean
): NextResponse {
  const secure = isHttpsRequest(requestUrl);
  response.cookies.set({
    name: AUTH_HINT_COOKIE_NAME,
    value: hasSession ? "1" : "",
    path: "/",
    sameSite: "lax",
    secure,
    httpOnly: false,
    maxAge: hasSession ? AUTH_HINT_MAX_AGE_SECONDS : 0,
  });
  return response;
}

async function refreshSessionWithTimeout() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      refreshSession(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("WorkOS session refresh timed out")),
          REFRESH_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function GET(request: NextRequest) {
  const forceRefresh = request.nextUrl.searchParams.get("forceRefresh") === "1";

  try {
    if (!forceRefresh) {
      const auth = await withAuth();
      if (!auth.user) {
        return applyAuthHintCookie(
          NextResponse.json(
            { accessToken: null },
            { headers: NO_STORE_HEADERS }
          ),
          request.url,
          false
        );
      }

      if (auth.accessToken && isAccessTokenFresh(auth.accessToken)) {
        return applyAuthHintCookie(
          NextResponse.json(
            { accessToken: auth.accessToken },
            { headers: NO_STORE_HEADERS }
          ),
          request.url,
          true
        );
      }
    }

    const refreshed = await refreshSessionWithTimeout();
    if (!refreshed.user || !refreshed.accessToken) {
      return applyAuthHintCookie(
        NextResponse.json({ accessToken: null }, { headers: NO_STORE_HEADERS }),
        request.url,
        false
      );
    }

    return applyAuthHintCookie(
      NextResponse.json(
        { accessToken: refreshed.accessToken },
        { headers: NO_STORE_HEADERS }
      ),
      request.url,
      true
    );
  } catch {
    return NextResponse.json(
      { accessToken: null, error: "refresh_failed" },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}
