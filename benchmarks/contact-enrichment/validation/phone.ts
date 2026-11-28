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
 * Reads a provider's string: its E.164 form, and whether it is a toll-free,
 * premium or shared-cost (service) number; null when it cannot be read.
 * `internationalOnly` reads numbers already in international form and knows
 * the common service ranges below. The live run passes a full parser
 * (libphonenumber-js, as #171 specifies) that also reads national formats and
 * takes the service flag from the number's type in every country.
 */
export type PhoneParser = (
  value: string
) => Readonly<{ e164: string; service: boolean }> | null;

// International freephone and shared-cost (+800, +808); North American
// toll-free and premium; UK freephone, service (084, 087) and premium (09);
// Australian, German and French freephone and shared-cost ranges.
const SERVICE_RANGES = [
  /^\+80[08]\d{8}$/,
  /^\+1(?:800|833|844|855|866|877|888|900)\d{7}$/,
  /^\+44(?:80[08]|84|87|9)\d+$/,
  /^\+61(?:1800|1300|13)\d+$/,
  /^\+49(?:800|180|900)\d+$/,
  /^\+33(?:80|81|82|89)\d+$/,
];

export const internationalOnly: PhoneParser = (value) => {
  const trimmed = value.trim();
  if (!/^(?:\+|00)/.test(trimmed)) return null;
  const international = trimmed.replace(/^00/, "+");
  // A national trunk prefix written after the country code (+44 (0)20 ...)
  // is dropped, except in Italy, San Marino and Vatican City, where the 0 is
  // part of the number itself (+39 06 ...).
  const keepsZero = /^\+\s*(?:39|378|379)/.test(international);
  const digits = international
    .replace(/\(0\)/g, keepsZero ? "0" : "")
    .replace(/[\s().-]/g, "");
  if (!/^\+[1-9]\d{6,14}$/.test(digits)) return null;
  return {
    e164: digits,
    service: SERVICE_RANGES.some((pattern) => pattern.test(digits)),
  };
};

/**
 * The free checks: the E.164 form when it can be read, and the verdict that
 * stops the number, if any. A stopped number is never sent to the lookup.
 */
export function localPhoneCheck(
  value: string,
  parse: PhoneParser
): { e164: string | null; verdict: PhoneVerdict | null } {
  const parsed = parse(value);
  if (!parsed) return { e164: null, verdict: "malformed" };
  if (parsed.service)
    return { e164: parsed.e164, verdict: "toll_free_or_service" };
  return { e164: parsed.e164, verdict: null };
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
