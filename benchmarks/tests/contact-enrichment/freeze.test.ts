import assert from "node:assert/strict";
import test from "node:test";
import {
  syntheticAnchors,
  syntheticPeople,
} from "../../contact-enrichment/dryRun/synthetic";
import { datasetDigest } from "../../contact-enrichment/setup/dataset";
import {
  CONTACT_STAGES,
  freezeDataset,
  stagePeople,
} from "../../contact-enrichment/setup/freeze";
import { PERSONA_BUCKETS } from "../../contact-enrichment/setup/schema";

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
