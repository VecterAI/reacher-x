/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { getProviderForPlatform } from "./lib/backgroundWorkGuards";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
  vi.stubEnv("TREG_API_KEY", "test-token");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ok = () =>
  new Response(
    JSON.stringify({ publicIdentifier: "example", fullName: "Example Person" })
  );
const rateLimited = () =>
  new Response(JSON.stringify({ error: "share_busy" }), { status: 429 });

function stubResponses(...responses: Array<() => Response>) {
  const fetchMock = vi.fn(async () => responses.shift()!());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function openCircuit(
  t: ReturnType<typeof convexTest>,
  provider: "linkdapi" | "treg"
) {
  await t.run((ctx) =>
    ctx.db.insert("providerCircuitStates", {
      provider,
      status: "open",
      reason: "rate_limit",
      consecutiveFailures: 1,
      retryAfterAt: Date.now() + 60_000,
      updatedAt: Date.now(),
    })
  );
}

const getProfile = (t: ReturnType<typeof convexTest>) =>
  t.action(internal.integrations.linkedin.getProfile.getProfile, {
    username: "example",
  });
const readCircuits = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) =>
    Object.fromEntries(
      (await ctx.db.query("providerCircuitStates").collect()).map((row) => [
        row.provider,
        row.status,
      ])
    )
  );

describe("treg has its own provider circuit", () => {
  test("a treg outage opens the treg circuit and leaves linkdapi alone", async () => {
    stubResponses(rateLimited, rateLimited, rateLimited);
    const t = convexTest(schema, modules);

    expect((await getProfile(t)).success).toBe(false);

    expect(await readCircuits(t)).toEqual({ treg: "open" });
    const events = await t.run((ctx) =>
      ctx.db.query("providerRequestEvents").collect()
    );
    expect(events.map((event) => event.provider)).toEqual([
      "treg",
      "treg",
      "treg",
    ]);
  });

  test("a rate limit on one attempt keeps the circuit closed for other reads", async () => {
    const t = convexTest(schema, modules);
    let circuitsDuringFailover: unknown;
    const responses = [
      async () => rateLimited(),
      // Other LinkedIn work checks the circuit while this read fails over.
      async () => {
        circuitsDuringFailover = await readCircuits(t);
        return ok();
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => responses.shift()!())
    );

    expect((await getProfile(t)).success).toBe(true);

    expect(circuitsDuringFailover).toEqual({});
    const events = await t.run((ctx) =>
      ctx.db.query("providerRequestEvents").collect()
    );
    expect(events.map((event) => event.outcome)).toEqual(["error", "success"]);
  });

  test("an open linkdapi circuit does not stop treg reads", async () => {
    const fetchMock = stubResponses(ok);
    const t = convexTest(schema, modules);
    await openCircuit(t, "linkdapi");

    expect((await getProfile(t)).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await readCircuits(t)).toEqual({ linkdapi: "open" });
  });

  test.each([
    { active: "treg", open: "treg", usable: false },
    { active: "treg", open: "linkdapi", usable: true },
    { active: "linkdapi", open: "linkdapi", usable: false },
    { active: "linkdapi", open: "treg", usable: true },
  ] as const)(
    "with $active active, an open $open circuit leaves LinkedIn usable: $usable",
    async ({ active, open, usable }) => {
      vi.stubEnv("LINKEDIN_DATA_PROVIDER", active);
      const t = convexTest(schema, modules);
      await openCircuit(t, open);

      expect(getProviderForPlatform("linkedin")).toBe(active);
      expect(
        await t.query(
          internal.providerReliability.checkProviderCircuitUsabilityInternal,
          { platform: "linkedin" }
        )
      ).toMatchObject({ usable });
    }
  );
});
