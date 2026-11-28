import assert from "node:assert/strict";
import test from "node:test";
import { PersonalDataError } from "../../core/analysis/publish";
import {
  assertContactAggregateOnly,
  renderContactReport,
} from "../../contact-enrichment/analysis/report";
import { dryRun } from "../../contact-enrichment/dryRun/dryRun";
import {
  dedupePeople,
  datasetDigest,
  stratifiedDataset,
} from "../../contact-enrichment/setup/dataset";
import {
  syntheticAnchors,
  syntheticPeople,
} from "../../contact-enrichment/dryRun/synthetic";

// Synthetic data only; nothing leaves the process.
test("the dry run covers every provider and both kinds, and its report holds totals only", async () => {
  const { report, markdown, outcomes } = await dryRun();
  assert.equal(report.people.total, 120);
  assert.equal(report.people.anchors, 12);
  assert.equal(outcomes.length, 120 * 6 * 2);
  // X handle-only people are not applicable to LinkedIn-only lookups, never a miss.
  const crustdata = report.metrics.find(
    (row) =>
      row.providerId === "crustdata" &&
      row.kind === "phone" &&
      row.slice === "x_handle_only" &&
      row.level === "strict"
  )!;
  assert.equal(crustdata.eligible, 0);
  assert.equal(crustdata.notApplicable, 30);
  assert.equal(crustdata.hitRate.trials, 0);
  // One best chain per length for each kind.
  assert.deepEqual(
    report.waterfall.map((row) => [row.kind, row.chain.length]),
    [
      ["email", 1],
      ["email", 2],
      ["email", 3],
      ["phone", 1],
      ["phone", 2],
      ["phone", 3],
    ]
  );
  assert.match(markdown, /## Waterfall/);
  assert.doesNotMatch(markdown, /@|linkedin\.com|\+44|Synthetic Person/);
  // Repeatable: the same seed gives the same report.
  assert.deepEqual((await dryRun()).report, report);
});

test("the report refuses emails, phone numbers, links, personal fields and unapproved values", async () => {
  const { report } = await dryRun();
  const refused = (patch: (copy: Record<string, unknown>) => void) => {
    const copy = structuredClone(report) as unknown as Record<string, unknown>;
    patch(copy);
    assert.throws(() => assertContactAggregateOnly(copy), PersonalDataError);
  };
  refused((copy) => {
    copy.runId = "ce-p001@company-1.test";
  });
  refused((copy) => {
    (copy.metrics as Record<string, unknown>[])[0]!.providerId =
      "+44 7700 900123";
  });
  refused((copy) => {
    (copy.metrics as Record<string, unknown>[])[0]!.providerId =
      "https://www.linkedin.com/in/synthetic-001";
  });
  refused((copy) => {
    // A name in a free-text field: the schema has none, so it is refused.
    copy.note = "Synthetic Person 001";
  });
  refused((copy) => {
    (copy.people as Record<string, unknown>).email = 1;
  });
  assert.throws(
    () =>
      renderContactReport({
        ...report,
        runId: "ce-call-447700900123",
      }),
    PersonalDataError
  );
});

test("the frozen draw takes 30 per bucket, spreads sub-types in proportion, and refuses a short bucket", () => {
  const pool = syntheticPeople();
  // Repeats of the same profile count once.
  assert.equal(
    dedupePeople([...pool, { ...pool[0]!, id: "ce-dup" }]).length,
    120
  );
  // So does a record matched by only one of its identifiers.
  const both = {
    ...pool[0]!,
    id: "ce-both",
    linkedinUrl: "https://www.linkedin.com/in/synthetic-both",
    xHandle: "synthetic_both",
  };
  assert.deepEqual(
    dedupePeople([
      both,
      { ...both, id: "ce-x-only", linkedinUrl: null },
      { ...both, id: "ce-li-only", xHandle: null },
    ]).map((person) => person.id),
    ["ce-both"]
  );
  // A dropped record's other identifier still matches later records.
  assert.deepEqual(
    dedupePeople([
      { ...both, id: "ce-a", xHandle: null },
      { ...both, id: "ce-b" },
      { ...both, id: "ce-c", linkedinUrl: null },
    ]).map((person) => person.id),
    ["ce-a"]
  );
  // Linked through a later record: A and C share a URL, C and B a handle.
  assert.deepEqual(
    dedupePeople([
      { ...both, id: "ce-a", xHandle: null },
      { ...both, id: "ce-b", linkedinUrl: null },
      { ...both, id: "ce-c" },
      { ...pool[1]! },
    ]).map((person) => person.id),
    ["ce-a", pool[1]!.id]
  );
  const drawn = stratifiedDataset(pool, 7);
  assert.equal(drawn.length, 120);
  const founders = drawn.filter(
    (person) => person.personaSubType === "founder"
  ).length;
  const creators = drawn.filter(
    (person) => person.personaSubType === "creator"
  ).length;
  assert.deepEqual([founders, creators], [20, 10]);
  assert.deepEqual(stratifiedDataset(pool, 7), drawn);
  assert.throws(
    () => stratifiedDataset(pool.slice(1), 7),
    /linkedin_b2b has 29 people; it needs 30/
  );
  const anchors = syntheticAnchors(drawn);
  assert.equal(datasetDigest(drawn, anchors), datasetDigest(drawn, anchors));
  assert.notEqual(
    datasetDigest(drawn, anchors),
    datasetDigest(drawn, anchors.slice(1))
  );
});
