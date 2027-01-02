export type StyleSyncIssuePlatform = "twitter" | "linkedin";

export function getStyleSyncIssueTitle(platform: StyleSyncIssuePlatform) {
  return platform === "linkedin"
    ? "Couldn't sync your LinkedIn writing style"
    : "Couldn't sync your X/Twitter writing style";
}

export function getStyleSyncIssueDescription(
  platform: StyleSyncIssuePlatform,
  hasExistingStyle = false
) {
  if (hasExistingStyle) {
    return platform === "linkedin"
      ? "Your account is still connected. We'll keep using your existing LinkedIn writing style for now. You can retry sync anytime."
      : "Your account is still connected. We'll keep using your existing X/Twitter writing style for now. You can retry sync anytime.";
  }

  return platform === "linkedin"
    ? "Your account is still connected, but we couldn't read your LinkedIn posts to learn your writing style yet. You can retry sync anytime."
    : "Your account is still connected, but we couldn't read your X/Twitter posts to learn your writing style yet. You can retry sync anytime.";
}

export function getStyleSyncIssueInlineMessage(
  platform: StyleSyncIssuePlatform,
  hasExistingStyle = false
) {
  if (hasExistingStyle) {
    return platform === "linkedin"
      ? "Style sync hit a temporary LinkedIn issue. Your account is still connected, and we'll keep using your existing LinkedIn writing style for now."
      : "Style sync hit a temporary X/Twitter issue. Your account is still connected, and we'll keep using your existing X/Twitter writing style for now.";
  }

  return platform === "linkedin"
    ? "Couldn't sync your LinkedIn writing style yet. Your account is still connected."
    : "Couldn't sync your X/Twitter writing style yet. Your account is still connected.";
}
