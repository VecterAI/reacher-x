const LINKEDIN_IMAGE_EXTENSIONS =
  /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/i;

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function parseLinkedInCdnUrl(url: string): URL | null {
  const parsed = parseUrl(url);
  if (!parsed || parsed.protocol !== "https:") {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  return hostname === "licdn.com" || hostname.endsWith(".licdn.com")
    ? parsed
    : null;
}

/** LinkedIn signs its media links; `e` is when they stop working (seconds). */
export function isExpiredLinkedInMediaUrl(url: string, now: number): boolean {
  const expiresAt = Number(parseLinkedInCdnUrl(url)?.searchParams.get("e"));
  return expiresAt > 0 && expiresAt * 1000 <= now;
}

/** True for a streaming playlist, which must not be labelled as an MP4. */
export function isHlsPlaylistUrl(url: string): boolean {
  const pathname = parseUrl(url)?.pathname ?? "";
  return (
    /\.m3u8$/i.test(pathname) ||
    /\/hls(?:[-_/]|$)/i.test(pathname) ||
    pathname.startsWith("/playlist/vid/dynamic/")
  );
}

export function isLinkedInCdnImageUrl(url: string): boolean {
  const parsed = parseLinkedInCdnUrl(url);
  if (!parsed) {
    return false;
  }

  const pathname = parsed.pathname.toLowerCase();
  return (
    LINKEDIN_IMAGE_EXTENSIONS.test(pathname) ||
    pathname.includes("/dms/image/") ||
    /^\/playlist\/vid\/v2\/[^/]+\/[^/]*thumbnail/.test(pathname) ||
    pathname.includes("/profile-displayphoto") ||
    pathname.includes("/profile-displaybackgroundimage") ||
    pathname.includes("/company-logo_")
  );
}

/**
 * LinkedIn message attachments are downloaded through the authenticated
 * provider route and briefly served from Convex storage. Those URLs have no
 * image extension, but they are still trusted first-party image responses.
 */
export function isRenderableLinkedInImageUrl(url: string): boolean {
  if (isLinkedInCdnImageUrl(url)) {
    return true;
  }

  const parsed = parseUrl(url);
  if (!parsed || parsed.protocol !== "https:") {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  return hostname === "convex.cloud" || hostname.endsWith(".convex.cloud");
}

export function normalizeLinkedInMediaType(
  rawType: string | undefined,
  url: string | undefined
): "image" | "video" | "link" | null {
  if (!url) {
    return null;
  }

  const type = rawType?.trim().toLowerCase();
  if (type === "video") {
    return "video";
  }

  if (
    type === "link" ||
    type === "article" ||
    type === "document" ||
    type === "documents" ||
    type === "carousel"
  ) {
    return "link";
  }

  if (type === "image" || type === "photo") {
    return isRenderableLinkedInImageUrl(url) ? "image" : "link";
  }

  return isRenderableLinkedInImageUrl(url) ? "image" : "link";
}
