import {
  GITHUB_REPO_NAME,
  GITHUB_REPO_OWNER,
} from "@/features/landing/lib/github";
import { cacheLife, cacheTag } from "next/cache";
import { logger } from "@/shared/lib/logger";

const GITHUB_REPO_API_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;
const githubStarsLogger = logger.withScope("getGitHubStarsCount");

type GitHubRepositoryResponse = {
  stargazers_count?: number;
};

/**
 * Public star count for the landing header.
 *
 * Uses a single explicit `cacheLife` per invocation inside `"use cache"`:
 * successful lookups cache for days, while failures (rate limits, invalid
 * payloads, timeouts) return zero with a short retry lifetime instead of
 * throwing so ISR revalidation succeeds cleanly.
 */
export async function getGitHubStarsCount(): Promise<number> {
  try {
    return await getCachedGitHubStarsCount();
  } catch (error) {
    githubStarsLogger.warn("Serving fallback star count", { error });
    return 0;
  }
}

function setFallbackCacheLife() {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    cacheLife({ stale: 60, revalidate: 60, expire: 300 });
    return;
  }
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
}

async function getCachedGitHubStarsCount(): Promise<number> {
  "use cache";
  cacheTag("github-stars");

  try {
    const response = await fetch(GITHUB_REPO_API_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ReacherX",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(process.env.GITHUB_TOKEN
          ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
          : {}),
      },
    });

    if (!response.ok) {
      githubStarsLogger.warn("Failed to fetch GitHub stars", {
        status: response.status,
        statusText: response.statusText,
      });
      setFallbackCacheLife();
      return 0;
    }

    const data = (await response.json()) as GitHubRepositoryResponse;
    const stars = data.stargazers_count;

    if (typeof stars !== "number" || !Number.isFinite(stars) || stars < 0) {
      githubStarsLogger.warn(
        "GitHub response did not include a valid star count"
      );
      setFallbackCacheLife();
      return 0;
    }

    cacheLife("days");
    return stars;
  } catch (error) {
    githubStarsLogger.warn("Unexpected error fetching GitHub stars", { error });
    setFallbackCacheLife();
    return 0;
  }
}
