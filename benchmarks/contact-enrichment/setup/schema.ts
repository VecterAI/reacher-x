import { z } from "zod";
import { identifierSchema } from "../../core/setup/manifest";
import { isEmailSyntax } from "../validation/email";

/**
 * Issue #171: the frozen input dataset and what each provider lookup returns.
 * People are real ReacherX prospects, so these records stay in ignored local
 * storage; only aggregates leave it (see analysis/report.ts).
 */

export const PERSONA_BUCKETS = [
  // LinkedIn, corporate or B2B.
  "linkedin_b2b",
  // LinkedIn founders, creators and candidates.
  "founder_creator_candidate",
  // X with a real name and a website or company domain in the bio.
  "x_with_domain",
  // X handle and bio only.
  "x_handle_only",
] as const;
export type PersonaBucket = (typeof PERSONA_BUCKETS)[number];

// The 120-person plan: 30 per bucket.
export const PEOPLE_PER_BUCKET = 30;

export const CONTACT_KINDS = ["email", "phone"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

/** A LinkedIn profile URL in its one stored form; anything else is returned unchanged, so it fails validation. */
export function normalizeLinkedInUrl(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    const slug = /^\/in\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (
      (host === "linkedin.com" || host.endsWith(".linkedin.com")) &&
      /^https?:$/.test(url.protocol) &&
      slug
    )
      return `https://www.linkedin.com/in/${decodeURIComponent(slug).toLowerCase()}`;
  } catch {
    // Not a URL: left for validation to refuse.
  }
  return value;
}

/** A company domain lowercased, without scheme, "www." or path. */
export function normalizeDomain(value: unknown) {
  if (typeof value !== "string") return value;
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "");
}

const text = z.string().trim().min(1).max(300);
const nullableText = text.nullable().default(null);

export const personSchema = z.strictObject({
  // Opaque; never derived from the person's name or profile.
  id: identifierSchema,
  platform: z.enum(["linkedin", "x"]),
  personaBucket: z.enum(PERSONA_BUCKETS),
  personaSubType: nullableText,
  signalTier: nullableText,
  fullName: text,
  firstName: nullableText,
  lastName: nullableText,
  // Stored in one form, https://www.linkedin.com/in/<slug>, whatever form
  // the source used (http, no www, a country host, query, trailing slash).
  linkedinUrl: z.preprocess(
    normalizeLinkedInUrl,
    z
      .string()
      .regex(/^https:\/\/www\.linkedin\.com\/in\/[^/?#\s]+$/)
      .nullable()
      .default(null)
  ),
  xHandle: z.preprocess(
    (value) =>
      typeof value === "string" ? value.trim().replace(/^@/, "") : value,
    z
      .string()
      .regex(/^[A-Za-z0-9_]{1,15}$/)
      .nullable()
      .default(null)
  ),
  company: nullableText,
  // Lowercased, without a scheme, "www." or path, so it compares with email domains.
  companyDomain: z.preprocess(
    normalizeDomain,
    z
      .string()
      .regex(/^(?:[a-z0-9-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/)
      .nullable()
      .default(null)
  ),
  title: nullableText,
  location: nullableText,
});
export type Person = z.infer<typeof personSchema>;

/**
 * Ground truth for an anchor: contacts the person confirmed in writing. Kept
 * apart from the person record and never sent to a provider.
 */
export const anchorSchema = z.strictObject({
  personId: identifierSchema,
  // The benchmark's own syntax rule (punycode TLDs included); deliverability
  // is checked apart.
  emails: z
    .array(z.string().refine(isEmailSyntax, "Invalid email syntax"))
    .default([]),
  phones: z.array(z.string().regex(/^\+[1-9]\d{6,14}$/)).default([]),
});
export type Anchor = z.infer<typeof anchorSchema>;

export const EMAIL_TYPES = ["work", "personal", "unknown"] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];

export const LOOKUP_STATUSES = [
  "found",
  "not_found",
  // The provider cannot take this person (for example an X-only profile
  // without a LinkedIn URL or domain): left out of the hit rate, never a miss.
  "not_applicable",
  "error",
  "timeout",
] as const;
export type LookupStatus = (typeof LOOKUP_STATUSES)[number];

export const lookupOutcomeSchema = z.strictObject({
  providerId: z.string(),
  personId: identifierSchema,
  kind: z.enum(CONTACT_KINDS),
  status: z.enum(LOOKUP_STATUSES),
  // Best first, as the provider ranked them. The hit rate uses the first;
  // precision uses all of them.
  contacts: z.array(
    z.strictObject({
      value: z.string().min(1),
      // What the provider says it is; the benchmark classifies emails again.
      providerType: z.string().nullable().default(null),
    })
  ),
  latencyMs: z.number().nonnegative(),
  // Cash cost of this lookup in US dollars, when the provider bills in cash.
  costUsd: z.number().nonnegative().nullable(),
  // Credits used, for providers that bill in their own credits.
  credits: z.number().nonnegative().nullable(),
});
export type LookupOutcome = z.infer<typeof lookupOutcomeSchema>;
