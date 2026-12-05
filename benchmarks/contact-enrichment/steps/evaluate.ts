import {
  anchorFalsePositives,
  providerMetrics,
  type EmailSlice,
  type ProviderMetrics,
  type Slice,
} from "../analysis/metrics";
import { buildContactReport, type ContactReport } from "../analysis/report";
import { chains, recommend, simulateChain } from "../analysis/waterfall";
import {
  PROVIDERS,
  lookupOrSkip,
  type ContactLookup,
  type ProviderSpec,
} from "../providers/catalog";
import {
  CONTACT_KINDS,
  PERSONA_BUCKETS,
  type Anchor,
  type LookupOutcome,
  type Person,
} from "../setup/schema";
import { gradeOutcomes, type Verifiers } from "../validation/grade";

/**
 * One evaluation: every provider for every person and kind, one lookup at a
 * time (no batching, as for every benchmark), then the verifiers, metrics,
 * waterfall and the aggregate report. Anchors' known contacts are never
 * passed to a lookup; they are used only when grading.
 */

export async function runLookups(
  people: readonly Person[],
  lookup: ContactLookup,
  providers: readonly ProviderSpec[] = PROVIDERS
) {
  const outcomes: LookupOutcome[] = [];
  for (const person of people)
    for (const spec of providers)
      for (const kind of CONTACT_KINDS)
        outcomes.push(await lookupOrSkip(lookup, spec, person, kind));
  return outcomes;
}

export async function evaluate(args: {
  runId: string;
  mode: "dry-run" | "live";
  people: readonly Person[];
  anchors: readonly Anchor[];
  outcomes: readonly LookupOutcome[];
  verifiers: Verifiers;
  providers?: readonly ProviderSpec[];
}): Promise<ContactReport> {
  const providers = args.providers ?? PROVIDERS;
  const people = new Map(args.people.map((person) => [person.id, person]));
  const anchors = new Map(
    args.anchors.map((anchor) => [anchor.personId, anchor])
  );
  const { graded, emailChecks, phoneChecks } = await gradeOutcomes(
    args.outcomes,
    people,
    anchors,
    args.verifiers
  );
  const slices: Slice[] = ["all", ...PERSONA_BUCKETS];
  const metrics: ProviderMetrics[] = [];
  for (const spec of providers)
    for (const kind of spec.kinds)
      for (const slice of slices)
        for (const emailType of (kind === "email"
          ? ["any", "work", "personal"]
          : ["any"]) as EmailSlice[])
          for (const level of ["strict", "inclusive"] as const)
            metrics.push(
              providerMetrics({
                providerId: spec.id,
                kind,
                slice,
                emailType,
                level,
                outcomes: args.outcomes,
                graded,
                people,
              })
            );
  const personIds = args.people.map((person) => person.id);
  const waterfall = CONTACT_KINDS.flatMap((kind) =>
    recommend(
      chains(
        providers
          .filter((spec) => spec.kinds.includes(kind))
          .map((spec) => spec.id),
        3
      ).map((chain) =>
        simulateChain({
          chain,
          kind,
          level: "strict",
          personIds,
          outcomes: args.outcomes,
          graded,
        })
      )
    )
  );
  const anchorIds = new Set(anchors.keys());
  const byBucket = Object.fromEntries(
    PERSONA_BUCKETS.map((bucket) => [
      bucket,
      args.people.filter((person) => person.personaBucket === bucket).length,
    ])
  ) as ContactReport["people"]["byBucket"];
  return buildContactReport({
    runId: args.runId,
    mode: args.mode,
    people: { total: args.people.length, anchors: anchors.size, byBucket },
    verifierChecks: { emailChecks, phoneChecks },
    metrics,
    waterfall,
    anchors: providers.flatMap((spec) =>
      spec.kinds.map((kind) => ({
        providerId: spec.id,
        kind,
        falsePositives: anchorFalsePositives({
          providerId: spec.id,
          kind,
          level: "strict",
          graded,
          anchorIds,
        }),
      }))
    ),
  });
}
