/**
 * Aggregate results of the open contact enrichment benchmark (120 people,
 * December 2026). Counts only, no personal data. Percentages are derived from
 * the counts so the charts and the post can never disagree.
 */

export const CONTACT_KINDS = ["email", "phone"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export const PROVIDERS = [
  "Renidly",
  "Apollo",
  "Crustdata",
  "Sixtyfour",
  "Clay",
  "Context.dev",
] as const;
export type Provider = (typeof PROVIDERS)[number];

export const PEOPLE_GROUPS = [
  { id: "all", label: "Everyone" },
  { id: "linkedinBusiness", label: "LinkedIn, business roles" },
  { id: "linkedinFounders", label: "LinkedIn, founders and creators" },
  { id: "xWebsite", label: "X, with a website" },
  { id: "xHandle", label: "X, handle only" },
] as const;
export type PeopleGroup = (typeof PEOPLE_GROUPS)[number]["id"];

/** [verified contacts found, people the provider could look up] */
type Count = readonly [found: number, eligible: number];
type GroupResults = Partial<Record<Provider, Count>>;

/** A missing provider could not look up anyone in that group, or was not tested. */
const HIT_COUNTS = {
  email: {
    all: {
      Renidly: [27, 90],
      Apollo: [25, 90],
      Crustdata: [15, 60],
      Sixtyfour: [29, 120],
      Clay: [8, 37],
      "Context.dev": [13, 120],
    },
    linkedinBusiness: {
      Renidly: [14, 30],
      Apollo: [10, 30],
      Sixtyfour: [10, 30],
      Crustdata: [8, 30],
      "Context.dev": [0, 30],
    },
    linkedinFounders: {
      Sixtyfour: [13, 30],
      Clay: [3, 7],
      Renidly: [9, 30],
      Apollo: [9, 30],
      Crustdata: [7, 30],
      "Context.dev": [6, 30],
    },
    xWebsite: {
      Apollo: [6, 30],
      Sixtyfour: [6, 30],
      Clay: [5, 30],
      Renidly: [4, 30],
      "Context.dev": [4, 30],
    },
    xHandle: {
      "Context.dev": [3, 30],
      Sixtyfour: [0, 30],
    },
  },
  phone: {
    all: {
      Apollo: [23, 90],
      Sixtyfour: [27, 120],
      Renidly: [4, 60],
      "Context.dev": [4, 120],
    },
    linkedinBusiness: {
      Sixtyfour: [12, 30],
      Apollo: [11, 30],
      Renidly: [3, 30],
      "Context.dev": [0, 30],
    },
    linkedinFounders: {
      Apollo: [9, 30],
      Sixtyfour: [9, 30],
      "Context.dev": [2, 30],
      Renidly: [1, 30],
    },
    xWebsite: {
      Sixtyfour: [6, 30],
      Apollo: [3, 30],
      "Context.dev": [1, 30],
    },
    xHandle: {
      "Context.dev": [1, 30],
      Sixtyfour: [0, 30],
    },
  },
} as const satisfies Record<ContactKind, Record<PeopleGroup, GroupResults>>;

export const TOTAL_PEOPLE = 120;

/** Providers billed in their own credits rather than cash during the benchmark. */
export const CREDIT_PROVIDERS: readonly Provider[] = ["Renidly", "Context.dev"];

export const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
});

/**
 * Best chain per length, replayed offline on the same 120 people. Each step puts
 * one more provider at the front; later providers only run when earlier ones
 * found nothing verified. Cash excludes credits from CREDIT_PROVIDERS.
 */
const WATERFALLS = {
  email: [
    { added: "Sixtyfour", found: 29, cashPerFound: 0.3 },
    { added: "Context.dev", found: 37, cashPerFound: 0.21 },
    { added: "Renidly", found: 43, cashPerFound: 0.11 },
  ],
  phone: [
    { added: "Sixtyfour", found: 27, cashPerFound: 1.67 },
    { added: "Apollo", found: 33, cashPerFound: 1.12 },
    { added: "Context.dev", found: 36, cashPerFound: 0.99 },
  ],
} as const satisfies Record<
  ContactKind,
  ReadonlyArray<{ added: Provider; found: number; cashPerFound: number }>
>;

export const toPercent = (found: number, total: number) =>
  Math.round((found / total) * 100);

/** Providers ranked by verified hit rate for one kind and group, plus the ones left out. */
export function getProviderRates(kind: ContactKind, group: PeopleGroup) {
  const counts: GroupResults = HIT_COUNTS[kind][group];
  const rates = PROVIDERS.flatMap((provider) => {
    const count = counts[provider];
    if (!count) return [];
    const [found, eligible] = count;
    return [{ provider, found, eligible, rate: toPercent(found, eligible) }];
  }).sort((a, b) => b.rate - a.rate || b.found - a.found);
  const missing = PROVIDERS.filter((provider) => !counts[provider]);
  return { rates, missing };
}

/** Waterfall steps with the full chain each step represents. */
export function getWaterfallSteps(kind: ContactKind) {
  const steps = WATERFALLS[kind];
  return steps.map((step, index) => ({
    ...step,
    chain: steps
      .slice(0, index + 1)
      .map((item) => item.added)
      .reverse(),
    coverage: toPercent(step.found, TOTAL_PEOPLE),
  }));
}
