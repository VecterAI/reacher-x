import { handleAuth } from "@workos-inc/authkit-nextjs";
import { NextRequest } from "next/server";
import { useLogger, withEvlog } from "@/shared/lib/logging/next";
import {
  AUTH_HINT_COOKIE_NAME,
  WORKOS_JWT_COOKIE_NAME,
} from "@/shared/lib/auth/convexAccessToken";
import { bootstrapPostAuthSetup } from "@/shared/lib/auth/postAuthBootstrap";
import {
  applyPostAuthRedirect,
  type PostAuthBootstrapResult,
} from "@/shared/lib/auth/postAuthBootstrapCore";

const AUTH_HINT_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;
const FAST_JWT_COOKIE_MAX_AGE_SECONDS = 30;

function appendAuthCookies(
  response: Response,
  requestUrl: string,
  accessToken: string | null
) {
  let secure = process.env.NODE_ENV === "production";
  try {
    secure = new URL(requestUrl).protocol === "https:";
  } catch {
    // Keep default based on NODE_ENV.
  }

  const securePart = secure ? "; Secure" : "";
  response.headers.append(
    "Set-Cookie",
    `${AUTH_HINT_COOKIE_NAME}=1; Path=/; SameSite=Lax; Max-Age=${AUTH_HINT_MAX_AGE_SECONDS}${securePart}`
  );
  if (accessToken) {
    response.headers.append(
      "Set-Cookie",
      `${WORKOS_JWT_COOKIE_NAME}=${accessToken}; Path=/; SameSite=Lax; Max-Age=${FAST_JWT_COOKIE_MAX_AGE_SECONDS}${securePart}`
    );
  }
}

export const GET = withEvlog(async (request: NextRequest) => {
  const log = useLogger();
  let bootstrapResult: PostAuthBootstrapResult | null = null;
  let callbackAccessToken: string | null = null;
  log.set({
    auth: {
      action: "callback",
      provider: "workos",
    },
    operation: "auth_callback_route",
  });

  const authHandler = handleAuth({
    onSuccess: async ({ accessToken, user }) => {
      callbackAccessToken = accessToken;
      try {
        bootstrapResult = await bootstrapPostAuthSetup({ accessToken, user });
        log.set({
          auth: {
            post_auth_destination:
              bootstrapResult.setupHref ?? "requested_return_to",
          },
        });
      } catch (error) {
        // Authentication itself succeeded. Preserve AuthKit's requested return
        // destination and let the existing client recovery path handle a
        // temporary Convex bootstrap failure rather than failing the callback.
        log.error(
          error instanceof Error
            ? error
            : new Error("Post-auth setup bootstrap failed")
        );
      }
    },
  });

  const response = await authHandler(request);
  const finalResponse = applyPostAuthRedirect(
    response,
    request.url,
    bootstrapResult
  );
  if (finalResponse.status >= 300 && finalResponse.status < 400) {
    appendAuthCookies(finalResponse, request.url, callbackAccessToken);
  }
  return finalResponse;
});
