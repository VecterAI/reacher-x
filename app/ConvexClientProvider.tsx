import type { ReactNode } from "react";
import { connection } from "next/server";
import { withAuth } from "@workos-inc/authkit-nextjs";
import { ConvexClientProviderClient } from "./ConvexClientProviderClient";

export async function ConvexClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  // Explicitly opt into request-time rendering before withAuth()/iron-session
  // reads Date.now() under Next.js 16 Cache Components.
  await connection();
  const { accessToken: _accessToken, ...initialAuth } = await withAuth();

  return (
    <ConvexClientProviderClient initialAuth={initialAuth}>
      {children}
    </ConvexClientProviderClient>
  );
}
