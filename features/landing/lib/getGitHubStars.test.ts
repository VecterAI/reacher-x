// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("next/cache", () => ({
  cacheLife: mocks.cacheLife,
  cacheTag: mocks.cacheTag,
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: {
    withScope: () => ({ warn: mocks.warn }),
  },
}));

import { getGitHubStarsCount } from "./getGitHubStars";

const realEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...realEnv };
  delete process.env.GITHUB_TOKEN;
  delete process.env.NEXT_PHASE;
});

afterEach(() => {
  process.env = { ...realEnv };
  vi.restoreAllMocks();
});

test("caches valid GitHub star count for days with expected headers and timeout", async () => {
  process.env.GITHUB_TOKEN = "ghp_test_token";
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ stargazers_count: 65 }), { status: 200 })
    );

  const count = await getGitHubStarsCount();

  expect(count).toBe(65);
  expect(mocks.cacheTag).toHaveBeenCalledWith("github-stars");
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith("days");
  expect(fetchSpy).toHaveBeenCalledWith(
    "https://api.github.com/repos/VecterAI/reacher-x",
    expect.objectContaining({
      cache: "no-store",
      signal: expect.any(AbortSignal),
      headers: expect.objectContaining({
        Accept: "application/vnd.github+json",
        "User-Agent": "ReacherX",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: "Bearer ghp_test_token",
      }),
    })
  );
});

test("runtime 403 rate limit returns 0 with a single short retry cacheLife", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("rate limit exceeded", {
      status: 403,
      statusText: "rate limit exceeded",
    })
  );

  const count = await getGitHubStarsCount();

  expect(count).toBe(0);
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
  expect(mocks.warn).toHaveBeenCalled();
});

test("build-phase 403 rate limit returns 0 with a single build retry cacheLife", async () => {
  process.env.NEXT_PHASE = "phase-production-build";
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("rate limit exceeded", { status: 403 })
  );

  const count = await getGitHubStarsCount();

  expect(count).toBe(0);
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 60,
    expire: 300,
  });
});

test("invalid stargazers_count payload returns 0 with a single runtime retry cacheLife", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ stargazers_count: "not-a-number" }), {
      status: 200,
    })
  );

  const count = await getGitHubStarsCount();

  expect(count).toBe(0);
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
  expect(mocks.warn).toHaveBeenCalled();
});
