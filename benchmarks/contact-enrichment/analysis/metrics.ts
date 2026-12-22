import { wilson, type ProportionEstimate } from "../../core/analysis/stats";
import type {
  ContactKind,
  EmailType,
  LookupOutcome,
  PersonaBucket,
  Person,
} from "../setup/schema";
import {
  isVerified,
  type GradedContact,
  type HitLevel,
} from "../validation/grade";

/**
 * Issue #171 metrics, per provider and contact kind, sliced by persona bucket
 * and, for emails, by work or personal address:
 * - verified hit rate: the provider's best contact (of that email type, when
 *   sliced by type) is verified, over the people it could take;
 * - precision: verified contacts over all contacts it returned;
 * - cost per verified hit, latency (p50, p95) and the error or timeout rate.
 * Hits are counted strict (deliverable mailbox, active mobile) and inclusive
 * (also catch-all domains and active non-mobile lines).
 */

export type Slice = PersonaBucket | "all";
export type EmailSlice = EmailType | "any";

export type ProviderMetrics = Readonly<{
  providerId: string;
  kind: ContactKind;
  slice: Slice;
  emailType: EmailSlice;
  level: HitLevel;
  // People the provider could take; the rest were not applicable.
  eligible: number;
  notApplicable: number;
  hitRate: ProportionEstimate;
  // Hits whose address is at neither the person's company domain nor a
  // consumer mailbox: often a former employer, so shown beside the hit rate.
  otherDomainHits: number;
  // Hits at a business address for a person with no known company domain:
  // neither work nor other domain can be told, so they are counted apart.
  unlabelledHits: number;
  returned: number;
  precision: ProportionEstimate;
  costUsd: number;
  credits: number;
  costPerHitUsd: number | null;
  creditsPerHit: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  errorRate: ProportionEstimate;
}>;

export function percentile(values: readonly number[], q: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return (
    sorted[below]! + (sorted[above]! - sorted[below]!) * (position - below)
  );
}

const ofType = (contact: GradedContact, emailType: EmailSlice) =>
  emailType === "any" || contact.emailType === emailType;

/** Metrics for one provider, kind, slice and level. */
export function providerMetrics(args: {
  providerId: string;
  kind: ContactKind;
  slice: Slice;
  emailType: EmailSlice;
  level: HitLevel;
  outcomes: readonly LookupOutcome[];
  graded: readonly GradedContact[];
  people: ReadonlyMap<string, Person>;
}): ProviderMetrics {
  const inSlice = (personId: string) =>
    args.slice === "all" ||
    args.people.get(personId)?.personaBucket === args.slice;
  const outcomes = args.outcomes.filter(
    (item) =>
      item.providerId === args.providerId &&
      item.kind === args.kind &&
      inSlice(item.personId)
  );
  const applicable = outcomes.filter(
    (item) => item.status !== "not_applicable"
  );
  const contacts = args.graded.filter(
    (item) =>
      item.providerId === args.providerId &&
      item.kind === args.kind &&
      inSlice(item.personId) &&
      ofType(item, args.emailType)
  );
  // The best contact of the slice's type for each person: lowest rank.
  const best = new Map<string, GradedContact>();
  for (const contact of contacts) {
    const current = best.get(contact.personId);
    if (!current || contact.rank < current.rank)
      best.set(contact.personId, contact);
  }
  const hitContacts = [...best.values()].filter((contact) =>
    isVerified(contact, args.level)
  );
  const hits = hitContacts.length;
  const verified = contacts.filter((contact) =>
    isVerified(contact, args.level)
  ).length;
  const costUsd = applicable.reduce(
    (sum, item) => sum + (item.costUsd ?? 0),
    0
  );
  const credits = applicable.reduce(
    (sum, item) => sum + (item.credits ?? 0),
    0
  );
  const latencies = applicable.map((item) => item.latencyMs);
  const failed = applicable.filter(
    (item) => item.status === "error" || item.status === "timeout"
  ).length;
  return {
    providerId: args.providerId,
    kind: args.kind,
    slice: args.slice,
    emailType: args.emailType,
    level: args.level,
    eligible: applicable.length,
    notApplicable: outcomes.length - applicable.length,
    hitRate: wilson(hits, applicable.length),
    otherDomainHits: hitContacts.filter((contact) => contact.otherDomain)
      .length,
    unlabelledHits: hitContacts.filter(
      (contact) =>
        contact.emailType === "unknown" && contact.otherDomain === null
    ).length,
    returned: contacts.length,
    precision: wilson(verified, contacts.length),
    costUsd,
    credits,
    costPerHitUsd: hits > 0 && costUsd > 0 ? costUsd / hits : null,
    creditsPerHit: hits > 0 && credits > 0 ? credits / hits : null,
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
    errorRate: wilson(failed, applicable.length),
  };
}

/**
 * Wrong-person rate on the ground-truth anchors: of the anchors' contacts
 * that passed verification at this level (identity aside), how many were not
 * theirs. A deliverable address for someone else is the costliest mistake.
 */
export function anchorFalsePositives(args: {
  providerId: string;
  kind: ContactKind;
  level: HitLevel;
  graded: readonly GradedContact[];
  anchorIds: ReadonlySet<string>;
}): ProportionEstimate {
  const deliverable = args.graded.filter(
    (contact) =>
      contact.providerId === args.providerId &&
      contact.kind === args.kind &&
      args.anchorIds.has(contact.personId) &&
      contact.identity !== "unknown" &&
      isVerified({ ...contact, identity: "unknown" }, args.level)
  );
  return wilson(
    deliverable.filter((contact) => contact.identity === "contradicted").length,
    deliverable.length
  );
}
