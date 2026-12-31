import { afterEach, describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "../../_generated/server";
import {
  fetchTregLinkedInProfilePosts,
  searchTregLinkedInUserPosts,
} from "./tregOperations";

describe("fetchTregLinkedInProfilePosts empty-page failover", () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.TREG_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) {
      delete process.env.TREG_API_KEY;
    } else {
      process.env.TREG_API_KEY = originalToken;
    }
    vi.restoreAllMocks();
  });

  function makeMockCtx(): ActionCtx {
    let mutationCall = 0;
    const runQuery = vi.fn().mockResolvedValue({ status: "closed" });
    const runMutation = vi.fn().mockImplementation(async () => {
      mutationCall += 1;
      // First mutation call is assertProviderRequestAllowed; later calls are telemetry writes.
      if (mutationCall === 1) {
        return { allowed: true };
      }
      return null;
    });
    return { runQuery, runMutation } as unknown as ActionCtx;
  }

  function okResponse(payload: unknown): unknown {
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "x-treg-cost-micro": "0" }),
      text: vi.fn().mockResolvedValue(JSON.stringify(payload)),
    };
  }

  const onePost = {
    posts: [
      {
        urn: "urn:li:activity:7111111111111111111",
        text: "Shipping the thing",
        postedAt: 1_700_000_000_000,
      },
    ],
  };

  function getHeader(init: unknown, name: string): string | undefined {
    const headers = (init as RequestInit | undefined)?.headers;
    if (!headers) return undefined;
    if (headers instanceof Headers) {
      return headers.get(name) ?? undefined;
    }
    const target = name.toLowerCase();
    const entries = Array.isArray(headers) ? headers : Object.entries(headers);
    const match = entries.find(([key]) => key.toLowerCase() === target);
    return match?.[1];
  }

  test("fails over to the next provider when the first page comes back empty", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "asad-malik",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "treg.linkedin.user.posts"
    );
    expect(getHeader(fetchMock.mock.calls[0][1], "X-Treg-Route-Prefer")).toBe(
      "harvestapi,fetchinio"
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(result.posts).toHaveLength(1);
  });

  test("skips the url-only provider for a raw profile id and uses harvestapi before fetchinio", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "ACoAAAAIVvgBxxxxxxxx",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(
      "treg.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "fetchinio.linkedin.user.posts"
    );
    expect(result.posts).toHaveLength(1);
  });

  test("returns harvestapi posts in one call for a raw profile URN without hitting fetchinio", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "urn:li:fsd_profile:ACoAAAAIVvgBxxxxxxxx",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(
      "fetchinio.linkedin.user.posts"
    );
    expect(result.posts).toHaveLength(1);
  });

  test("keeps an empty later page without spending extra calls", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse({ posts: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "asad-malik",
      cursor: "page-2",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.posts).toHaveLength(0);
  });

  test("keeps the empty page when the next provider does not know the profile", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: new Headers(),
        text: vi.fn().mockResolvedValue("{}"),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "ACoAAAAIVvgBxxxxxxxx",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.posts).toHaveLength(0);
  });

  test("returns the empty page when every provider is empty", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ posts: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "asad-malik",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.posts).toHaveLength(0);
  });

  test("preserves an empty first page when a fallback returns HTTP 400", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        headers: new Headers(),
        text: vi.fn().mockResolvedValue(JSON.stringify({ message: "bad url" })),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "asad-malik",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.posts).toHaveLength(0);
  });

  test("still tries the url-only provider for vanity handles starting with acoa", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchTregLinkedInProfilePosts(makeMockCtx(), {
      profileUrn: "acoach",
      maxPosts: 20,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "treg.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(result.posts).toHaveLength(1);
  });

  test("searchTregLinkedInUserPosts tries harvestapi first for raw profile URNs without hitting fetchinio", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const posts = await searchTregLinkedInUserPosts(makeMockCtx(), {
      profileUrn: "urn:li:fsd_profile:ACoAAAAIVvgBxxxxxxxx",
      maxPosts: 10,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(
      "fetchinio.linkedin.user.posts"
    );
    expect(posts).toHaveLength(1);
  });

  test("searchTregLinkedInUserPosts fails over to fetchinio when raw-URN harvestapi returns no posts", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ posts: [] }))
      .mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const posts = await searchTregLinkedInUserPosts(makeMockCtx(), {
      profileUrn: "urn:li:fsd_profile:ACoAAAAIVvgBxxxxxxxx",
      maxPosts: 10,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "harvestapi.linkedin.user.posts"
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "fetchinio.linkedin.user.posts"
    );
    expect(posts).toHaveLength(1);
  });

  test("searchTregLinkedInUserPosts prefers harvestapi over fetchinio for routed public handles", async () => {
    process.env.TREG_API_KEY = "test-token";
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(onePost));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const posts = await searchTregLinkedInUserPosts(makeMockCtx(), {
      profileUrn: "asad-malik",
      maxPosts: 10,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "treg.linkedin.user.posts"
    );
    expect(getHeader(fetchMock.mock.calls[0][1], "X-Treg-Route-Prefer")).toBe(
      "harvestapi,fetchinio"
    );
    expect(posts).toHaveLength(1);
  });
});
