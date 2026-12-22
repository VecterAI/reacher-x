import type { EmailType, Person } from "../setup/schema";

/**
 * Issue #171, email validation. Provider flags are never trusted: every
 * returned address goes through free local checks, then one neutral inbox
 * verifier (not a contender), then an identity check against the person.
 */

export const EMAIL_VERDICTS = [
  // The verifier confirmed the mailbox accepts mail.
  "verified_deliverable",
  // The domain accepts any address, so the mailbox cannot be confirmed.
  // Reported separately: strict hit rates leave it out, inclusive ones count it.
  "catch_all",
  "risky_unknown",
  "invalid_bounce",
  // Failed the free local checks; never sent to the verifier.
  "invalid_syntax",
  "disposable",
  "no_mx",
  // info@, support@ and the like: kept apart, never a direct hit.
  "role_email",
] as const;
export type EmailVerdict = (typeof EMAIL_VERDICTS)[number];

// RFC 5322 unquoted local part (dot-separated atoms) and a DNS domain whose
// labels, the punycode TLD included, are 1 to 63 characters and never start
// or end with a hyphen.
const SYNTAX =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{0,58}[A-Za-z0-9])$/;

// Common role prefixes; a role address reaches a team, not the person.
const ROLE_LOCAL_PARTS = new Set([
  "admin",
  "billing",
  "contact",
  "enquiries",
  "hello",
  "help",
  "hi",
  "info",
  "inquiries",
  "jobs",
  "marketing",
  "media",
  "office",
  "press",
  "sales",
  "support",
  "team",
]);

// A short list for the dry run and tests; the live run loads a maintained list.
const DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com",
  "guerrillamail.com",
  "mailinator.com",
  "temp-mail.org",
  "yopmail.com",
]);

// Consumer mailbox domains: an address there is a personal email. The live
// run can extend this list; an address elsewhere that is not the person's
// company domain is "unknown", never a different person.
const PERSONAL_DOMAINS = new Set([
  "163.com",
  "aol.com",
  "btinternet.com",
  "duck.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "gmx.de",
  "googlemail.com",
  "hey.com",
  "hotmail.co.uk",
  "hotmail.com",
  "icloud.com",
  "live.co.uk",
  "live.com",
  "mail.com",
  "mail.ru",
  "me.com",
  "msn.com",
  "naver.com",
  "outlook.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "tutanota.com",
  "web.de",
  "yahoo.co.uk",
  "yahoo.com",
  "yandex.com",
  "yandex.ru",
  "zoho.com",
]);

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

/** RFC syntax only, the same rule as the first free check; no deliverability. */
export const isEmailSyntax = (email: string) =>
  SYNTAX.test(normalizeEmail(email));

export const emailDomain = (email: string) =>
  normalizeEmail(email).split("@")[1] ?? "";

/** Whether the domain receives mail; the live run passes a DNS MX lookup. */
export type MxCheck = (domain: string) => Promise<boolean>;

/**
 * The free checks, in #171's order: syntax, disposable domain, MX, then role
 * address. Null means the address passed them and goes to
 * the inbox verifier.
 */
export async function localEmailCheck(
  email: string,
  hasMx: MxCheck
): Promise<EmailVerdict | null> {
  if (!isEmailSyntax(email)) return "invalid_syntax";
  const normalized = normalizeEmail(email);
  const [local, domain] = normalized.split("@") as [string, string];
  if (DISPOSABLE_DOMAINS.has(domain)) return "disposable";
  if (!(await hasMx(domain))) return "no_mx";
  if (ROLE_LOCAL_PARTS.has(local.split("+")[0]!)) return "role_email";
  return null;
}

/**
 * MillionVerifier's `result` field, mapped to the benchmark's verdicts.
 * Anything unexpected is risky, never deliverable. Its `error` result is a
 * failed check, not a verdict: the caller retries it and must never pass it
 * here.
 */
export function millionVerifierVerdict(result: string): EmailVerdict {
  switch (result) {
    case "error":
      throw new Error(
        "MillionVerifier's error result is a failed check, not a verdict."
      );
    case "ok":
      return "verified_deliverable";
    case "catch_all":
      return "catch_all";
    case "invalid":
      return "invalid_bounce";
    case "disposable":
      return "disposable";
    default:
      return "risky_unknown";
  }
}

/**
 * Work, personal or unknown, decided by the benchmark rather than the
 * provider: the person's current company domain is work, a consumer mailbox
 * is personal. Work and personal are reported side by side.
 */
export function classifyEmail(email: string, person: Person): EmailType {
  const domain = emailDomain(email);
  if (PERSONAL_DOMAINS.has(domain)) return "personal";
  if (
    person.companyDomain &&
    (domain === person.companyDomain ||
      domain.endsWith(`.${person.companyDomain}`))
  )
    return "work";
  return "unknown";
}
