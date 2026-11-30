import { seededRandom } from "../../core/random";
import type { ContactLookup } from "../providers/catalog";
import {
  PEOPLE_PER_BUCKET,
  PERSONA_BUCKETS,
  type Anchor,
  type ContactKind,
  type LookupOutcome,
  type PersonaBucket,
  type Person,
} from "../setup/schema";
import { millionVerifierVerdict } from "../validation/email";
import { internationalOnly, lineVerdict } from "../validation/phone";
import type { Verifiers } from "../validation/grade";

/**
 * A synthetic world for `--dry-run`: made-up people on `.test` domains, phone
 * numbers from the UK range reserved for drama (+44 7700 900xxx), and
 * providers and verifiers that answer from a fixed seed. Nothing leaves the
 * process and no real person appears.
 */

/** A stable seed for any key, so every answer repeats exactly. */
function seedOf(key: string) {
  let hash = 2_166_136_261;
  for (const char of key) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}
const chance = (key: string) => seededRandom(seedOf(key))();

const pad = (n: number) => String(n).padStart(3, "0");

export function syntheticPeople(): Person[] {
  return PERSONA_BUCKETS.flatMap((bucket, b) =>
    Array.from({ length: PEOPLE_PER_BUCKET }, (_, i): Person => {
      const n = b * PEOPLE_PER_BUCKET + i + 1;
      const onLinkedIn =
        bucket === "linkedin_b2b" || bucket === "founder_creator_candidate";
      const hasDomain =
        bucket === "linkedin_b2b" ||
        bucket === "x_with_domain" ||
        (bucket === "founder_creator_candidate" && i % 2 === 0);
      const named = bucket !== "x_handle_only";
      return {
        id: `ce-syn-${pad(n)}`,
        platform: onLinkedIn ? "linkedin" : "x",
        personaBucket: bucket,
        personaSubType:
          bucket === "founder_creator_candidate"
            ? i % 3 === 0
              ? "creator"
              : "founder"
            : null,
        signalTier: null,
        fullName: `Synthetic Person ${pad(n)}`,
        firstName: named ? "Synthetic" : null,
        lastName: named ? `Person${pad(n)}` : null,
        linkedinUrl: onLinkedIn
          ? `https://www.linkedin.com/in/synthetic-${pad(n)}`
          : null,
        xHandle: onLinkedIn ? null : `synthetic_${pad(n)}`,
        company: hasDomain ? `Synthetic Co ${n % 17}` : null,
        companyDomain: hasDomain ? `company-${n % 17}.test` : null,
        title: null,
        location: null,
      };
    })
  );
}

/** Each person's true contacts in the synthetic world. */
function truth(person: Person) {
  const n = person.id.slice(-3);
  return {
    work: person.companyDomain ? `p${n}@${person.companyDomain}` : null,
    personal: `synthetic.${n}@gmail.com`,
    phone: `+447700900${n}`,
  };
}

/** The first three people of each bucket are anchors, with their true contacts. */
export function syntheticAnchors(people: readonly Person[]): Anchor[] {
  return PERSONA_BUCKETS.flatMap((bucket) =>
    people
      .filter((person) => person.personaBucket === bucket)
      .slice(0, 3)
      .map((person) => {
        const known = truth(person);
        return {
          personId: person.id,
          emails: [known.work, known.personal].filter(
            (value): value is string => value !== null
          ),
          phones: [known.phone],
        };
      })
  );
}

// How often each provider finds a contact, by kind and bucket: invented
// numbers that only make the dry run's tables differ between providers.
const STRENGTH: Record<string, Record<ContactKind, number>> = {
  renidly: { email: 0.7, phone: 0.45 },
  context: { email: 0.45, phone: 0.2 },
  apollo: { email: 0.65, phone: 0.3 },
  crustdata: { email: 0.6, phone: 0.35 },
  sixtyfour: { email: 0.55, phone: 0.4 },
  clay: { email: 0.75, phone: 0.4 },
};
const BUCKET_FACTOR: Record<PersonaBucket, number> = {
  linkedin_b2b: 1,
  founder_creator_candidate: 0.85,
  x_with_domain: 0.7,
  x_handle_only: 0.4,
};

export const syntheticLookup: ContactLookup = async (spec, person, kind) => {
  const key = `${spec.id}:${person.id}:${kind}`;
  const known = truth(person);
  const found =
    chance(`${key}:found`) <
    (STRENGTH[spec.id]?.[kind] ?? 0.5) * BUCKET_FACTOR[person.personaBucket];
  const failed = chance(`${key}:error`) < 0.02;
  const contacts: LookupOutcome["contacts"] = [];
  if (found && !failed) {
    if (kind === "phone")
      contacts.push({ value: known.phone, providerType: "mobile" });
    else {
      const roll = chance(`${key}:which`);
      // Sometimes a former employer's address: the wrong-person case.
      if (roll < 0.08 && person.companyDomain)
        contacts.push({
          value: `p${person.id.slice(-3)}@former-employer.test`,
          providerType: "work",
        });
      else if (known.work && roll < 0.7)
        contacts.push({ value: known.work, providerType: "work" });
      contacts.push({ value: known.personal, providerType: "personal" });
    }
  }
  const pricing = spec.pricing[kind];
  const slow = spec.id === "sixtyfour" || spec.id === "context";
  return {
    providerId: spec.id,
    personId: person.id,
    kind,
    status: failed ? "error" : contacts.length ? "found" : "not_found",
    contacts,
    latencyMs: Math.round(
      (slow ? 15_000 : 800) + chance(`${key}:latency`) * (slow ? 45_000 : 2_500)
    ),
    costUsd: failed
      ? 0
      : contacts.length
        ? pricing.foundUsd === null
          ? null
          : pricing.foundUsd +
            (contacts.some((contact) => contact.providerType === "personal")
              ? (pricing.personalExtraUsd ?? 0)
              : 0)
        : pricing.missUsd,
    credits: failed
      ? 0
      : contacts.length
        ? pricing.foundCredits
        : pricing.missCredits,
  };
};

export const syntheticVerifiers: Verifiers = {
  hasMx: async (domain) => domain !== "no-mail.test",
  parsePhone: internationalOnly,
  verifyEmail: async (email) => {
    const roll = chance(`verify:${email}`);
    return millionVerifierVerdict(
      roll < 0.75
        ? "ok"
        : roll < 0.87
          ? "catch_all"
          : roll < 0.95
            ? "unknown"
            : "invalid"
    );
  },
  lookupPhone: async (e164) => {
    const roll = chance(`line:${e164}`);
    return lineVerdict({
      live: roll < 0.9,
      lineType: roll < 0.8 ? "mobile" : "landline",
    });
  },
};
