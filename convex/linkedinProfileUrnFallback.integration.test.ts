/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a profile payload without an id keeps the real profile id, not the numeric one", async () => {
  vi.stubEnv("LINKEDIN_DATA_PROVIDER", "treg");
  vi.stubEnv("TREG_API_KEY", "test-token");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ fullName: "Example Person", headline: "Founder" })
        )
    )
  );

  const result = await convexTest(schema, modules).action(
    internal.integrations.linkedin.getProfile.getProfile,
    { username: "ACoAAAAIVvgBExample", urn: "546552" }
  );

  expect(result.profile?.urn).toBe("ACoAAAAIVvgBExample");
});
