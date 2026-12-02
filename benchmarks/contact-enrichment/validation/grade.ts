import type {
  Anchor,
  ContactKind,
  EmailType,
  LookupOutcome,
  Person,
} from "../setup/schema";
import {
  classifyEmail,
  localEmailCheck,
  normalizeEmail,
  type EmailVerdict,
  type MxCheck,
} from "./email";
import { localPhoneCheck, type PhoneParser, type PhoneVerdict } from "./phone";

/**
 * Grades every returned contact. Each unique string is checked once, however
 * many providers returned it (issue #171), then judged against its person:
 * a contact can be deliverable and still belong to someone else.
 */

// Only a lookup's first two distinct contacts of its kind are graded, so its
// paid checks stay within what a stage's plan reserves for it.
export const GRADED_PER_LOOKUP = 2;

export type Verifiers = Readonly<{
  hasMx: MxCheck;
  // The neutral inbox verifier, for addresses that passed the local checks.
  verifyEmail(email: string): Promise<EmailVerdict>;
  // Required, so a run never falls back to a weaker parser by omission.
  parsePhone: PhoneParser;
  // The neutral carrier and line-type lookup, for numbers in E.164.
  lookupPhone(e164: string): Promise<PhoneVerdict>;
}>;

export type Identity =
  // An anchor's own confirmed contact.
  | "confirmed"
  // Not the person's: outside an anchor's known contacts of that kind. Only
  // anchors give that evidence, and only for a kind they listed (an anchor
  // lists every email or phone they use, as the consent form asks); a domain
  // alone never does.
  | "contradicted"
  | "unknown";

export type GradedContact = Readonly<{
  providerId: string;
  personId: string;
  kind: ContactKind;
  // 0 is the provider's best.
  rank: number;
  // Normalized: lowercased email or E.164 phone; the raw string when unreadable.
  value: string;
  emailType: EmailType | null;
  verdict: EmailVerdict | PhoneVerdict;
  identity: Identity;
  // For an email of a person with a known company domain: true when the
  // address is neither at that domain nor a consumer mailbox (a former
  // employer, a family domain, a side project). Reported, never excluded.
  otherDomain: boolean | null;
}>;

const STRICT: ReadonlySet<string> = new Set([
  "verified_deliverable",
  "verified_mobile",
]);
// Inclusive also counts catch-all domains and active non-mobile lines.
const INCLUSIVE: ReadonlySet<string> = new Set([
  ...STRICT,
  "catch_all",
  "verified_other",
]);

export type HitLevel = "strict" | "inclusive";

/** Whether a graded contact counts as a verified hit at this level. */
export const isVerified = (contact: GradedContact, level: HitLevel) =>
  contact.identity !== "contradicted" &&
  (level === "strict" ? STRICT : INCLUSIVE).has(contact.verdict);

function identityOf(
  kind: ContactKind,
  value: string,
  anchor: Anchor | undefined
): Identity {
  if (anchor) {
    const known =
      kind === "email" ? anchor.emails.map(normalizeEmail) : anchor.phones;
    if (!known.length) return "unknown";
    return known.includes(value) ? "confirmed" : "contradicted";
  }
  return "unknown";
}

/**
 * Grades all outcomes. Returns the graded contacts and how many unique
 * strings each verifier was asked about, for its cost.
 */
export async function gradeOutcomes(
  outcomes: readonly LookupOutcome[],
  people: ReadonlyMap<string, Person>,
  anchors: ReadonlyMap<string, Anchor>,
  verifiers: Verifiers
) {
  const emailVerdicts = new Map<string, Promise<EmailVerdict>>();
  const phoneVerdicts = new Map<string, Promise<PhoneVerdict>>();
  let emailChecks = 0;
  let phoneChecks = 0;
  const parse = verifiers.parsePhone;

  const emailVerdict = (value: string) => {
    let verdict = emailVerdicts.get(value);
    if (!verdict) {
      verdict = localEmailCheck(value, verifiers.hasMx).then((local) => {
        if (local) return local;
        emailChecks += 1;
        return verifiers.verifyEmail(value);
      });
      emailVerdicts.set(value, verdict);
    }
    return verdict;
  };
  const phoneVerdict = (e164: string) => {
    let verdict = phoneVerdicts.get(e164);
    if (!verdict) {
      phoneChecks += 1;
      verdict = verifiers.lookupPhone(e164);
      phoneVerdicts.set(e164, verdict);
    }
    return verdict;
  };

  const graded: GradedContact[] = [];
  for (const outcome of outcomes) {
    const person = people.get(outcome.personId);
    if (!person)
      throw new Error("An outcome names a person not in the dataset.");
    const anchor = anchors.get(outcome.personId);
    // The same string twice from one provider counts once; past the first
    // GRADED_PER_LOOKUP distinct ones, the rest are not graded.
    const seen = new Set<string>();
    for (const [rank, contact] of outcome.contacts.entries()) {
      const local =
        outcome.kind === "phone" ? localPhoneCheck(contact.value, parse) : null;
      const value = local
        ? (local.e164 ?? contact.value.trim())
        : normalizeEmail(contact.value);
      if (seen.has(value)) continue;
      if (seen.size >= GRADED_PER_LOOKUP) break;
      seen.add(value);
      let verdict: EmailVerdict | PhoneVerdict;
      let emailType: EmailType | null = null;
      if (local) verdict = local.verdict ?? (await phoneVerdict(value));
      else {
        verdict = await emailVerdict(value);
        emailType = classifyEmail(value, person);
      }
      graded.push({
        providerId: outcome.providerId,
        personId: outcome.personId,
        kind: outcome.kind,
        rank,
        value,
        emailType,
        verdict,
        identity: identityOf(outcome.kind, value, anchor),
        otherDomain:
          emailType === null || person.companyDomain === null
            ? null
            : emailType === "unknown",
      });
    }
  }
  return { graded, emailChecks, phoneChecks };
}
