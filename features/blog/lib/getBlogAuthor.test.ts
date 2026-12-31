import { beforeEach, expect, test, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  action: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  options: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  cacheLife: mocks.cacheLife,
  cacheTag: mocks.cacheTag,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    constructor(_url: string, options: unknown) {
      mocks.options(options);
    }
    query = mocks.query;
    action = mocks.action;
  },
}));
import { getBlogAuthor, getBlogAuthors } from "./getBlogAuthor";
import { BLOG_AUTHOR_FALLBACK } from "./blogAuthorHelpers";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.convex.cloud");
});

test("fresh Convex query returns cached profile without calling refresh action", async () => {
  const profile = {
    name: "Salman",
    screen_name: "ReacherXfounder",
    verified: true,
    profile_image_url_https: "https://pbs.twimg.com/a.jpg",
  };
  mocks.query.mockResolvedValueOnce({
    profile,
    isFresh: true,
    shouldRefresh: false,
  });

  const author = await getBlogAuthor();
  expect(author).toEqual({
    name: "Salman",
    image: "https://pbs.twimg.com/a.jpg",
    url: "https://x.com/ReacherXfounder",
    verified: true,
  });
  expect(mocks.query).toHaveBeenCalledWith(expect.anything(), {
    username: "reacherxfounder",
  });
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.cacheLife).toHaveBeenCalledWith("days");
  expect(mocks.cacheTag).toHaveBeenCalledWith("blog-author");

  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("{}"));
  await mocks.options.mock.calls[0][0].fetch(
    "https://example.convex.cloud",
    {}
  );
  expect(fetchMock).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      cache: "no-store",
      signal: expect.any(AbortSignal),
    })
  );
  fetchMock.mockRestore();
});

test("missing or stale Convex row triggers refreshBlogAuthorProfile and caches for days", async () => {
  const profile = {
    name: "Updated",
    screen_name: "ReacherXfounder",
    verified: true,
    profile_image_url_https: "https://pbs.twimg.com/b.jpg",
  };
  mocks.query.mockResolvedValueOnce({
    profile: null,
    isFresh: false,
    shouldRefresh: true,
  });
  mocks.action.mockResolvedValueOnce({ profile, isFresh: true });

  const author = await getBlogAuthor();
  expect(author).toEqual({
    name: "Updated",
    image: "https://pbs.twimg.com/b.jpg",
    url: "https://x.com/ReacherXfounder",
    verified: true,
  });
  expect(mocks.action).toHaveBeenCalledWith(expect.anything(), {
    username: "reacherxfounder",
  });
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith("days");
});

test("getBlogAuthors normalizes usernames, preserves roles and X URLs, and skips Convex without xUsername", async () => {
  mocks.query
    .mockResolvedValueOnce({
      profile: {
        name: "Salman",
        screen_name: "ReacherXfounder",
        profile_image_url_https: "https://pbs.twimg.com/salman.jpg",
        verified: true,
      },
      isFresh: true,
      shouldRefresh: false,
    })
    .mockResolvedValueOnce({
      profile: {
        name: "Bodas Alan",
        screen_name: "EmnexAi",
        profile_image_url_https: "https://pbs.twimg.com/alan.jpg",
        verified: false,
      },
      isFresh: true,
      shouldRefresh: false,
    });

  const authors = await getBlogAuthors([
    {
      name: "Salman",
      role: "Founder, ReacherX",
      xUsername: "ReacherXfounder",
      url: "https://x.com/ReacherXfounder",
    },
    {
      name: "Bodas Alan",
      role: "Contributor",
      xUsername: "EmnexAi",
      url: "https://github.com/emnex-ai",
      image: "https://avatars.githubusercontent.com/u/335909019?v=4",
    },
    {
      name: "GitHub Only",
      role: "Contributor",
      url: "https://github.com/only-gh",
      image: "https://avatars.githubusercontent.com/u/1?v=4",
    },
  ]);

  expect(mocks.query).toHaveBeenCalledTimes(2);
  expect(mocks.query.mock.calls[0][1]).toEqual({
    username: "reacherxfounder",
  });
  expect(mocks.query.mock.calls[1][1]).toEqual({
    username: "emnexai",
  });
  expect(mocks.action).not.toHaveBeenCalled();
  expect(authors).toEqual([
    {
      name: "Salman",
      image: "https://pbs.twimg.com/salman.jpg",
      url: "https://x.com/ReacherXfounder",
      verified: true,
      role: "Founder, ReacherX",
    },
    {
      name: "Bodas Alan",
      image: "https://pbs.twimg.com/alan.jpg",
      url: "https://x.com/EmnexAi",
      verified: false,
      role: "Contributor",
    },
    {
      name: "GitHub Only",
      image: "https://avatars.githubusercontent.com/u/1?v=4",
      url: "https://github.com/only-gh",
      verified: false,
      role: "Contributor",
    },
  ]);
});

test("missing deployment produces fallback with short cache life and no network calls", async () => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
  expect(await getBlogAuthor()).toEqual(BLOG_AUTHOR_FALLBACK);
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
});

test("null profile result falls back with short cache life", async () => {
  mocks.query.mockResolvedValueOnce({
    profile: null,
    isFresh: false,
    shouldRefresh: false,
  });
  expect(await getBlogAuthor()).toEqual(BLOG_AUTHOR_FALLBACK);
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
});

test("stale profile during cooldown preserves last-known-good data with short cache life", async () => {
  const staleProfile = {
    name: "Salman",
    screen_name: "ReacherXfounder",
    verified: true,
    profile_image_url_https: "https://pbs.twimg.com/old.jpg",
  };
  mocks.query.mockResolvedValueOnce({
    profile: staleProfile,
    isFresh: false,
    shouldRefresh: false,
  });

  expect(await getBlogAuthor()).toEqual({
    name: "Salman",
    image: "https://pbs.twimg.com/old.jpg",
    url: "https://x.com/ReacherXfounder",
    verified: true,
  });
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
});

test("stale profile after failed refresh preserves last-known-good data with short cache life", async () => {
  const staleProfile = {
    name: "Salman",
    screen_name: "ReacherXfounder",
    verified: true,
    profile_image_url_https: "https://pbs.twimg.com/old.jpg",
  };
  mocks.query.mockResolvedValueOnce({
    profile: staleProfile,
    isFresh: false,
    shouldRefresh: true,
  });
  mocks.action.mockResolvedValueOnce({
    profile: staleProfile,
    isFresh: false,
  });

  expect(await getBlogAuthor()).toEqual({
    name: "Salman",
    image: "https://pbs.twimg.com/old.jpg",
    url: "https://x.com/ReacherXfounder",
    verified: true,
  });
  expect(mocks.action).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledTimes(1);
  expect(mocks.cacheLife).toHaveBeenCalledWith({
    stale: 60,
    revalidate: 300,
    expire: 3600,
  });
});

test.each([
  new Error("provider unavailable"),
  new DOMException("Timed out", "TimeoutError"),
])("Convex failures keep the article available", async (error) => {
  mocks.query.mockRejectedValue(error);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await getBlogAuthor()).toEqual(BLOG_AUTHOR_FALLBACK);
  expect(mocks.cacheLife).not.toHaveBeenCalled();
  warn.mockRestore();
});
