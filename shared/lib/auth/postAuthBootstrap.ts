import "server-only";

import type { HandleAuthSuccessData } from "@workos-inc/authkit-nextjs";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import {
  resolvePostAuthSetupHref,
  type PostAuthBootstrapOperations,
  type PostAuthBootstrapResult,
  type PostAuthUserProfile,
} from "./postAuthBootstrapCore";

type AuthKitUser = HandleAuthSuccessData["user"];

function toPostAuthUserProfile(user: AuthKitUser): PostAuthUserProfile {
  return {
    workosUserId: user.id,
    email: user.email,
    firstName: user.firstName || undefined,
    lastName: user.lastName || undefined,
    profileImageUrl: user.profilePictureUrl || undefined,
  };
}

function isMissingBootstrapFunctionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Could not find public function") &&
    message.includes("bootstrapPostAuthSetup")
  );
}

export async function bootstrapPostAuthSetup({
  accessToken,
  user,
}: {
  accessToken: string;
  user: AuthKitUser;
}): Promise<PostAuthBootstrapResult> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) {
    throw new Error("NEXT_PUBLIC_CONVEX_URL is not configured");
  }

  const client = new ConvexHttpClient(convexUrl);
  client.setAuth(accessToken);
  const profile = toPostAuthUserProfile(user);

  try {
    return await client.mutation(
      api.setupSessions.bootstrapPostAuthSetup,
      profile
    );
  } catch (error) {
    // Allow rolling deploys or local dev without `convex dev` running to fall
    // back to the existing 3-call sequence instead of dropping bootstrap.
    if (!isMissingBootstrapFunctionError(error)) {
      throw error;
    }

    const operations: PostAuthBootstrapOperations = {
      upsertUser: (nextProfile) =>
        client.mutation(api.users.createOrUpdateUser, nextProfile),
      getSetupBootstrapState: () =>
        client.query(api.setupSessions.getSetupBootstrapState, {}),
      startFirstWorkspaceSetup: () =>
        client.mutation(api.setupSessions.startSetupSession, {
          mode: "first_workspace",
        }),
    };

    return await resolvePostAuthSetupHref(profile, operations);
  }
}
