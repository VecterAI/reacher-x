import type { ContactKind, LookupOutcome, Person } from "../setup/schema";

/**
 * The six contenders of issue #171, how each is reached, what it can take and
 * what it costs. Prices are from the treg.to catalog and the providers' own
 * docs (checked 27 Nov 2026) and must be checked again before a live step.
 */

export const PROVIDER_CATEGORIES = {
  email_phone_api: "Email + Phone API",
  live_web_research: "Live Web Research",
  static_b2b: "Static B2B Database",
  people_graph: "People Graph API",
  agentic_research: "Agentic Research API",
  multi_provider_waterfall: "Multi-Provider Waterfall",
} as const;
export type ProviderCategory = keyof typeof PROVIDER_CATEGORIES;

export type Pricing = Readonly<{
  // Cash per lookup that finds something, and per lookup that does not.
  foundUsd: number | null;
  missUsd: number | null;
  // Or credits, for providers billed in their own credits.
  foundCredits: number | null;
  missCredits: number | null;
  // Added when a personal email is returned, for providers that sell it as a
  // separate product. Live costs come from the provider's own billing.
  personalExtraUsd: number | null;
  note: string;
}>;

export type ProviderSpec = Readonly<{
  id: string;
  label: string;
  category: ProviderCategory;
  // "treg" is disclosed with results, since it adds latency and sets prices.
  transport: "direct" | "treg";
  kinds: readonly ContactKind[];
  pricing: Readonly<Record<ContactKind, Pricing>>;
  // Whether the provider can take this person for this kind; one that cannot
  // reports not_applicable, which never counts as a miss.
  eligible(person: Person, kind: ContactKind): boolean;
  // Why our accounts could not run a kind, printed in the report when a run
  // leaves that kind out (see withKinds).
  noAccess?: Readonly<Partial<Record<ContactKind, string>>>;
}>;

const hasLinkedIn = (person: Person) => person.linkedinUrl !== null;
const hasNameAndDomain = (person: Person) =>
  person.firstName !== null &&
  person.lastName !== null &&
  person.companyDomain !== null;
const anyone = () => true;

const usd = (
  foundUsd: number,
  missUsd: number,
  note: string,
  personalExtraUsd: number | null = null
): Pricing => ({
  foundUsd,
  missUsd,
  foundCredits: null,
  missCredits: null,
  personalExtraUsd,
  note,
});
const credits = (
  foundCredits: number,
  missCredits: number,
  note: string
): Pricing => ({
  foundUsd: null,
  missUsd: null,
  foundCredits,
  missCredits,
  personalExtraUsd: null,
  note,
});

export const PROVIDERS: readonly ProviderSpec[] = [
  {
    id: "renidly",
    label: "Renidly",
    category: "email_phone_api",
    transport: "direct",
    kinds: ["email", "phone"],
    pricing: {
      email: credits(5, 0, "5 credits per email found"),
      phone: credits(
        5,
        1,
        "5 credits found, 1 not found; not carrier-verified"
      ),
    },
    // Email by LinkedIn URL or name + domain; phone by LinkedIn URL only.
    eligible: (person, kind) =>
      hasLinkedIn(person) || (kind === "email" && hasNameAndDomain(person)),
  },
  {
    id: "context",
    label: "Context.dev",
    category: "live_web_research",
    transport: "direct",
    kinds: ["email", "phone"],
    pricing: {
      email: credits(100, 0, "Answers API, ultra mode: 100 credits per answer"),
      phone: credits(100, 0, "Answers API, ultra mode: 100 credits per answer"),
    },
    eligible: anyone,
  },
  {
    id: "apollo",
    label: "Apollo",
    category: "static_b2b",
    transport: "treg",
    kinds: ["email", "phone"],
    pricing: {
      email: usd(0.026, 0, "$0.026 per matched person"),
      phone: usd(0.234, 0, "$0.026 match + $0.208 per revealed mobile"),
    },
    eligible: (person) => hasLinkedIn(person) || hasNameAndDomain(person),
  },
  {
    id: "crustdata",
    label: "Crustdata",
    category: "people_graph",
    transport: "treg",
    kinds: ["email", "phone"],
    pricing: {
      // $0.30 per credit: base 1 + work email 1 (personal email +2), phone 2.
      email: usd(
        0.6,
        0.3,
        "base + work email credits at $0.30; personal email 2 more",
        0.6
      ),
      phone: usd(0.9, 0.3, "base + phone credits at $0.30"),
    },
    eligible: hasLinkedIn,
    noAccess: {
      phone: "Crustdata opens phone fields only after a sales call",
    },
  },
  {
    id: "sixtyfour",
    label: "Sixtyfour",
    category: "agentic_research",
    transport: "treg",
    kinds: ["email", "phone"],
    pricing: {
      email: usd(
        0.15,
        0,
        "find_email $0.15, personal email $0.60, misses free",
        0.6
      ),
      phone: usd(0.9, 0, "find_phone $0.90, misses free"),
    },
    eligible: anyone,
  },
  {
    id: "clay",
    label: "Clay",
    category: "multi_provider_waterfall",
    // Not on treg.to (checked 27 Nov 2026): called with our own key.
    transport: "direct",
    kinds: ["email", "phone"],
    // Clay's own estimate per run (`clay routines get`, 29 Nov 2026), charged
    // whether or not it finds; live credits come from the balance. Each run
    // also uses a few action executions, a separate Clay budget.
    pricing: {
      email: credits(1.1, 1.1, "Clay-managed Work Email, Clay's estimate"),
      phone: credits(
        10.3,
        10.3,
        "Clay-managed Mobile Phone Number, Clay's estimate"
      ),
    },
    // The managed routines' required inputs. Work Email takes the domain as
    // the company name when a person has no company name (clayInputs).
    eligible: (person, kind) =>
      kind === "email"
        ? person.companyDomain !== null
        : person.company !== null && hasLinkedIn(person),
    noAccess: {
      phone:
        "Clay runs phone lookups only on a paid plan; the workspace is on a trial",
    },
  },
];

export const providerById = (id: string) => {
  const spec = PROVIDERS.find((item) => item.id === id);
  if (!spec) throw new Error(`Unknown provider ${id}.`);
  return spec;
};

/** One lookup: the adapter for a provider, live or synthetic. */
export type ContactLookup = (
  spec: ProviderSpec,
  person: Person,
  kind: ContactKind
) => Promise<LookupOutcome>;

/**
 * The provider limited to some kinds, for an account that cannot do the rest
 * (Clay or Crustdata without phone access). Its other kinds are left out of
 * the plan and the report, never run and never counted as misses.
 */
export const withKinds = (
  spec: ProviderSpec,
  kinds: readonly ContactKind[] | undefined
): ProviderSpec =>
  kinds
    ? { ...spec, kinds: spec.kinds.filter((kind) => kinds.includes(kind)) }
    : spec;

/** Whether the provider can take this person for this kind at all. */
export const applies = (
  spec: ProviderSpec,
  person: Person,
  kind: ContactKind
) => spec.kinds.includes(kind) && spec.eligible(person, kind);

/** The outcome for a person the provider cannot take: no call, no cost. */
export const notApplicable = (
  spec: ProviderSpec,
  person: Person,
  kind: ContactKind
): LookupOutcome => ({
  providerId: spec.id,
  personId: person.id,
  kind,
  status: "not_applicable",
  contacts: [],
  latencyMs: 0,
  costUsd: 0,
  credits: 0,
});

/** Runs a lookup only for people the provider can take; the rest are not_applicable at no cost. */
export async function lookupOrSkip(
  lookup: ContactLookup,
  spec: ProviderSpec,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  if (!applies(spec, person, kind)) return notApplicable(spec, person, kind);
  return lookup(spec, person, kind);
}
