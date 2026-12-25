import type {
  LinkedInConversationPanelContext,
  LinkedInConversationPanelWarning,
} from "@/shared/lib/linkedin/conversation";

/** These need the user to act on their account, so polling cannot clear them. */
const USER_ACTION_WARNINGS: ReadonlySet<
  LinkedInConversationPanelWarning["code"]
> = new Set([
  "credentials_required",
  "action_required",
  "feature_not_subscribed",
]);

/**
 * Decide whether an open panel should ask LinkedIn again. A panel that could
 * not verify access keeps polling so it recovers by itself. A known "no" is
 * rechecked only when the user comes back to the tab, for example after
 * connecting on LinkedIn.
 */
export function shouldRefreshLinkedInPanel(
  context: Pick<
    LinkedInConversationPanelContext,
    "eligibility" | "warning"
  > | null,
  trigger: "interval" | "visible"
): boolean {
  if (!context || context.eligibility.enabled) return true;
  const { reasonCode } = context.eligibility;
  if (trigger === "visible") {
    return reasonCode === "unknown" || reasonCode === "not_allowed";
  }
  return (
    reasonCode === "unknown" &&
    !(context.warning && USER_ACTION_WARNINGS.has(context.warning.code))
  );
}
