import assert from "node:assert/strict";
import test from "node:test";
import { PersonalDataError } from "../../core/analysis/publish";
import {
  assertContactAggregateOnly,
  contactPersonalDataFindings,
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
import { personSchema } from "../../contact-enrichment/setup/schema";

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
  // Each seed's strict hit rate, with its counts.
  assert.match(markdown, /## By seed/);
  assert.match(
    markdown,
    /\| LinkedIn B2B \| LinkedIn founder \/ creator \/ candidate \| X with domain \| X handle only \|/
  );
  assert.match(markdown, /\| \w[^|\n]* \| email \|[^\n]*\d+% \(\d+\/\d+\)/);
  assert.doesNotMatch(markdown, /@|linkedin\.com|\+44|Synthetic Person/);
  // Repeatable: the same seed gives the same report.
  assert.deepEqual((await dryRun()).report, report);
});

test("the report keeps a fractional credits-per-hit rate", async () => {
  const { report } = await dryRun();
  // Three credits for two verified hits is 1.5, not 2.
  const copy = structuredClone(report);
  for (const row of copy.metrics)
    if (row.providerId === "clay") row.creditsPerHit = 1.5;
  assert.match(renderContactReport(copy), /\b1\.50 credits\b/);
});

test("the report names providers run for emails only, with the reason", async () => {
  const { report, markdown } = await dryRun();
  // The dry run covers every kind, so nothing is left out.
  assert.doesNotMatch(markdown, /Not tested on/);
  const emailsOnly = structuredClone(report);
  emailsOnly.metrics = emailsOnly.metrics.filter(
    (row) =>
      !(["clay", "crustdata"].includes(row.providerId) && row.kind === "phone")
  );
  const rendered = renderContactReport(emailsOnly);
  assert.match(
    rendered,
    /Not tested on phones: Crustdata \(Crustdata opens phone fields only after a sales call\); Clay \(Clay runs phone lookups only on a paid plan; the workspace is on a trial\)\./
  );
  assert.doesNotMatch(rendered, /Not tested on emails/);
});

test("the report refuses emails, phone numbers, links, personal fields, free-text run IDs and unapproved values", async () => {
  const { report, markdown } = await dryRun();
  const refused = (patch: (copy: Record<string, unknown>) => void) => {
    const copy = structuredClone(report) as unknown as Record<string, unknown>;
    patch(copy);
    assert.throws(() => assertContactAggregateOnly(copy), PersonalDataError);
  };
  // The run ID has one fixed shape, so no name, email or date fits in it.
  for (const runId of [
    "ce-p001@company-1.test",
    "ce-synthetic-person",
    "ce-2026-11-29-1200",
  ])
    refused((copy) => {
      copy.runId = runId;
    });
  assert.equal(
    assertContactAggregateOnly({ ...report, runId: "ce-0123456789ab-pilot" })
      .runId,
    "ce-0123456789ab-pilot"
  );
  refused((copy) => {
    // No free-text field exists, so a name cannot be added.
    copy.note = "Synthetic Person 001";
  });
  refused((copy) => {
    (copy.people as Record<string, unknown>).email = 1;
  });
  // The scan itself, on any string: emails, phone numbers and links.
  for (const leak of [
    "write to p001@company-1.test",
    "call +44 7700 900123",
    "call 07700 900123",
    "see https://www.linkedin.com/in/synthetic-001",
    "linkedin.com/in/synthetic-001",
  ])
    assert.ok(
      contactPersonalDataFindings({ text: "", cell: leak }).length > 0,
      leak
    );
  // The rendered report is clean, and large figures do not read as phones.
  assert.deepEqual(contactPersonalDataFindings(markdown, "markdown"), []);
  assert.deepEqual(
    contactPersonalDataFindings(
      "| Context.dev 24,000 | $12,345.67 | 1,234.5s |"
    ),
    []
  );
});

test("the frozen draw takes 30 per bucket, spreads sub-types in proportion, and refuses a short bucket or a shared id", () => {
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
  // A larger founder bucket: 25 founders and 15 creators, 30 to draw.
  const founderBucket = Array.from({ length: 40 }, (_, i) => ({
    ...pool[30]!,
    // Numeric endings: the synthetic world derives contacts from them.
    id: `ce-syn-${200 + i}`,
    personaSubType: i < 25 ? "founder" : "creator",
    linkedinUrl: `https://www.linkedin.com/in/synthetic-fc-${i}`,
  }));
  const larger = [
    ...pool.filter(
      (person) => person.personaBucket !== "founder_creator_candidate"
    ),
    ...founderBucket,
  ];
  const drawn = stratifiedDataset(larger, 7);
  assert.equal(drawn.length, 120);
  const subTypes = (people: typeof drawn) => [
    people.filter((person) => person.personaSubType === "founder").length,
    people.filter((person) => person.personaSubType === "creator").length,
  ];
  // 18.75 and 11.25 by share: the larger remainder gets the extra place.
  assert.deepEqual(subTypes(drawn), [19, 11]);
  assert.deepEqual(stratifiedDataset(larger, 7), drawn);
  const other = stratifiedDataset(larger, 8);
  assert.deepEqual(subTypes(other), [19, 11]);
  assert.notDeepEqual(
    other.map((person) => person.id),
    drawn.map((person) => person.id)
  );
  // One person under different LinkedIn URL forms is one person.
  const forms = [
    "https://linkedin.com/in/Synthetic-Same",
    "http://uk.linkedin.com/in/synthetic-same/?trk=feed",
    "https://www.LinkedIn.com/in/synthetic-same/",
  ].map((url, i) =>
    personSchema.parse({ ...pool[0]!, id: `ce-form-${i}`, linkedinUrl: url })
  );
  assert.deepEqual(
    [...new Set(forms.map((person) => person.linkedinUrl))],
    ["https://www.linkedin.com/in/synthetic-same"]
  );
  assert.equal(dedupePeople(forms).length, 1);
  assert.equal(
    personSchema.parse({ ...pool[60]!, xHandle: "@Synthetic_060" }).xHandle,
    "Synthetic_060"
  );
  assert.equal(
    personSchema.parse({
      ...pool[0]!,
      companyDomain: "https://www.Company-1.test/about",
    }).companyDomain,
    "company-1.test"
  );
  // A bad record stops the draw, naming its position and field, never its value.
  assert.throws(
    () =>
      stratifiedDataset(
        [...larger, { ...pool[0]!, linkedinUrl: "not a url" }],
        7
      ),
    (error: Error) =>
      /record 130: linkedinUrl/.test(error.message) &&
      !error.message.includes("not a url")
  );
  assert.throws(
    () => stratifiedDataset(pool.slice(1), 7),
    /linkedin_b2b has 29 people; it needs 30/
  );
  // Two different people under one id stop the draw: results join on it.
  assert.throws(
    () =>
      stratifiedDataset(
        [
          ...larger,
          {
            ...pool[0]!,
            linkedinUrl: "https://www.linkedin.com/in/synthetic-other",
            xHandle: null,
          },
        ],
        7
      ),
    /1 pair\(s\) of different people share an id: records 0 and 130/
  );
  // The same person repeated under one id is still one person.
  assert.equal(stratifiedDataset([...larger, { ...pool[0]! }], 7).length, 120);
  // Anchor emails follow the benchmark's syntax rule, punycode TLDs included.
  const punycode = {
    personId: drawn[0]!.id,
    emails: ["p001@company-1.xn--p1ai"],
    phones: [],
  };
  assert.match(datasetDigest(drawn, [punycode]), /^[0-9a-f]{64}$/);
  assert.throws(() =>
    datasetDigest(drawn, [{ ...punycode, emails: ["not an email"] }])
  );
  const anchors = syntheticAnchors(drawn);
  assert.equal(datasetDigest(drawn, anchors), datasetDigest(drawn, anchors));
  assert.notEqual(
    datasetDigest(drawn, anchors),
    datasetDigest(drawn, anchors.slice(1))
  );
});
