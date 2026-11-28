/**
 * Issue #171, phone validation: normalize to E.164, drop malformed and
 * toll-free or service numbers for free, then one neutral carrier and
 * line-type lookup (not a contender). A carrier lookup shows an active line,
 * not who owns it; that is disclosed with the results, and the ground-truth
 * anchors measure ownership.
 */

export const PHONE_VERDICTS = [
  "verified_mobile",
  // An active landline or VoIP line.
  "verified_other",
  "invalid_unassigned",
  // The lookup could not tell.
  "unverified",
  // Failed the free local checks; never sent to the lookup.
  "malformed",
  "toll_free_or_service",
] as const;
export type PhoneVerdict = (typeof PHONE_VERDICTS)[number];

/**
 * Turns a provider's string into E.164, or null when it cannot be read.
 * The default parser accepts numbers already in international form; the live
 * run passes a full parser (libphonenumber-js, as #171 specifies) that also
 * reads national formats.
 */
export type PhoneParser = (value: string) => string | null;

export const internationalOnly: PhoneParser = (value) => {
  const trimmed = value.trim();
  if (!/^(?:\+|00)/.test(trimmed)) return null;
  const digits = trimmed.replace(/^00/, "").replace(/[\s().-]/g, "");
  const e164 = digits.startsWith("+") ? digits : `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : null;
};

// International freephone and shared-cost numbers (+800, +808), North
// American toll-free prefixes and the UK's freephone, service (084, 087) and
// premium ranges.
const TOLL_FREE_OR_SERVICE = [
  /^\+80[08]\d{8}$/,
  /^\+1(?:800|833|844|855|866|877|888)\d{7}$/,
  /^\+44(?:80[08]|84|87|9)\d+$/,
];

/**
 * The free checks: the E.164 form when it can be read, and the verdict that
 * stops the number, if any. A stopped number is never sent to the lookup.
 */
export function localPhoneCheck(
  value: string,
  parse: PhoneParser = internationalOnly
): { e164: string | null; verdict: PhoneVerdict | null } {
  const e164 = parse(value);
  if (!e164) return { e164: null, verdict: "malformed" };
  if (TOLL_FREE_OR_SERVICE.some((pattern) => pattern.test(e164)))
    return { e164, verdict: "toll_free_or_service" };
  return { e164, verdict: null };
}

/**
 * A neutral lookup's answer, mapped to the benchmark's verdicts. HLR Lookup
 * reports whether the line is live; TrestleIQ reports its type. Anything
 * unexpected is unverified, never a hit.
 */
export function lineVerdict(args: {
  live: boolean | null;
  lineType: string | null;
}): PhoneVerdict {
  if (args.live === false) return "invalid_unassigned";
  if (args.live === null) return "unverified";
  const type = args.lineType?.toLowerCase() ?? "";
  if (type === "mobile" || type === "wireless") return "verified_mobile";
  if (["landline", "fixed", "voip", "fixedvoip", "nonfixedvoip"].includes(type))
    return "verified_other";
  return "unverified";
}
