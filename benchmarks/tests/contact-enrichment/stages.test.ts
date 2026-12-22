import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveBenchmarkRoot } from "../../core/setup/env";
import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { BudgetStop } from "../../core/execution/spend";
import {
  syntheticLookup,
  syntheticVerifiers,
} from "../../contact-enrichment/dryRun/synthetic";
import { PROVIDERS } from "../../contact-enrichment/providers/catalog";
import { NotSent } from "../../contact-enrichment/providers/outcome";
import { VerifierUnsent } from "../../contact-enrichment/validation/live";
import {
  EMAIL_CHECK_USD,
  frozenPricing,
  lookupRunId,
  readStageLedger,
  reportRunId,
  runLiveStage,
  type ContactApproval,
  type LiveStepDeps,
} from "../../contact-enrichment/steps/live";
import {
  frozenCreditsPerLookup,
  planStage,
  renderPlan,
} from "../../contact-enrichment/steps/plan";
import {
  syntheticAnchors,
  syntheticPeople,
} from "../../contact-enrichment/dryRun/synthetic";
import { datasetDigest } from "../../contact-enrichment/setup/dataset";
import {
  CONTACT_FROZEN_PATH,
  CONTACT_STAGES,
  freezeDataset,
  loadFrozenDataset,
  saveFrozenDataset,
  stagePeople,
} from "../../contact-enrichment/setup/freeze";
import {
  companyDomainOf,
  linkedInBucket,
  prospectRecord,
  resolveShortLink,
} from "../../contact-enrichment/setup/prospects";
import {
  PERSONA_BUCKETS,
  personSchema,
} from "../../contact-enrichment/setup/schema";

// Synthetic data only.
const FROZEN_AT = "2026-11-30T12:00:00.000Z";

/** A pool with spare people, so a draw has a choice in every bucket. */
function pool() {
  const base = syntheticPeople();
  const spare = base.map((person, i) => ({
    ...person,
    id: `ce-syn-${500 + i}`,
    linkedinUrl: person.linkedinUrl
      ? `https://www.linkedin.com/in/synthetic-spare-${i}`
      : null,
    xHandle: person.xHandle ? `spare_${i}` : null,
  }));
  return [...base, ...spare];
}

test("the freeze draws 120, always keeps the anchors, and puts every bucket and the anchors in the smoke set", () => {
  const people = pool();
  // Anchors from the spare half, which a plain draw need not pick.
  const anchors = syntheticAnchors(people.slice(120)).slice(0, 4);
  const frozen = freezeDataset({
    inputs: [
      { file: "a.json", text: JSON.stringify(people.slice(0, 200)) },
      // An export with a records array is read too.
      {
        file: "b.json",
        text: JSON.stringify({ source: "x", records: people.slice(200) }),
      },
    ],
    anchorsText: JSON.stringify(anchors),
    seed: 171,
    frozenAt: FROZEN_AT,
  });
  assert.equal(frozen.people.length, 120);
  const ids = new Set(frozen.people.map((person) => person.id));
  for (const anchor of anchors) assert.ok(ids.has(anchor.personId));
  assert.deepEqual(
    frozen.sources.map(({ file, records }) => [file, records]),
    [
      ["a.json", 200],
      ["b.json", 40],
    ]
  );
  assert.equal(
    frozen.datasetSha256,
    datasetDigest(frozen.people, frozen.anchors)
  );
  const smoke = stagePeople(frozen, "smoke");
  assert.equal(smoke.length, CONTACT_STAGES.smoke);
  assert.deepEqual(
    [...new Set(smoke.map((person) => person.personaBucket))].sort(),
    [...PERSONA_BUCKETS].sort()
  );
  const smokeIds = new Set(smoke.map((person) => person.id));
  for (const anchor of anchors) assert.ok(smokeIds.has(anchor.personId));
  // Each stage widens the one before.
  const pilot = stagePeople(frozen, "pilot");
  assert.deepEqual(pilot.slice(0, 10), smoke);
  assert.equal(stagePeople(frozen, "main").length, 120);
  // Repeatable.
  assert.deepEqual(
    freezeDataset({
      inputs: [
        { file: "a.json", text: JSON.stringify(people.slice(0, 200)) },
        {
          file: "b.json",
          text: JSON.stringify({ source: "x", records: people.slice(200) }),
        },
      ],
      anchorsText: JSON.stringify(anchors),
      seed: 171,
      frozenAt: FROZEN_AT,
    }),
    frozen
  );
});

test("a frozen dataset whose stage order was changed is refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-contact-"));
  try {
    const people = syntheticPeople();
    const frozen = freezeDataset({
      inputs: [{ file: "a.json", text: JSON.stringify(people) }],
      anchorsText: null,
      seed: 171,
      frozenAt: FROZEN_AT,
    });
    const store = new FileCheckpointStore(root, "ce-freeze");
    await store.withLock(() => saveFrozenDataset(store, frozen));
    assert.equal(
      (await loadFrozenDataset(store)).order.join(),
      frozen.order.join()
    );
    const swapped = [...frozen.order];
    [swapped[9], swapped[10]] = [swapped[10]!, swapped[9]!];
    await store.withLock(() =>
      store.writePrivate(
        CONTACT_FROZEN_PATH,
        JSON.stringify({ ...frozen, order: swapped })
      )
    );
    await assert.rejects(
      loadFrozenDataset(store),
      /not the one its seed gives/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an anchor stands for its duplicates, even when an earlier record shares its profile", () => {
  const people = pool();
  const anchorPerson = { ...people[0]!, id: "ce-anchor-later" };
  // The anchor's record comes after another record of the same profile.
  const frozen = freezeDataset({
    inputs: [
      { file: "a.json", text: JSON.stringify(people) },
      { file: "b.json", text: JSON.stringify([anchorPerson]) },
    ],
    anchorsText: JSON.stringify([
      { personId: anchorPerson.id, emails: [], phones: [] },
    ]),
    seed: 171,
    frozenAt: FROZEN_AT,
  });
  const ids = frozen.people.map((person) => person.id);
  assert.ok(ids.includes(anchorPerson.id));
  assert.ok(!ids.includes(people[0]!.id));
});

test("the freeze refuses unknown or repeated anchors, bad anchor records and inputs that are not people lists", () => {
  const people = pool();
  const freeze = (anchorsText: string | null, text = JSON.stringify(people)) =>
    freezeDataset({
      inputs: [{ file: "a.json", text }],
      anchorsText,
      seed: 1,
      frozenAt: FROZEN_AT,
    });
  assert.equal(freeze(null).anchors.length, 0);
  const anchor = { personId: people[0]!.id, emails: [], phones: [] };
  assert.throws(
    () => freeze(JSON.stringify([{ ...anchor, personId: "ce-nobody" }])),
    /1 kept person\(s\) are not among the input records/
  );
  assert.throws(
    () => freeze(JSON.stringify([anchor, anchor])),
    /Two anchors name the same person/
  );
  // Positions and fields only, never the value.
  assert.throws(
    () => freeze(JSON.stringify([{ ...anchor, phones: ["555"] }])),
    (error: Error) =>
      /Anchor 0: phones\.0/.test(error.message) &&
      !error.message.includes("555")
  );
  assert.throws(() => freeze(null, "{}"), /must be an array of people/);
  assert.throws(() => freeze(null, "not json"), /is not JSON/);
});

// The live stage, on synthetic people with a synthetic lookup, a temporary
// private store and a fake budget: no network.
async function liveFixture() {
  const root = await mkdtemp(join(tmpdir(), "reacherx-contact-"));
  const people = syntheticPeople();
  const frozen = freezeDataset({
    inputs: [{ file: "a.json", text: JSON.stringify(people) }],
    anchorsText: JSON.stringify(syntheticAnchors(people)),
    seed: 171,
    frozenAt: FROZEN_AT,
  });
  const store = new FileCheckpointStore(root, lookupRunId(frozen));
  const calls: string[] = [];
  const checks: string[][] = [];
  // The most each checked call could charge, as passed to the budget.
  const cash: number[] = [];
  const approval: ContactApproval = {
    approvalReference: "synthetic",
    approvedAt: FROZEN_AT,
    providers: PROVIDERS.map((spec) => spec.id),
    spend: {
      approvalReference: "synthetic",
      approvedAt: FROZEN_AT,
      accountLimits: [{ accountId: "treg:synthetic", maxAdditionalUsd: 50 }],
    },
    credits: [],
    metered: [
      { providerId: "renidly", maxCredits: 1_000, perCall: 5 },
      { providerId: "context", maxCredits: 100_000, perCall: 100 },
      // Clay's dearer routine at the frozen prices, as the plan sets it.
      { providerId: "clay", maxCredits: 1_000, perCall: 10.3 },
    ],
  };
  const deps = (overrides: Partial<LiveStepDeps> = {}): LiveStepDeps => ({
    store,
    frozen,
    stage: "smoke",
    approval,
    lookup: async (spec, person, kind) => {
      calls.push(`${spec.id}|${kind}|${person.id}`);
      return syntheticLookup(spec, person, kind);
    },
    verifiers: syntheticVerifiers,
    budget: {
      check: async (ids, nextUsd) => {
        checks.push([...ids]);
        cash.push(nextUsd);
      },
    },
    accountsOf: (id) => (id === "renidly" ? [] : ["treg:synthetic"]),
    contextMode: "ultra",
    variantOf: () => "",
    verifierAccounts: ["treg:synthetic"],
    ...overrides,
  });
  return { root, store, frozen, calls, checks, cash, approval, deps };
}

test("a live stage checkpoints every lookup, reuses them in later stages and reports totals only", async () => {
  const { root, store, frozen, calls, checks, cash, approval, deps } =
    await liveFixture();
  try {
    await store.withLock(async () => {
      const smoke = await runLiveStage(deps());
      assert.equal(smoke.stopped, null);
      // A Treg lookup or check is checked with the most it can charge, its
      // frozen price, since its charge shows only in a later balance read.
      const apolloEmail = frozenPricing(frozen, "apollo").email;
      assert.ok(
        cash.includes(
          Math.max(apolloEmail.foundUsd ?? 0, apolloEmail.missUsd ?? 0)
        )
      );
      assert.ok(cash.includes(EMAIL_CHECK_USD));
      assert.equal(smoke.report?.runId, reportRunId(frozen, "smoke"));
      assert.equal(smoke.report?.people.total, 10);
      assert.match(smoke.markdown ?? "", /## Waterfall/);
      const smokeCalls = calls.length;
      assert.ok(smokeCalls > 0);
      // The budget is checked before every paid call.
      assert.ok(checks.length >= smokeCalls);
      // Run again: nothing is looked up twice.
      await runLiveStage(deps());
      assert.equal(calls.length, smokeCalls);
      // The pilot looks up only its 90 new people.
      const pilot = await runLiveStage(deps({ stage: "pilot" }));
      assert.equal(pilot.report?.people.total, 100);
      // Each stage keeps its own report.
      for (const [stage, total] of [
        ["smoke", 10],
        ["pilot", 100],
      ] as const) {
        const saved = await store.readPrivate(
          store.runFile(`report-${stage}.json`)
        );
        assert.equal(JSON.parse(saved ?? "null")?.people.total, total, stage);
      }
      const smokeIds = new Set(
        stagePeople(frozen, "smoke").map((person) => person.id)
      );
      assert.ok(
        calls
          .slice(smokeCalls)
          .every((call) => !smokeIds.has(call.split("|")[2]!))
      );
      // A provider left out of the approval is left out of the report.
      const withoutClay = await runLiveStage(
        deps({
          approval: {
            ...approval,
            providers: approval.providers.filter((id) => id !== "clay"),
          },
        })
      );
      assert.equal(withoutClay.stopped, null);
      assert.ok(
        withoutClay.report?.metrics.every((row) => row.providerId !== "clay")
      );
      assert.doesNotMatch(withoutClay.markdown ?? "", /\| Clay \|/);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a live stage stops cleanly on its budget, holds a unit that failed mid-call and stops there, and needs a metered limit for a metered provider", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      let allowed = 3;
      const stopped = await runLiveStage(
        deps({
          budget: {
            check: async () => {
              if (allowed-- <= 0)
                throw new BudgetStop(
                  "treg:synthetic reached its approved amount."
                );
            },
          },
        })
      );
      assert.equal(stopped.report, null);
      assert.match(stopped.stopped ?? "", /reached its approved amount/);
      assert.equal(calls.length, 3);

      // A lookup that throws after it started is held, not repeated.
      await assert.rejects(
        runLiveStage(
          deps({
            lookup: async () => {
              throw new Error("socket hang up");
            },
          })
        ),
        /socket hang up/
      );
      const callsBeforeHeld = calls.length;
      const held = await runLiveStage(deps());
      assert.equal(held.report, null);
      assert.equal(held.held, 1);
      assert.match(held.stopped ?? "", /held for review/);
      // The first held lookup stops the stage: nothing more is paid for.
      assert.equal(calls.length, callsBeforeHeld);

      await assert.rejects(
        runLiveStage(
          deps({ approval: { ...approval, providers: ["clay"], metered: [] } })
        ),
        /gives it no metered credit limit/
      );
      await assert.rejects(
        runLiveStage(
          deps({
            approval: { ...approval, providers: ["renidly"], metered: [] },
          })
        ),
        /gives it no metered credit limit/
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stop asked for while the budget is read prevents the call", async () => {
  const { root, store, calls, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      const controller = new AbortController();
      const result = await runLiveStage(
        deps({
          signal: controller.signal,
          budget: { check: async () => controller.abort() },
        })
      );
      assert.match(result.stopped ?? "", /Stopped on request/);
      assert.equal(calls.length, 0);
      // Nothing was started, so nothing is held.
      const again = await runLiveStage(deps());
      assert.equal(again.stopped, null);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an approval can limit a provider to some kinds: the rest are never run, planned or reported", async () => {
  const { root, store, frozen, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      const kinds = { clay: ["email" as const], crustdata: ["email" as const] };
      const plan = await planStage({
        store,
        frozen,
        stage: "smoke",
        providers: ["clay", "crustdata"],
        kinds,
        contextMode: "ultra",
        variantOf: () => "",
      });
      const text = renderPlan(
        plan,
        { treg: "treg:synthetic" },
        {
          renidly: 5,
          context: 100,
          clay: frozenCreditsPerLookup(frozen, "clay", kinds.clay),
        }
      );
      const template = JSON.parse(
        text.slice(text.indexOf("{"))
      ) as ContactApproval;
      assert.deepEqual(template.kinds, kinds);
      // Clay's room per call is its email routine only.
      assert.equal(
        template.metered.find((m) => m.providerId === "clay")!.perCall,
        1.1
      );
      assert.match(text, /Clay email only; Crustdata email only/);

      const result = await runLiveStage(
        deps({
          approval: { ...approval, providers: ["clay", "crustdata"], kinds },
        })
      );
      assert.equal(result.stopped, null);
      assert.ok(calls.length > 0);
      assert.ok(calls.every((call) => call.split("|")[1] === "email"));
      // No phone row, phone chain or phone anchor entry for either provider.
      assert.ok(result.report!.metrics.every((row) => row.kind === "email"));
      assert.ok(result.report!.waterfall.every((row) => row.kind === "email"));
      assert.ok(result.report!.anchors.every((row) => row.kind === "email"));
      const markdown = result.markdown!;
      const phoneSection = markdown.slice(
        markdown.indexOf("## Phone"),
        markdown.indexOf("## By seed")
      );
      assert.match(markdown, /\| Clay \|/);
      assert.doesNotMatch(phoneSection, /\| (Clay|Crustdata) \|/);
      // Nor a phone row in the by-seed table.
      assert.doesNotMatch(markdown, /\| (Clay|Crustdata) \| phone \|/);

      await assert.rejects(
        runLiveStage(
          deps({
            approval: {
              ...approval,
              providers: ["clay"],
              kinds: { apollo: ["email"] },
            },
          })
        ),
        /limits the kinds of apollo, which it does not run/
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Renidly is limited by the credits its answers report, never by a balance", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      // 12 credits at 5 a lookup: room for two, not a third.
      const result = await runLiveStage(
        deps({
          approval: {
            ...approval,
            providers: ["renidly"],
            metered: [{ providerId: "renidly", maxCredits: 12, perCall: 5 }],
          },
          lookup: async (spec, person, kind) => {
            calls.push(`${spec.id}|${kind}|${person.id}`);
            return {
              ...(await syntheticLookup(spec, person, kind)),
              credits: 5,
            };
          },
        })
      );
      assert.match(
        result.stopped ?? "",
        /renidly reached its approved credits/
      );
      assert.equal(calls.length, 2);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("metered credits keep room for the next call, charge unknown credits at the most a call uses, and a refused-unsent call runs again later", async () => {
  const { root, store, frozen, calls, approval, deps } = await liveFixture();
  const contextOnly = (maxCredits: number, perCall = 100) => ({
    ...approval,
    providers: ["context"],
    metered: [{ providerId: "context" as const, maxCredits, perCall }],
  });
  try {
    await store.withLock(async () => {
      // No room for one more call: nothing runs.
      const none = await runLiveStage(deps({ approval: contextOnly(99) }));
      assert.match(none.stopped ?? "", /context reached its approved credits/);
      assert.equal(calls.length, 0);

      // Credits a call does not report are charged its most (100), so 250
      // allows two calls, not more.
      const unreported = await runLiveStage(
        deps({
          approval: contextOnly(250),
          lookup: async (spec, person, kind) => {
            calls.push(`${spec.id}|${kind}|${person.id}`);
            return {
              ...(await syntheticLookup(spec, person, kind)),
              credits: null,
            };
          },
        })
      );
      assert.match(unreported.stopped ?? "", /reached its approved credits/);
      assert.equal(calls.length, 2);

      // A call refused before it was sent stops the stage without an
      // outcome, and the same unit runs again on the next attempt.
      const refused = await runLiveStage(
        deps({
          approval: contextOnly(10_000),
          lookup: async () => {
            throw new NotSent("context:email", 429);
          },
        })
      );
      assert.match(refused.stopped ?? "", /refused before it was sent/);
      assert.match(refused.stopped ?? "", /Nothing was billed/);
      // The plan costs the refused call as one to run, not a held one, and
      // the stage's limit counts the 200 credits it already used.
      const replan = await planStage({
        store,
        frozen,
        stage: "smoke",
        providers: ["context"],
        contextMode: "ultra",
        variantOf: () => "",
      });
      const row = replan.rows[0]!;
      assert.equal(row.heldLookups, 0);
      assert.equal(row.usedCredits, 200);
      const replanText = renderPlan(
        replan,
        { treg: "treg:synthetic" },
        { renidly: 5, context: 100, clay: 1 }
      );
      assert.equal(
        JSON.parse(replanText.slice(replanText.indexOf("{"))).metered[0]
          .maxCredits,
        row.worstCredits + 200
      );
      assert.match(replanText, /already used 200 credits in this stage/);
      const resumed = await runLiveStage(
        deps({ approval: contextOnly(10_000) })
      );
      assert.equal(resumed.stopped, null);
      assert.ok(resumed.report);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a metered lookup cut off by a stop request is held with its room still counted", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      const controller = new AbortController();
      const result = await runLiveStage(
        deps({
          signal: controller.signal,
          contextMode: "fast",
          approval: {
            ...approval,
            providers: ["context"],
            metered: [
              { providerId: "context", maxCredits: 10_000, perCall: 10 },
            ],
          },
          lookup: async (spec, person, kind) => {
            calls.push(`${spec.id}|${kind}|${person.id}`);
            // The stop lands while the provider is still answering.
            controller.abort();
            throw new Error("aborted mid-wait");
          },
        })
      );
      assert.equal(calls.length, 1);
      assert.equal(result.held, 1);
      assert.match(result.stopped ?? "", /held for review/);
      const { ledger, used } = await readStageLedger(store, "smoke");
      // It may have been billed, so its room stays counted for the stage.
      assert.equal(used("context"), 10);
      assert.deepEqual(
        Object.values(ledger).map((entry) => entry.reserved),
        [true]
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a reservation left by a stop between an unsent receipt and its release is cleared on restart", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  // Room for exactly one fast-mode call.
  const contextOnly: ContactApproval = {
    ...approval,
    providers: ["context"],
    metered: [{ providerId: "context", maxCredits: 10, perCall: 10 }],
  };
  try {
    await store.withLock(async () => {
      const refused = await runLiveStage(
        deps({
          contextMode: "fast",
          approval: contextOnly,
          lookup: async () => {
            throw new NotSent("context:email", 429);
          },
        })
      );
      assert.match(refused.stopped ?? "", /Nothing was billed/);
      // The stop lands after the receipt is saved, before the release: the
      // reservation is still in the ledger.
      const { path, ledger } = await readStageLedger(store, "smoke");
      assert.deepEqual(ledger, {});
      // The refused lookup is the only unit so far.
      const units = await readdir(join(root, store.runFile("checkpoints")));
      assert.equal(units.length, 1);
      const unitId = units[0]!.replace(/\.json$/, "");
      await store.writePrivate(
        path,
        JSON.stringify({
          [unitId]: { providerId: "context", credits: 10, reserved: true },
        })
      );
      // The receipt proves nothing was billed: the retry fits, and the
      // unbilled reservation is not kept as held spend.
      const retry = await runLiveStage(
        deps({ contextMode: "fast", approval: contextOnly })
      );
      assert.ok(calls.length >= 1);
      assert.ok(!(retry.stopped ?? "").includes(unitId));
      const after = await readStageLedger(store, "smoke");
      // Settled to its reported credits, with no held copy of the reservation.
      assert.equal(after.ledger[unitId]?.reserved, undefined);
      assert.ok(
        Object.keys(after.ledger).every((key) => !key.includes("#held"))
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a held metered lookup run again after review keeps every attempt's reservation counted", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  const contextOnly = (maxCredits: number): ContactApproval => ({
    ...approval,
    providers: ["context"],
    metered: [{ providerId: "context", maxCredits, perCall: 10 }],
  });
  // Each attempt is cut off by a stop while the provider answers.
  const cutOff = () => {
    const controller = new AbortController();
    return deps({
      signal: controller.signal,
      contextMode: "fast",
      approval: contextOnly(10_000),
      lookup: async (spec, person, kind) => {
        calls.push(`${spec.id}|${kind}|${person.id}`);
        controller.abort();
        throw new Error("aborted mid-wait");
      },
    });
  };
  // Review: the checkpoint moves to held/, so the lookup runs again.
  const release = async (unitId: string, label: string) => {
    await store.keepCheckpoint(unitId, label);
    await rm(join(root, store.runFile(`checkpoints/${unitId}.json`)), {
      force: true,
    });
  };
  try {
    await store.withLock(async () => {
      assert.equal((await runLiveStage(cutOff())).held, 1);
      const [unitId] = Object.keys(
        (await readStageLedger(store, "smoke")).ledger
      );
      await release(unitId!, "review1");
      assert.equal((await runLiveStage(cutOff())).held, 1);
      assert.equal(calls.length, 2);
      const { ledger, used } = await readStageLedger(store, "smoke");
      // Both attempts may have been billed: both stay counted.
      assert.equal(used("context"), 20);
      assert.equal(Object.keys(ledger).length, 2);
      // Room for a third attempt must fit on top of both.
      await release(unitId!, "review2");
      const third = await runLiveStage(
        deps({ contextMode: "fast", approval: contextOnly(25) })
      );
      assert.match(third.stopped ?? "", /reached its approved credits/);
      assert.equal(calls.length, 2);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an approval whose perCall is below a lookup's price is refused before anything runs", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      // Ultra mode uses 100 a call: a perCall of 10 could admit a call past the limit.
      const lowContext: ContactApproval = {
        ...approval,
        providers: ["context"],
        metered: [{ providerId: "context", maxCredits: 10_000, perCall: 10 }],
      };
      await assert.rejects(
        runLiveStage(deps({ approval: lowContext })),
        /lets context use 10 credits a call, less than the 100/
      );
      // Clay's perCall must cover its phone routine when phones run.
      await assert.rejects(
        runLiveStage(
          deps({
            approval: {
              ...approval,
              providers: ["clay"],
              metered: [
                { providerId: "clay", maxCredits: 1_000, perCall: 1.1 },
              ],
            },
          })
        ),
        /lets clay use 1.1 credits a call, less than the 10.3 a phone lookup/
      );
      // Email only, the email price is enough.
      const emailOnly = await runLiveStage(
        deps({
          approval: {
            ...approval,
            providers: ["clay"],
            kinds: { clay: ["email"] },
            metered: [{ providerId: "clay", maxCredits: 1_000, perCall: 1.1 }],
          },
        })
      );
      assert.equal(emailOnly.stopped, null);
      assert.ok(calls.length > 0);
      assert.ok(calls.every((call) => call.startsWith("clay|email|")));
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a Treg kind missing either cash price is refused before anything runs", async () => {
  const { root, store, frozen, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      for (const missing of ["foundUsd", "missUsd"] as const) {
        const prices = frozen.prices.map((item) =>
          item.providerId === "apollo"
            ? {
                ...item,
                pricing: {
                  ...frozenPricing(frozen, "apollo"),
                  email: {
                    ...frozenPricing(frozen, "apollo").email,
                    [missing]: null,
                  },
                },
              }
            : item
        );
        await assert.rejects(
          runLiveStage(
            deps({
              frozen: { ...frozen, prices },
              approval: { ...approval, providers: ["apollo"] },
            })
          ),
          /no full cash price for apollo email/,
          missing
        );
      }
      assert.equal(calls.length, 0);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a call that uses more credits than its room stops the stage after recording them", async () => {
  const { root, store, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      // Fast mode's room is 10; a call billed at the ultra price overruns it.
      const result = await runLiveStage(
        deps({
          contextMode: "fast",
          approval: {
            ...approval,
            providers: ["context"],
            metered: [
              { providerId: "context", maxCredits: 10_000, perCall: 10 },
            ],
          },
          lookup: async (spec, person, kind) => {
            calls.push(`${spec.id}|${kind}|${person.id}`);
            return {
              ...(await syntheticLookup(spec, person, kind)),
              credits: 100,
            };
          },
        })
      );
      assert.equal(calls.length, 1);
      assert.match(
        result.stopped ?? "",
        /context used 100 credits on one call, more than the 10 reserved/
      );
      assert.equal(
        (await readStageLedger(store, "smoke")).used("context"),
        100
      );
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a check whose every attempt failed unbilled stops the stage without holding it, and runs again next time", async () => {
  const { root, store, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      let refusals = 0;
      const stopped = await runLiveStage(
        deps({
          verifiers: {
            ...syntheticVerifiers,
            verifyEmail: async () => {
              refusals += 1;
              throw new VerifierUnsent(
                "MillionVerifier failed (HTTP 503).",
                503
              );
            },
          },
        })
      );
      assert.equal(refusals, 1);
      assert.equal(stopped.held, 0);
      assert.match(stopped.stopped ?? "", /Nothing was billed/);
      let checks = 0;
      const resumed = await runLiveStage(
        deps({
          verifiers: {
            ...syntheticVerifiers,
            verifyEmail: async (email) => {
              checks += 1;
              return syntheticVerifiers.verifyEmail(email);
            },
          },
        })
      );
      assert.equal(resumed.stopped, null);
      assert.ok(resumed.report);
      assert.ok(checks > 0);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a metered stage approved at exactly its plan's total runs every lookup, keeping room per kind", async () => {
  const { root, store, frozen, calls, approval, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      const plan = await planStage({
        store,
        frozen,
        stage: "pilot",
        providers: ["clay"],
        contextMode: "ultra",
        variantOf: () => "",
      });
      const planned = JSON.parse(
        (() => {
          const text = renderPlan(
            plan,
            { treg: "treg:synthetic" },
            {
              renidly: 5,
              context: 100,
              clay: frozenCreditsPerLookup(frozen, "clay"),
            }
          );
          return text.slice(text.indexOf("{"));
        })()
      ) as ContactApproval;
      const kinds: string[] = [];
      const result = await runLiveStage(
        deps({
          stage: "pilot",
          approval: {
            ...approval,
            providers: ["clay"],
            metered: planned.metered,
          },
          // Each lookup uses exactly Clay's frozen estimate for its kind.
          lookup: async (spec, person, kind) => {
            calls.push(`${spec.id}|${kind}|${person.id}`);
            kinds.push(kind);
            return {
              ...(await syntheticLookup(spec, person, kind)),
              credits: kind === "email" ? 1.1 : 10.3,
            };
          },
        })
      );
      // The last Clay lookup is a 1.1-credit email, after which the ledger
      // holds the plan's total less 1.1 (with float noise).
      assert.equal(kinds.at(-1), "email");
      assert.equal(result.stopped, null);
      assert.equal(kinds.length, plan.rows[0]!.pendingLookups);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stage plan counts only lookups still to run, prices them at the frozen worst case and never rounds the approval below it", async () => {
  const { root, store, frozen, deps } = await liveFixture();
  try {
    await store.withLock(async () => {
      const plan = (stage: "smoke" | "pilot") =>
        planStage({
          store,
          frozen,
          stage,
          providers: ["apollo", "context"],
          contextMode: "ultra",
          variantOf: () => "",
        });
      const before = await plan("smoke");
      const apollo = before.rows.find((row) => row.providerId === "apollo")!;
      assert.ok(apollo.pendingLookups > 0);
      // Phone $0.234 and email $0.026 per lookup, at most.
      assert.ok(apollo.worstUsd <= apollo.pendingLookups * 0.234 + 1e-9);
      const context = before.rows.find((row) => row.providerId === "context")!;
      assert.equal(context.worstCredits, context.pendingLookups * 100);
      await runLiveStage(deps());
      const after = await plan("smoke");
      assert.ok(after.rows.every((row) => row.pendingLookups === 0));
      const pilot = await plan("pilot");
      const text = renderPlan(
        pilot,
        { treg: "treg:synthetic" },
        { renidly: 5, context: 100, clay: 1 }
      );
      assert.match(text, /Stage pilot: 100 people/);
      assert.match(text, /\| Apollo \|[^\n]*\| 0 \|\n/);
      // The approval is never rounded below the estimate.
      const approvalJson = JSON.parse(text.slice(text.indexOf("{")));
      const tregLimit = approvalJson.spend.accountLimits[0].maxAdditionalUsd;
      const tregEstimate = Number(
        /Treg worst case: \$(\d+\.\d{2})/.exec(text)![1]
      );
      assert.ok(tregEstimate > 0);
      assert.ok(tregLimit >= tregEstimate - 0.005);
      assert.match(text, /approvals\/pilot\.json/);
      assert.doesNotMatch(text, /@|linkedin\.com|Synthetic Person/);

      // Clay's room per call is its dearer routine at the frozen prices, and
      // fractional credits are rounded up to two decimals, never below.
      assert.equal(frozenCreditsPerLookup(frozen, "clay"), 10.3);
      const clayText = renderPlan(
        {
          stage: "smoke",
          people: 10,
          rows: [
            {
              providerId: "clay",
              pendingLookups: 8,
              heldLookups: 0,
              worstUsd: 0,
              worstCredits: 3 * 1.1 + 5 * 10.3,
              usedCredits: 0,
            },
          ],
          verifierWorstUsd: 0,
        },
        { treg: "treg:synthetic" },
        {
          renidly: 5,
          context: 100,
          clay: frozenCreditsPerLookup(frozen, "clay"),
        }
      );
      const clayMeter = JSON.parse(clayText.slice(clayText.indexOf("{")))
        .metered[0];
      assert.deepEqual(clayMeter, {
        providerId: "clay",
        maxCredits: 54.8,
        perCall: 10.3,
      });
      assert.match(clayText, /\| Clay \| 8 \| 0 \| \$0\.00 \| 54\.8 \|/);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dev prospects map to input records with opaque IDs, buckets by headline or domain, and no link-hub domains", async () => {
  assert.equal(companyDomainOf("https://www.Example.com/about"), "example.com");
  assert.equal(companyDomainOf("https://linktr.ee/synthetic"), null);
  assert.equal(companyDomainOf("https://synthetic.substack.com"), null);
  assert.equal(companyDomainOf(null), null);
  assert.deepEqual(linkedInBucket("Co-founder at Example"), {
    bucket: "founder_creator_candidate",
    subType: "founder",
  });
  assert.equal(linkedInBucket("Content creator").subType, "creator");
  assert.equal(linkedInBucket("Open to work: data roles").subType, "candidate");
  assert.equal(linkedInBucket("Engineer at Example").bucket, "linkedin_b2b");
  assert.equal(linkedInBucket("Seeking investors").bucket, "linkedin_b2b");
  assert.equal(linkedInBucket("Seeking a new role").subType, "candidate");
  // Employees with owner or director titles are not founders.
  assert.equal(
    linkedInBucket("Product Owner at Example").bucket,
    "linkedin_b2b"
  );
  assert.equal(
    linkedInBucket("Managing Director, Example Bank").bucket,
    "linkedin_b2b"
  );

  const resolved: string[] = [];
  const resolve = async (url: string) => {
    resolved.push(url);
    return "https://www.example.org/";
  };
  const linkedIn = await prospectRecord(
    {
      _id: "doc1",
      platform: "linkedin",
      qualificationStatus: "qualified",
      data: {
        firstName: "Synthetic",
        lastName: "Person",
        headline: "Engineer at Example",
        url: "https://www.linkedin.com/in/synthetic-person",
      },
      qualificationProfileData: { position: [{ companyName: "Example" }] },
    },
    resolve
  );
  const parsedLinkedIn = personSchema.parse(linkedIn);
  assert.equal(parsedLinkedIn.personaBucket, "linkedin_b2b");
  assert.equal(parsedLinkedIn.company, "Example");
  assert.match(parsedLinkedIn.id, /^ce-dev-[0-9a-f]{12}$/);
  assert.doesNotMatch(parsedLinkedIn.id, /synthetic/i);

  const x = (user: Record<string, unknown>) =>
    prospectRecord(
      { _id: "doc2", platform: "twitter", data: { user } },
      resolve
    );
  const withDomain = personSchema.parse(
    await x({
      screen_name: "synthetic_x",
      name: "Synthetic Person",
      url: "https://t.co/abc123",
    })
  );
  assert.equal(withDomain.personaBucket, "x_with_domain");
  assert.equal(withDomain.companyDomain, "example.org");
  assert.deepEqual(resolved, ["https://t.co/abc123"]);
  // No real two-word name, or no link: handle-only, with no domain kept.
  const handleOnly = personSchema.parse(
    await x({
      screen_name: "synthetic_y",
      name: "synthetic 🚀 builds",
      url: "https://t.co/abc124",
    })
  );
  assert.equal(handleOnly.personaBucket, "x_handle_only");
  assert.equal(handleOnly.companyDomain, null);
  assert.equal(await x({ screen_name: "synthetic_z" }), null);
  // A link hub falls through to the next site the prospect has.
  const fallback = personSchema.parse(
    await prospectRecord(
      {
        _id: "doc3",
        platform: "twitter",
        websiteUrl: "https://linktr.ee/synthetic",
        websiteHref: "https://www.example.net/",
        data: {
          user: { screen_name: "synthetic_w", name: "Synthetic Person" },
        },
      },
      resolve
    )
  );
  assert.equal(fallback.companyDomain, "example.net");

  // A t.co link is read from its redirect, never followed.
  const seen: RequestInit[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    seen.push(init);
    return new Response(null, {
      status: 301,
      headers: { location: "https://www.example.org/" },
    });
  }) as unknown as typeof fetch;
  assert.equal(
    await resolveShortLink("https://t.co/abc123", fetcher),
    "https://www.example.org/"
  );
  assert.equal(seen[0]?.redirect, "manual");
  // Only a redirect says where a link points.
  const notRedirect = (async () =>
    new Response(null, {
      status: 200,
      headers: { location: "https://www.example.org/" },
    })) as unknown as typeof fetch;
  assert.equal(
    await resolveShortLink("https://t.co/abc123", notRedirect),
    null
  );
  assert.equal(
    await resolveShortLink("https://example.org/x", fetcher),
    "https://example.org/x"
  );
});

test("resolveBenchmarkRoot lifts monorepo benchmarks/ cwd to the repo root", async () => {
  const base = await mkdtemp(join(tmpdir(), "bench-root-"));
  try {
    const repo = join(base, "reacher-x");
    const repoBench = join(repo, "benchmarks");
    await mkdir(join(repoBench, "contact-enrichment"), { recursive: true });
    await mkdir(join(repo, "convex"), { recursive: true });
    await writeFile(join(repo, "package.json"), "{}");
    await writeFile(join(repo, "convex/schema.ts"), "");
    await writeFile(join(repoBench, "contact-enrichment/cli.ts"), "");

    assert.equal(resolveBenchmarkRoot(repoBench), repo);
    assert.equal(resolveBenchmarkRoot(repo), repo);

    // A standalone clone nested inside another project (or inside the monorepo) stays at its own root.
    const nestedStandalone = join(base, "outer/benchmarks");
    await mkdir(join(nestedStandalone, "contact-enrichment"), {
      recursive: true,
    });
    await mkdir(join(base, "outer/.git"), { recursive: true });
    await writeFile(join(base, "outer/package.json"), "{}");
    await writeFile(join(nestedStandalone, "contact-enrichment/cli.ts"), "");
    assert.equal(resolveBenchmarkRoot(nestedStandalone), nestedStandalone);

    await mkdir(join(repoBench, ".git"), { recursive: true });
    assert.equal(resolveBenchmarkRoot(repoBench), repoBench);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
