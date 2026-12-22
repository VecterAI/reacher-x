import { z } from "zod";
import {
  PersonalDataError,
  personalDataFindings,
} from "../../core/analysis/publish";
import type { ProportionEstimate } from "../../core/analysis/stats";
import { PROVIDERS, PROVIDER_CATEGORIES } from "../providers/catalog";
import { CONTACT_KINDS, PERSONA_BUCKETS } from "../setup/schema";
import type { ProviderMetrics } from "./metrics";
import type { ChainResult } from "./waterfall";

/**
 * The contact-enrichment report holds totals only. Before it is printed or
 * written anywhere public it must pass a strict schema, whose text fields
 * take only approved values, and a scan that refuses personal fields, links,
 * email addresses and phone numbers (issue #171: names, emails, phones or
 * profile URLs in public output are a hard failure).
 */

const count = z.number().int().nonnegative();
const amount = z.number().finite().nonnegative();
const estimate = z.strictObject({
  successes: count,
  trials: count,
  interval: z
    .strictObject({
      method: z.literal("wilson"),
      confidence: z.literal(0.95),
      lower: z.number().min(0).max(1),
      upper: z.number().min(0).max(1),
    })
    .nullable(),
});
const providerId = z.enum(
  PROVIDERS.map((item) => item.id) as [string, ...string[]]
);

const metricsRow = z.strictObject({
  providerId,
  kind: z.enum(CONTACT_KINDS),
  slice: z.enum(["all", ...PERSONA_BUCKETS]),
  emailType: z.enum(["any", "work", "personal", "unknown"]),
  level: z.enum(["strict", "inclusive"]),
  eligible: count,
  notApplicable: count,
  hitRate: estimate,
  otherDomainHits: count,
  unlabelledHits: count,
  returned: count,
  precision: estimate,
  costUsd: amount,
  credits: amount,
  costPerHitUsd: amount.nullable(),
  creditsPerHit: amount.nullable(),
  latencyP50Ms: amount.nullable(),
  latencyP95Ms: amount.nullable(),
  errorRate: estimate,
});

const chainRow = z.strictObject({
  chain: z.array(providerId).min(1).max(3),
  kind: z.enum(CONTACT_KINDS),
  level: z.enum(["strict", "inclusive"]),
  eligible: count,
  coverage: estimate,
  costUsd: amount,
  // Each provider's own credits; never added across providers.
  creditsByProvider: z.array(z.strictObject({ providerId, credits: amount })),
  costPerHitUsd: amount.nullable(),
  meanLatencyMs: amount.nullable(),
});

// "ce-dry-run", or a frozen plan's digest prefix and the step, so a run ID
// cannot carry a name, a date or any other free text.
export const CONTACT_RUN_ID =
  /^ce-(?:dry-run|[a-f0-9]{12}-(?:smoke|pilot|main))$/;

export const contactReportSchema = z.strictObject({
  runId: z.string().regex(CONTACT_RUN_ID),
  mode: z.enum(["dry-run", "live"]),
  people: z.strictObject({
    total: count,
    anchors: count,
    byBucket: z.record(z.enum(PERSONA_BUCKETS), count),
  }),
  verifierChecks: z.strictObject({ emailChecks: count, phoneChecks: count }),
  metrics: z.array(metricsRow),
  waterfall: z.array(chainRow),
  anchors: z.array(
    z.strictObject({
      providerId,
      kind: z.enum(CONTACT_KINDS),
      falsePositives: estimate,
    })
  ),
});
export type ContactReport = z.infer<typeof contactReportSchema>;

// Seven or more digits, allowing the separators phone numbers are written with.
const PHONE_TEXT = /\+?\d(?:[\s().-]?\d){6,}/;

/** Every place personal data appears in the value or its rendering. */
export function contactPersonalDataFindings(value: unknown, path = "$") {
  const findings = personalDataFindings(value, path);
  const scan = (item: unknown, at: string): void => {
    // The run ID's fixed shape (CONTACT_RUN_ID) already rules out personal
    // data; its digest part can hold long digit runs.
    if (at === `${path}.runId`) return;
    if (typeof item === "string") {
      if (PHONE_TEXT.test(item)) findings.push(`${at}: phone-like text`);
    } else if (Array.isArray(item))
      item.forEach((entry, index) => scan(entry, `${at}[${index}]`));
    else if (item !== null && typeof item === "object")
      for (const [key, entry] of Object.entries(item))
        scan(entry, `${at}.${key}`);
  };
  scan(value, path);
  return findings;
}

/** The validated report, or a PersonalDataError naming where personal data appeared. */
export function assertContactAggregateOnly(report: unknown): ContactReport {
  const findings = contactPersonalDataFindings(report);
  const parsed = contactReportSchema.safeParse(report);
  if (!parsed.success)
    findings.push(
      ...parsed.error.issues.map(
        (issue) => `$.${issue.path.join(".")}: ${issue.message}`
      )
    );
  if (findings.length)
    throw new PersonalDataError(
      `Contact report refused: ${findings.slice(0, 10).join("; ")}`
    );
  return parsed.data!;
}

export function buildContactReport(args: {
  runId: string;
  mode: "dry-run" | "live";
  people: ContactReport["people"];
  verifierChecks: ContactReport["verifierChecks"];
  metrics: readonly ProviderMetrics[];
  waterfall: readonly ChainResult[];
  anchors: ContactReport["anchors"];
}): ContactReport {
  return assertContactAggregateOnly({
    ...args,
    metrics: args.metrics.map((row) => ({ ...row })),
    waterfall: args.waterfall.map((row) => ({
      chain: [...row.chain],
      kind: row.kind,
      level: row.level,
      eligible: row.eligible,
      coverage: row.coverage,
      costUsd: row.costUsd,
      creditsByProvider: Object.entries(row.creditsByProvider).map(
        ([id, credits]) => ({ providerId: id, credits })
      ),
      costPerHitUsd: row.costPerHitUsd,
      meanLatencyMs: row.meanLatencyMs,
    })),
  });
}

const pct = (value: Pick<ProportionEstimate, "successes" | "trials">) =>
  value.trials
    ? `${((100 * value.successes) / value.trials).toFixed(0)}%`
    : "-";
const ci = (value: ProportionEstimate) =>
  value.interval
    ? ` (${(100 * value.interval.lower).toFixed(0)}-${(100 * value.interval.upper).toFixed(0)}%)`
    : "";
// Whole numbers with thousands separators, so no figure reads as a phone number.
const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const fixed = (value: number, digits: number) =>
  value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const money = (value: number | null) =>
  value === null ? "-" : `$${fixed(value, value < 1 ? 3 : 2)}`;
const ms = (value: number | null) =>
  value === null ? "-" : `${fixed(value / 1000, 1)}s`;
/** Cash per hit, credits per hit, or both for a provider billed in both. */
const perHit = (usd: number | null, credits: number | null) =>
  [
    ...(usd !== null ? [money(usd)] : []),
    ...(credits !== null ? [`${fixed(credits, 2)} credits`] : []),
  ].join(" + ") || "-";
const label = (id: string) => PROVIDERS.find((item) => item.id === id)!.label;
// Each seed's column heading in the by-seed table.
const SEED_LABEL: Readonly<Record<(typeof PERSONA_BUCKETS)[number], string>> = {
  linkedin_b2b: "LinkedIn B2B",
  founder_creator_candidate: "LinkedIn founder / creator / candidate",
  x_with_domain: "X with domain",
  x_handle_only: "X handle only",
};
/** A rate with its counts, so a small sample reads as one. */
const rateOf = (value: ProportionEstimate) =>
  value.trials ? `${pct(value)} (${value.successes}/${value.trials})` : "-";

/** Markdown for the report; refused if the rendering holds personal data. */
export function renderContactReport(input: ContactReport) {
  const report = assertContactAggregateOnly(input);
  const find = (
    id: string,
    kind: string,
    emailType: string,
    level: string,
    slice: string = "all"
  ) =>
    report.metrics.find(
      (row) =>
        row.providerId === id &&
        row.kind === kind &&
        row.slice === slice &&
        row.emailType === emailType &&
        row.level === level
    );
  const lines = [
    `# Contact enrichment: ${report.runId}${report.mode === "dry-run" ? " (dry run, synthetic data)" : ""}`,
    "",
    `People: ${whole(report.people.total)} (${PERSONA_BUCKETS.map((bucket) => `${bucket} ${whole(report.people.byBucket[bucket] ?? 0)}`).join(", ")}), anchors ${whole(report.people.anchors)}. Verifier checks: ${whole(report.verifierChecks.emailChecks)} emails, ${whole(report.verifierChecks.phoneChecks)} phones (each unique string once).`,
  ];
  for (const kind of CONTACT_KINDS) {
    lines.push(
      "",
      `## ${kind === "email" ? "Email" : "Phone"}`,
      "",
      kind === "email"
        ? "| Provider | Type | Transport | Eligible | N/A | Hit rate (strict) | Hit rate (with catch-all) | Work | Personal | Other domain | Unlabelled | Precision | Cost per hit | p50 / p95 | Errors |"
        : "| Provider | Type | Transport | Eligible | N/A | Hit rate (mobile) | Hit rate (any live line) | Precision | Cost per hit | p50 / p95 | Errors |",
      kind === "email"
        ? "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
        : "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    );
    for (const spec of PROVIDERS) {
      const strict = find(spec.id, kind, "any", "strict");
      const inclusive = find(spec.id, kind, "any", "inclusive");
      if (!strict || !inclusive) continue;
      const cells = [
        spec.label,
        PROVIDER_CATEGORIES[spec.category],
        spec.transport === "treg" ? "treg.to" : "direct",
        whole(strict.eligible),
        whole(strict.notApplicable),
        `${pct(strict.hitRate)}${ci(strict.hitRate)}`,
        pct(inclusive.hitRate),
        ...(kind === "email"
          ? [
              ...(["work", "personal"] as const).map((type) => {
                const row = find(spec.id, kind, type, "strict");
                return row ? pct(row.hitRate) : "-";
              }),
              whole(strict.otherDomainHits),
              whole(strict.unlabelledHits),
            ]
          : []),
        pct(strict.precision),
        perHit(strict.costPerHitUsd, strict.creditsPerHit),
        `${ms(strict.latencyP50Ms)} / ${ms(strict.latencyP95Ms)}`,
        pct(strict.errorRate),
      ];
      lines.push(`| ${cells.join(" | ")} |`);
    }
    // Providers this run used for another kind only, with the reason.
    const leftOut = PROVIDERS.filter(
      (spec) =>
        spec.kinds.includes(kind) &&
        !find(spec.id, kind, "any", "strict") &&
        CONTACT_KINDS.some((other) => find(spec.id, other, "any", "strict"))
    );
    if (leftOut.length)
      lines.push(
        "",
        `Not tested on ${kind === "email" ? "emails" : "phones"}: ${leftOut
          .map((spec) =>
            spec.noAccess?.[kind]
              ? `${spec.label} (${spec.noAccess[kind]})`
              : spec.label
          )
          .join("; ")}.`
      );
    if (kind === "email")
      lines.push(
        "",
        "Work and Personal use each provider's best address of that type, so together they can exceed the overall hit rate, which uses its best address of any type. Other domain counts hits at neither the person's company domain nor a consumer mailbox. Unlabelled counts hits at a business address for people with no known company domain, which can be neither Work nor Other domain."
      );
  }
  lines.push(
    "",
    "## By seed",
    "",
    "Strict hit rate for each way a person was found, as hits / eligible. Samples per seed are small: read the counts, not only the percentages.",
    "",
    `| Provider | Kind | ${PERSONA_BUCKETS.map((bucket) => SEED_LABEL[bucket]).join(" | ")} |`,
    `| --- | --- | ${PERSONA_BUCKETS.map(() => "---:").join(" | ")} |`
  );
  for (const kind of CONTACT_KINDS)
    for (const spec of PROVIDERS) {
      if (!find(spec.id, kind, "any", "strict")) continue;
      const cells = PERSONA_BUCKETS.map((bucket) => {
        const row = find(spec.id, kind, "any", "strict", bucket);
        return row ? rateOf(row.hitRate) : "-";
      });
      lines.push(`| ${spec.label} | ${kind} | ${cells.join(" | ")} |`);
    }
  lines.push(
    "",
    "## Waterfall (offline, no extra spend)",
    "",
    "The best chain of each length: most people with a verified contact (over everyone in the dataset), then fewest providers billed in credits, then lowest cash cost. A step runs only when the earlier ones found nothing verified. Credits are each provider's own unit and have no dollar rate yet, so they are listed per provider, never added up, and never counted as free.",
    "",
    "| Kind | Steps | Chain | Coverage | Cash cost | Credits used | Cash per hit | Mean time |",
    "| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |",
    ...report.waterfall.map(
      (row) =>
        `| ${row.kind} | ${row.chain.length} | ${row.chain.map(label).join(" → ")} | ${pct(row.coverage)} | ${money(row.costUsd)} | ${row.creditsByProvider.map((item) => `${label(item.providerId)} ${whole(item.credits)}`).join(", ") || "-"} | ${money(row.costPerHitUsd)} | ${ms(row.meanLatencyMs)} |`
    ),
    "",
    "## Ground-truth anchors: wrong-person contacts",
    "",
    "| Provider | Kind | Wrong person / verified |",
    "| --- | --- | ---: |",
    ...report.anchors.map(
      (row) =>
        `| ${label(row.providerId)} | ${row.kind} | ${whole(row.falsePositives.successes)} / ${whole(row.falsePositives.trials)} |`
    ),
    "",
    "Method: hit rates leave out people a provider cannot take (N/A). Every contact is checked by neutral verifiers, never by the provider's own flags. A carrier lookup shows an active line, not who owns it; the anchors measure ownership. Context.dev is live web research, not a contact database. Clay is a multi-provider waterfall; its Work Email routine needs a company name, so a person with only a company domain was sent the domain as the company name. treg.to adds its own latency and sets those providers' prices."
  );
  const markdown = lines.join("\n");
  const leaked = contactPersonalDataFindings(
    markdown.replaceAll(report.runId, "ce-run"),
    "markdown"
  );
  if (leaked.length)
    throw new PersonalDataError(
      `Contact report refused: ${leaked.slice(0, 10).join("; ")}`
    );
  return markdown;
}
