import { ConvexHttpClient } from "convex/browser";
import { cacheLife, cacheTag } from "next/cache";
import { api } from "@/convex/_generated/api";
import type { Tweet } from "@/features/threads/types";
import { MOCK_PUBLIC_TESTIMONIALS } from "@/features/landing/lib/mockPublicTestimonials";

function shouldUseMockTestimonials() {
  return (
    process.env.LANDING_USE_MOCK_TESTIMONIALS === "1" ||
    process.env.NODE_ENV === "development"
  );
}

/**
 * Curated public feed for the landing page.
 *
 * Provider failures are swallowed inside the Convex action and come back as an
 * empty success, so the cached lookup caches empty or failed results for an
 * hour instead of throwing inside `"use cache"`. That way `/home` ISR
 * revalidation returns 200 instead of stalling on stale build HTML, and the
 * section simply hides until the next refresh succeeds.
 */
export async function getPublicTestimonials(limit = 4): Promise<Tweet[]> {
  if (shouldUseMockTestimonials()) {
    return MOCK_PUBLIC_TESTIMONIALS.slice(0, limit);
  }
  try {
    return await getCachedPublicTestimonials(limit);
  } catch {
    return [];
  }
}

async function getCachedPublicTestimonials(limit: number): Promise<Tweet[]> {
  "use cache";
  cacheTag("public-testimonials");

  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) {
    cacheLife("hours");
    return [];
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
    const response = await convex.action(
      api.publicSocial.getPublicTestimonials,
      {
        limit,
      }
    );
    const tweets = response.tweets as Tweet[];
    if (tweets.length === 0) {
      cacheLife("hours");
      return [];
    }
    cacheLife("days");
    return tweets.slice(0, limit);
  } catch {
    cacheLife("hours");
    return [];
  }
}
