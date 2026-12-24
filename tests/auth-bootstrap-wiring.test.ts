import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the auth callback resolves onboarding before choosing its redirect", () => {
  const callbackRoute = readFileSync("app/callback/route.ts", "utf8");

  assert.match(callbackRoute, /handleAuth\(\{[\s\S]*onSuccess:/);
  assert.match(callbackRoute, /bootstrapPostAuthSetup/);
  assert.match(callbackRoute, /applyPostAuthRedirect/);
});

test("AuthKit hydrates server auth inside webapp layout without blocking root PPR", () => {
  const serverProvider = readFileSync("app/ConvexClientProvider.tsx", "utf8");
  const clientProvider = readFileSync(
    "app/ConvexClientProviderClient.tsx",
    "utf8"
  );
  const rootLayout = readFileSync("app/layout.tsx", "utf8");
  const webappLayout = readFileSync("app/(webapp)/layout.tsx", "utf8");
  const homeLayout = readFileSync("app/home/layout.tsx", "utf8");
  const landingLayout = readFileSync("app/(landing)/layout.tsx", "utf8");
  const proxyFile = readFileSync("proxy.ts", "utf8");
  const convexClient = readFileSync("shared/lib/convex.ts", "utf8");

  assert.match(serverProvider, /await withAuth\(\)/);
  assert.match(clientProvider, /<AuthKitProvider initialAuth=\{initialAuth\}>/);
  assert.match(clientProvider, /fetchConvexAccessToken/);
  assert.doesNotMatch(clientProvider, /useAccessToken/);
  assert.match(clientProvider, /export function PublicConvexClientProvider/);
  assert.doesNotMatch(rootLayout, /ConvexClientProvider/);
  assert.match(
    webappLayout,
    /<Suspense fallback=\{null\}>\s*<ConvexClientProvider>/
  );
  assert.match(homeLayout, /PublicConvexClientProvider/);
  assert.match(landingLayout, /PublicConvexClientProvider/);
  assert.match(proxyFile, /eagerAuth:\s*true/);
  assert.match(convexClient, /initialAuthTokenReuse:\s*true/);
  assert.ok(rootLayout.includes("<ThemeProvider"));
});

test("next-themes only renders its initialization script on the server", () => {
  const workspaceConfig = readFileSync("pnpm-workspace.yaml", "utf8");
  const nextThemesPatch = readFileSync(
    "patches/next-themes@0.4.6.patch",
    "utf8"
  );

  assert.match(
    workspaceConfig,
    /next-themes@0\.4\.6: patches\/next-themes@0\.4\.6\.patch/
  );
  assert.match(nextThemesPatch, /diff --git a\/dist\/index\.mjs/);
  assert.match(nextThemesPatch, /diff --git a\/dist\/index\.js/);
  assert.equal(
    nextThemesPatch.match(/if\(typeof window!="undefined"\)return null/g)
      ?.length,
    2
  );
});
