import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { BlogAuthorMetadata } from "./blogHelpers";
import {
  BLOG_AUTHOR_FALLBACK,
  BLOG_AUTHOR_USERNAME,
  resolveBlogAuthorProfile,
  type BlogAuthorProfile,
} from "./blogAuthorHelpers";

/**
 * Public author identity shared across pages, never keyed by visitor auth.
 *
 * Reads the cached author row via a Convex query first and only invokes the
 * single-flight refresh action when the Convex row is missing or past its
 * 7-day TTL. At runtime a failed Convex request rethrows so a background
 * refresh never replaces the last good Next.js cached entry; callers fall
 * back to static metadata on cold starts. During build-time prerendering the
 * failure is tolerated with a short-lived entry so deploys stay unblocked.
 */
export async function getBlogAuthor() {
  return await resolveCachedBlogAuthor(
    BLOG_AUTHOR_USERNAME,
    BLOG_AUTHOR_FALLBACK
  );
}

/** Resolves one or more post authors in parallel with cached X lookups. */
export async function getBlogAuthors(
  authors?: readonly BlogAuthorMetadata[]
): Promise<BlogAuthorProfile[]> {
  if (!authors || authors.length === 0) {
    return [await getBlogAuthor()];
  }
  return await Promise.all(
    authors.map(async (author) => {
      const fallback: BlogAuthorProfile = {
        name: author.name,
        image: author.image ?? "",
        url: author.url,
        verified: false,
        role: author.role,
      };
      if (!author.xUsername) {
        return fallback;
      }
      return await resolveCachedBlogAuthor(author.xUsername, fallback);
    })
  );
}

async function resolveCachedBlogAuthor(
  username: string,
  fallback: BlogAuthorProfile
): Promise<BlogAuthorProfile> {
  const normalizedUsername = username.trim().toLowerCase();
  if (!normalizedUsername) {
    return fallback;
  }
  try {
    const identity = await getCachedBlogAuthorIdentity(normalizedUsername);
    return identity ? resolveBlogAuthorProfile(identity, fallback) : fallback;
  } catch {
    console.warn("[BlogAuthor] Profile lookup unavailable; using fallback");
    return fallback;
  }
}

function setFallbackCacheLife() {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    cacheLife({ stale: 60, revalidate: 60, expire: 300 });
    return;
  }
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
}

// Keyed only by normalized username so authors shared across cards and article
// headers (with or without a role) share one Next.js cache entry.
async function getCachedBlogAuthorIdentity(normalizedUsername: string) {
  "use cache";
  cacheTag("blog-author");
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) {
    setFallbackCacheLife();
    return null;
  }
  const convex = new ConvexHttpClient(url, {
    logger: false,
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }),
  });
  try {
    const cached = await convex.query(api.publicSocial.getBlogAuthorProfile, {
      username: normalizedUsername,
    });
    if (!cached.shouldRefresh) {
      if (cached.profile && cached.isFresh) {
        cacheLife("days");
        return cached.profile;
      }
      setFallbackCacheLife();
      return cached.profile;
    }
    const refreshed = await convex.action(
      api.publicSocial.refreshBlogAuthorProfile,
      { username: normalizedUsername }
    );
    if (refreshed.profile && refreshed.isFresh) {
      cacheLife("days");
      return refreshed.profile;
    }
    setFallbackCacheLife();
    return refreshed.profile;
  } catch (error) {
    if (process.env.NEXT_PHASE === "phase-production-build") {
      setFallbackCacheLife();
      return null;
    }
    throw error;
  }
}
