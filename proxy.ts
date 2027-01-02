import {
  applyResponseHeaders,
  authkit,
  handleAuthkitProxy,
  partitionAuthkitHeaders,
} from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextRequest } from "next/server";
import { classifyBlogRoute } from "@/features/blog/lib/blogRouteCore";
import { publicMarkdownHref } from "@/features/landing/lib/agentReadinessHelpers";
import { BLOG_NOT_FOUND_HTML } from "@/features/blog/lib/blogNotFound";
import { AUTH_HINT_COOKIE_NAME } from "@/shared/lib/auth/convexAccessToken";

import { isInvalidMarketingPath } from "@/features/landing/lib/marketingUseCaseHelpers";
import { publicNotFoundHtml } from "@/shared/lib/urls/publicNotFoundHelpers";

const AUTH_HINT_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

// Route handlers and static assets never render React, so they cannot reach
// ConvexClientProvider's withAuth(). Skipping AuthKit on those paths keeps
// crawler and scanner traffic off authenticated compute.
const CONTENT_ONLY_PATH_PATTERNS = [
  /^\/markdown(?:\/.*)?$/,
  /^\/home\/opengraph-image$/,
  /^\/pricing\/opengraph-image$/,
  /^\/blog\/opengraph-image$/,
  /^\/blog\/category\/[a-z0-9-]+\/opengraph-image$/,
  /^\/blog\/feed\.xml$/,
  /^\/blog\/sitemap\.md$/,
  /^\/blog\/[a-z0-9-]+\/(?:markdown|opengraph-image)$/,
  /^\/(?:sitemap\.xml|robots\.txt|llms\.txt)$/,
  /^\/blog-media\/reading-demo\.(?:mp4|vtt)$/,
  /^\/api\/(?:describe-url|opengraph|resolve-twitter-url)$/,
];

// Auth routes pass through to their route handlers, which build AuthKit URLs
// with a validated returnTo or return JSON session/token payloads.
const AUTH_PATH_PATTERNS = [
  /^\/login$/,
  /^\/signup$/,
  /^\/logout(?:\/complete)?$/,
  /^\/callback$/,
  /^\/api\/x\/callback$/,
  /^\/api\/auth\/(?:token|session)$/,
];

const MARKETING_STATIC_PATH_PATTERNS = [
  /^\/home(?:\/.*)?$/,
  /^\/pricing$/,
  /^\/blog(?:\/.*)?$/,
];

// Public pages pass through for anonymous visitors instead of redirecting to
// AuthKit. Content-only paths above skip the proxy entirely, so this list
// only gates page renders and JSON auth endpoints.
const PUBLIC_PATH_PATTERNS = [
  ...AUTH_PATH_PATTERNS,
  ...MARKETING_STATIC_PATH_PATTERNS,
  /^\/post\/(?:x|linkedin)\/[^/]+$/,
];

function isContentOnlyPath(pathname: string) {
  return CONTENT_ONLY_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

function isMarketingStaticPath(pathname: string) {
  return MARKETING_STATIC_PATH_PATTERNS.some((pattern) =>
    pattern.test(pathname)
  );
}

function isPublicPath(pathname: string) {
  return PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

function isHttpsRequest(requestUrl: string): boolean {
  try {
    return new URL(requestUrl).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

function setAuthHintCookie(
  response: NextResponse,
  requestUrl: string,
  hasSession: boolean
) {
  response.cookies.set({
    name: AUTH_HINT_COOKIE_NAME,
    value: hasSession ? "1" : "",
    path: "/",
    sameSite: "lax",
    secure: isHttpsRequest(requestUrl),
    httpOnly: false,
    maxAge: hasSession ? AUTH_HINT_MAX_AGE_SECONDS : 0,
  });
}

async function isMissingBlogRoute(
  blogRoute: ReturnType<typeof classifyBlogRoute>
): Promise<boolean> {
  if (!blogRoute) {
    return false;
  }

  const post = blogRoute.slug
    ? await (
        await import("@/features/blog/lib/blogPosts")
      ).getBlogPost(blogRoute.slug)
    : undefined;
  const emptyCategory = blogRoute.category
    ? !(
        await (await import("@/features/blog/lib/blogPosts")).getBlogPosts()
      ).some((item) => item.category === blogRoute.category)
    : false;
  return (
    blogRoute.kind === "invalid" ||
    emptyCategory ||
    Boolean(blogRoute.slug && !post)
  );
}

function buildBlogNotFoundResponse() {
  return new NextResponse(BLOG_NOT_FOUND_HTML, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex",
      "Cache-Control": "no-store",
    },
  });
}

function appendMarketingHeaders(
  response: NextResponse,
  request: NextRequest,
  pathname: string,
  blogRoute: ReturnType<typeof classifyBlogRoute>
) {
  // Markdown lives at its dedicated /markdown URL; it is only advertised here,
  // never negotiated per Accept, so HTML responses stay cacheable.
  const markdownHref =
    blogRoute?.kind === "post"
      ? `${pathname}/markdown`
      : publicMarkdownHref(pathname);
  if (markdownHref) {
    response.headers.append(
      "Link",
      `<${markdownHref}>; rel="alternate"; type="text/markdown"`
    );
  }
  if (blogRoute?.kind === "listing" && request.nextUrl.searchParams.get("q")) {
    response.headers.set("X-Robots-Tag", "noindex, follow");
  }
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (isInvalidMarketingPath(pathname)) {
    return new NextResponse(publicNotFoundHtml("marketing"), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Robots-Tag": "noindex",
        "Cache-Control": "no-store",
      },
    });
  }

  if (isContentOnlyPath(pathname)) {
    return NextResponse.next();
  }

  const blogRoute = classifyBlogRoute(pathname);
  const sessionCookieName = process.env.WORKOS_COOKIE_NAME || "wos-session";
  const hasSessionCookie = request.cookies.has(sessionCookieName);
  const isReadMethod = request.method === "GET" || request.method === "HEAD";

  // Anonymous visitors on marketing routes skip AuthKit completely so static
  // PPR shells stay CDN-fast and never burn authenticated compute.
  if (isReadMethod && isMarketingStaticPath(pathname) && !hasSessionCookie) {
    if (await isMissingBlogRoute(blogRoute)) {
      const notFound = buildBlogNotFoundResponse();
      if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
        setAuthHintCookie(notFound, request.url, false);
      }
      return notFound;
    }

    const response = NextResponse.next();
    appendMarketingHeaders(response, request, pathname, blogRoute);
    if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
      setAuthHintCookie(response, request.url, false);
    }
    return response;
  }

  const { session, headers, authorizationUrl } = await authkit(request, {
    eagerAuth: true,
  });

  if (await isMissingBlogRoute(blogRoute)) {
    // Set the status before React streams the shared shell.
    // AuthKit may have refreshed the session during authkit(); keep those
    // Set-Cookie headers on the 404 response.
    const { responseHeaders } = partitionAuthkitHeaders(request, headers);
    const notFound = applyResponseHeaders(
      buildBlogNotFoundResponse(),
      responseHeaders
    ) as NextResponse;
    if (session.user) {
      setAuthHintCookie(notFound, request.url, true);
    } else if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
      setAuthHintCookie(notFound, request.url, false);
    }
    return notFound;
  }

  if (pathname === "/" && !session.user) {
    const homeUrl = new URL("/home", request.url);
    homeUrl.search = search;
    const redirectResponse = handleAuthkitProxy(request, headers, {
      redirect: homeUrl,
    });
    if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
      setAuthHintCookie(redirectResponse, request.url, false);
    }
    return redirectResponse;
  }

  if (!isPublicPath(pathname) && !session.user && authorizationUrl) {
    const redirectResponse = handleAuthkitProxy(request, headers, {
      redirect: authorizationUrl,
    });
    if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
      setAuthHintCookie(redirectResponse, request.url, false);
    }
    return redirectResponse;
  }

  const response = handleAuthkitProxy(request, headers);
  if (session.user) {
    setAuthHintCookie(response, request.url, true);
  } else if (request.cookies.has(AUTH_HINT_COOKIE_NAME)) {
    setAuthHintCookie(response, request.url, false);
  }
  appendMarketingHeaders(response, request, pathname, blogRoute);
  return response;
}

export const config = {
  matcher: [
    // Blog URLs, including invalid file-like slugs, need the explicit 404 guard.
    "/blog/:path*",
    "/use-cases/:path*",
    "/home/:path*",
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
