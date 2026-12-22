import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchPublicTweetsFromXApi } from "./publicTweetXCore";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubXResponse(users: Array<Record<string, unknown>>) {
  vi.stubEnv("X_API_BEARER_TOKEN", "test-token");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: users.map((user, index) => ({
            id: `post-${index + 1}`,
            text: `Post ${index + 1}`,
            author_id: user.id,
          })),
          includes: { users },
        }),
        { status: 200 }
      )
    )
  );
}

function baseUser(id: string, username: string) {
  return {
    id,
    username,
    name: username,
    created_at: "2026-01-01T00:00:00.000Z",
    profile_image_url: "https://pbs.twimg.com/profile.jpg",
  };
}

describe("public X user DM eligibility mapping", () => {
  test("preserves explicit eligible and ineligible values", async () => {
    stubXResponse([
      { ...baseUser("u1", "eligible"), receives_your_dm: true },
      { ...baseUser("u2", "blocked"), receives_your_dm: false },
    ]);

    const tweets = await fetchPublicTweetsFromXApi(["post-1", "post-2"]);

    expect(tweets.map((tweet) => tweet.user)).toMatchObject([
      { screen_name: "eligible", can_dm: true, can_dm_known: true },
      { screen_name: "blocked", can_dm: false, can_dm_known: true },
    ]);
  });

  test("keeps an omitted receives_your_dm value unknown instead of false", async () => {
    stubXResponse([baseUser("u1", "omitted")]);

    const tweets = await fetchPublicTweetsFromXApi(["post-1"]);

    expect(tweets[0]?.user).toMatchObject({
      screen_name: "omitted",
      can_dm: false,
      can_dm_known: false,
    });
  });
});
