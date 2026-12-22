import assert from "node:assert/strict";
import test from "node:test";
import {
  anchorFalsePositives,
  percentile,
  providerMetrics,
} from "../../contact-enrichment/analysis/metrics";
import {
  chains,
  recommend,
  simulateChain,
} from "../../contact-enrichment/analysis/waterfall";
import { syntheticPeople } from "../../contact-enrichment/dryRun/synthetic";
import type { LookupOutcome } from "../../contact-enrichment/setup/schema";
import type { GradedContact } from "../../contact-enrichment/validation/grade";

// Synthetic outcomes only.
const people = syntheticPeople().slice(0, 4);
const byId = new Map(people.map((person) => [person.id, person]));
const [p1, p2, p3, p4] = people.map((person) => person.id) as [
  string,
  string,
  string,
  string,
];

const outcome = (
  providerId: string,
  personId: string,
  status: LookupOutcome["status"],
  costUsd = 0.1,
  latencyMs = 1_000
): LookupOutcome => ({
  providerId,
  personId,
  kind: "email",
  status,
  contacts: [],
  latencyMs,
  costUsd: status === "not_applicable" ? 0 : costUsd,
  credits: 0,
});
const graded = (
  providerId: string,
  personId: string,
  rank: number,
  verdict: GradedContact["verdict"],
  extra: Partial<GradedContact> = {}
): GradedContact => ({
  providerId,
  personId,
  kind: "email",
  rank,
  value: `${providerId}-${personId}-${rank}@example.test`,
  emailType: "work",
  verdict,
  identity: "unknown",
  otherDomain: false,
  ...extra,
});

test("the hit rate uses each person's best contact over the people the provider could take; precision uses all", () => {
  const outcomes = [
    outcome("apollo", p1, "found", 0.1, 1_000),
    outcome("apollo", p2, "found", 0.1, 3_000),
    outcome("apollo", p3, "not_found", 0, 2_000),
    outcome("apollo", p4, "not_applicable"),
  ];
  const contacts = [
    // p1: best is verified, the second is not.
    graded("apollo", p1, 0, "verified_deliverable"),
    graded("apollo", p1, 1, "invalid_bounce"),
    // p2: best is catch-all, the second deliverable; the best decides.
    graded("apollo", p2, 0, "catch_all"),
    graded("apollo", p2, 1, "verified_deliverable"),
  ];
  const metrics = (level: "strict" | "inclusive") =>
    providerMetrics({
      providerId: "apollo",
      kind: "email",
      slice: "all",
      emailType: "any",
      level,
      outcomes,
      graded: contacts,
      people: byId,
    });
  const strict = metrics("strict");
  assert.equal(strict.eligible, 3);
  assert.equal(strict.notApplicable, 1);
  assert.deepEqual([strict.hitRate.successes, strict.hitRate.trials], [1, 3]);
  assert.deepEqual(
    [strict.precision.successes, strict.precision.trials],
    [2, 4]
  );
  assert.ok(Math.abs(strict.costUsd - 0.2) < 1e-9);
  assert.ok(Math.abs(strict.costPerHitUsd! - 0.2) < 1e-9);
  assert.equal(strict.latencyP50Ms, 2_000);
  assert.equal(metrics("inclusive").hitRate.successes, 2);
});

test("the email type slice uses the best contact of that type", () => {
  const outcomes = [outcome("clay", p1, "found")];
  const contacts = [
    graded("clay", p1, 0, "invalid_bounce", { emailType: "work" }),
    graded("clay", p1, 1, "verified_deliverable", { emailType: "personal" }),
  ];
  const hits = (emailType: "work" | "personal" | "any") =>
    providerMetrics({
      providerId: "clay",
      kind: "email",
      slice: "all",
      emailType,
      level: "strict",
      outcomes,
      graded: contacts,
      people: byId,
    }).hitRate.successes;
  assert.deepEqual([hits("any"), hits("work"), hits("personal")], [0, 0, 1]);
});

test("a business-address hit for a person with no known company domain is counted as unlabelled", () => {
  const outcomes = [
    outcome("renidly", p1, "found"),
    outcome("renidly", p2, "found"),
    outcome("renidly", p3, "found"),
  ];
  const contacts = [
    // No company domain on file: the type cannot be told.
    graded("renidly", p1, 0, "verified_deliverable", {
      emailType: "unknown",
      otherDomain: null,
    }),
    // A known domain that does not match: another domain, not unlabelled.
    graded("renidly", p2, 0, "verified_deliverable", {
      emailType: "unknown",
      otherDomain: true,
    }),
    graded("renidly", p3, 0, "verified_deliverable"),
  ];
  const strict = providerMetrics({
    providerId: "renidly",
    kind: "email",
    slice: "all",
    emailType: "any",
    level: "strict",
    outcomes,
    graded: contacts,
    people: byId,
  });
  assert.equal(strict.hitRate.successes, 3);
  assert.equal(strict.otherDomainHits, 1);
  assert.equal(strict.unlabelledHits, 1);
});

test("anchors count deliverable contacts that belong to someone else", () => {
  const anchorIds = new Set([p1]);
  const rate = anchorFalsePositives({
    providerId: "apollo",
    kind: "email",
    level: "strict",
    anchorIds,
    graded: [
      graded("apollo", p1, 0, "verified_deliverable", {
        identity: "confirmed",
      }),
      graded("apollo", p1, 1, "verified_deliverable", {
        identity: "contradicted",
      }),
      // Undeliverable, so not a wrong-person hit.
      graded("apollo", p1, 2, "invalid_bounce", { identity: "contradicted" }),
      // Not an anchor.
      graded("apollo", p2, 0, "verified_deliverable", {
        identity: "contradicted",
      }),
    ],
  });
  assert.deepEqual([rate.successes, rate.trials], [1, 2]);
});

test("every ordered chain of one to three distinct providers is tried", () => {
  const all = chains(["a", "b", "c", "d", "e", "f"], 3);
  assert.equal(all.length, 6 + 6 * 5 + 6 * 5 * 4);
  assert.ok(all.every((chain) => new Set(chain).size === chain.length));
});

test("a chain calls a step only when the earlier ones found nothing verified, and pays only for those", () => {
  const outcomes = [
    outcome("apollo", p1, "found", 0.1),
    outcome("apollo", p2, "not_found", 0.05),
    outcome("apollo", p3, "not_applicable"),
    outcome("sixtyfour", p1, "found", 1),
    outcome("sixtyfour", p2, "found", 1),
    outcome("sixtyfour", p3, "found", 1),
  ];
  const contacts = [
    graded("apollo", p1, 0, "verified_deliverable"),
    graded("sixtyfour", p1, 0, "verified_deliverable"),
    graded("sixtyfour", p2, 0, "verified_deliverable"),
    graded("sixtyfour", p3, 0, "risky_unknown"),
  ];
  const run = (chain: string[]) =>
    simulateChain({
      chain,
      kind: "email",
      level: "strict",
      personIds: [p1, p2, p3, p4],
      outcomes,
      graded: contacts,
    });
  const pair = run(["apollo", "sixtyfour"]);
  // p1 stops at Apollo; p2 falls through; p3 skips Apollo (N/A).
  assert.deepEqual([pair.coverage.successes, pair.coverage.trials], [2, 4]);
  assert.equal(pair.eligible, 3);
  assert.ok(Math.abs(pair.costUsd - (0.1 + 0.05 + 1 + 1)) < 1e-9);
  const best = recommend([run(["apollo"]), pair, run(["sixtyfour"])]);
  assert.deepEqual(
    best.map((item) => item.chain),
    [["sixtyfour"], ["apollo", "sixtyfour"]]
  );
});

test("percentiles interpolate and are null without values", () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.95), 4.8);
});

test("credits stay per provider in a chain, and never decide a ranking except as a tie-break", () => {
  const billed = (
    providerId: string,
    personId: string,
    credits: number
  ): LookupOutcome => ({
    ...outcome(providerId, personId, "found", 0),
    costUsd: 0,
    credits,
  });
  const outcomes = [
    billed("renidly", p1, 5),
    billed("clay", p1, 1),
    billed("renidly", p2, 5),
    billed("clay", p2, 1),
    outcome("apollo", p1, "found", 0.026),
    outcome("apollo", p2, "found", 0.026),
  ];
  const contacts = [
    graded("clay", p2, 0, "verified_deliverable"),
    graded("renidly", p1, 0, "verified_deliverable"),
    graded("apollo", p1, 0, "verified_deliverable"),
    graded("apollo", p2, 0, "verified_deliverable"),
  ];
  const run = (chain: string[]) =>
    simulateChain({
      chain,
      kind: "email",
      level: "strict",
      personIds: [p1, p2],
      outcomes,
      graded: contacts,
    });
  const both = run(["clay", "renidly"]);
  // p1: Clay finds nothing verified, so Renidly runs; p2 stops at Clay.
  assert.deepEqual(both.creditsByProvider, { clay: 2, renidly: 5 });
  assert.equal(both.costUsd, 0);
  // Same coverage: a chain whose cost is all in dollars beats one with
  // credits, even though the credits look free in dollars.
  const [, best] = recommend([run(["apollo"]), both, run(["apollo", "clay"])]);
  assert.deepEqual(best!.chain, ["apollo", "clay"]);
  assert.deepEqual(best!.creditsByProvider, {});
});
