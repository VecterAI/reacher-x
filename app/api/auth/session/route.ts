import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_HINT_COOKIE_NAME } from "@/shared/lib/auth/convexAccessToken";

const AUTH_HINT_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

function isHttpsRequest(requestUrl: string): boolean {
  try {
    return new URL(requestUrl).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export async function GET(request: NextRequest) {
  const { accessToken: _accessToken, ...session } = await withAuth();
  const hasSession = Boolean(session.user);
  const response = NextResponse.json(session, {
    headers: { "Cache-Control": "private, no-store" },
  });

  response.cookies.set({
    name: AUTH_HINT_COOKIE_NAME,
    value: hasSession ? "1" : "",
    path: "/",
    sameSite: "lax",
    secure: isHttpsRequest(request.url),
    httpOnly: false,
    maxAge: hasSession ? AUTH_HINT_MAX_AGE_SECONDS : 0,
  });

  return response;
}
