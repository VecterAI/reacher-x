import { getStringProperty, isRecord } from "@/convex/lib/typeGuards";
import { BLOG_AUTHOR } from "./blogHelpers";

export type BlogAuthorProfile = {
  name: string;
  image: string;
  url: string;
  verified: boolean;
  role?: string;
};

export const BLOG_AUTHOR_USERNAME = "ReacherXfounder";
export const BLOG_AUTHOR_FALLBACK: BlogAuthorProfile = {
  name: BLOG_AUTHOR.name,
  image: "",
  url: BLOG_AUTHOR.url,
  verified: false,
};

/** Only trust provider fields that can safely be rendered as public identity. */
export function resolveBlogAuthorProfile(
  profile: unknown,
  fallback: BlogAuthorProfile = BLOG_AUTHOR_FALLBACK
): BlogAuthorProfile {
  const name = getStringProperty(profile, "name")?.trim();
  const handle = getStringProperty(profile, "screen_name")?.trim();
  if (!name || !handle || !/^[a-zA-Z0-9_]{1,15}$/.test(handle)) {
    return fallback;
  }
  const rawImage = getStringProperty(profile, "profile_image_url_https");
  let image = fallback.image;
  try {
    const url = new URL(rawImage ?? "");
    if (
      url.protocol === "https:" &&
      url.hostname === "pbs.twimg.com" &&
      !url.username &&
      !url.password &&
      !url.port
    ) {
      image = url.href;
    }
  } catch {
    // Keep the fallback portrait when the provider omits or corrupts the image.
  }
  return {
    name,
    image,
    url: `https://x.com/${handle}`,
    // SocialAPI's profile contract exposes verified, not a subscription tier.
    verified: isRecord(profile) && profile.verified === true,
    ...(fallback.role ? { role: fallback.role } : {}),
  };
}
