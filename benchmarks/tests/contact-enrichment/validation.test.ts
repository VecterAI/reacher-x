import assert from "node:assert/strict";
import test from "node:test";
import { syntheticPeople } from "../../contact-enrichment/dryRun/synthetic";
import type { LookupOutcome } from "../../contact-enrichment/setup/schema";
import {
  classifyEmail,
  localEmailCheck,
  millionVerifierVerdict,
} from "../../contact-enrichment/validation/email";
import {
  gradeOutcomes,
  isVerified,
} from "../../contact-enrichment/validation/grade";
import {
  internationalOnly,
  libPhoneNumberParser,
  lineVerdict,
  localPhoneCheck,
} from "../../contact-enrichment/validation/phone";

// Synthetic people and contacts only (.test domains, drama-range numbers).
const [b2b] = syntheticPeople();
const mx = async (domain: string) => domain !== "no-mail.test";

test("free email checks stop malformed, disposable, role and no-MX addresses before the verifier", async () => {
  assert.equal(await localEmailCheck("not-an-email", mx), "invalid_syntax");
  assert.equal(await localEmailCheck("a@mailinator.com", mx), "disposable");
  assert.equal(await localEmailCheck("Info@company-1.test", mx), "role_email");
  assert.equal(
    await localEmailCheck("sales+eu@company-1.test", mx),
    "role_email"
  );
  assert.equal(await localEmailCheck("p001@no-mail.test", mx), "no_mx");
  // #171's order: MX before role, so a role address on a dead domain is no_mx.
  assert.equal(await localEmailCheck("info@no-mail.test", mx), "no_mx");
  assert.equal(await localEmailCheck("p001@company-1.xn--p1ai", mx), null);
  // DNS labels never end with a hyphen and stop at 63 characters.
  assert.equal(
    await localEmailCheck("p001@company-1.xn--p1ai-", mx),
    "invalid_syntax"
  );
  assert.equal(
    await localEmailCheck("p001@company-1-.test", mx),
    "invalid_syntax"
  );
  const label = (length: number) => "a".repeat(length);
  assert.equal(await localEmailCheck(`p001@${label(63)}.test`, mx), null);
  assert.equal(
    await localEmailCheck(`p001@${label(64)}.test`, mx),
    "invalid_syntax"
  );
  assert.equal(
    await localEmailCheck(`p001@company-1.xn--${label(59)}`, mx),
    null
  );
  assert.equal(
    await localEmailCheck(`p001@company-1.xn--${label(60)}`, mx),
    "invalid_syntax"
  );
  assert.equal(await localEmailCheck(" P001@Company-1.test ", mx), null);
  assert.equal(await localEmailCheck("sean.o'connor@company-1.test", mx), null);
  assert.equal(
    await localEmailCheck("a..b@company-1.test", mx),
    "invalid_syntax"
  );
  assert.equal(
    await localEmailCheck(".a@company-1.test", mx),
    "invalid_syntax"
  );
});

test("verifier answers map to verdicts, and nothing unexpected counts as deliverable", () => {
  assert.equal(millionVerifierVerdict("ok"), "verified_deliverable");
  assert.equal(millionVerifierVerdict("catch_all"), "catch_all");
  assert.equal(millionVerifierVerdict("invalid"), "invalid_bounce");
  assert.equal(millionVerifierVerdict("something_new"), "risky_unknown");
  // A failed check is never a verdict; the live verifier retries it.
  assert.throws(() => millionVerifierVerdict("error"), /failed check/);
  for (const service of ["TollFree", "toll-free", "Premium", "Voicemail"])
    assert.equal(
      lineVerdict({ live: true, lineType: service }),
      "toll_free_or_service",
      service
    );
  assert.equal(
    lineVerdict({ live: null, lineType: "TollFree" }),
    "toll_free_or_service"
  );
  assert.equal(
    lineVerdict({ live: true, lineType: "NonFixedVOIP" }),
    "verified_other"
  );
  assert.equal(
    lineVerdict({ live: true, lineType: "mobile" }),
    "verified_mobile"
  );
  assert.equal(lineVerdict({ live: true, lineType: "VoIP" }), "verified_other");
  assert.equal(
    lineVerdict({ live: false, lineType: "mobile" }),
    "invalid_unassigned"
  );
  assert.equal(lineVerdict({ live: true, lineType: "pager" }), "unverified");
  assert.equal(lineVerdict({ live: null, lineType: null }), "unverified");
});

test("emails are classed work or personal by the benchmark, not the provider", () => {
  assert.equal(classifyEmail(`x@${b2b!.companyDomain}`, b2b!), "work");
  assert.equal(classifyEmail("x@gmail.com", b2b!), "personal");
  assert.equal(classifyEmail("x@former-employer.test", b2b!), "unknown");
});

test("phones are normalized to E.164; national formats, toll-free and service numbers stop locally", () => {
  const parse = internationalOnly;
  assert.equal(parse("+44 7700 900123")?.e164, "+447700900123");
  assert.equal(parse("0044 (7700) 900-123")?.e164, "+447700900123");
  // A trunk prefix written after the country code is dropped.
  assert.equal(parse("+44 (0)20 7946 0000")?.e164, "+442079460000");
  // In Italy the 0 belongs to the number.
  assert.equal(parse("+39 (0)6 1234 5678")?.e164, "+390612345678");
  assert.equal(parse("07700 900123"), null);
  assert.deepEqual(localPhoneCheck("+1 800 555 0100", parse), {
    e164: "+18005550100",
    verdict: "toll_free_or_service",
  });
  for (const service of [
    "+44 800 123 4567",
    "+44 845 123 4567",
    "+44 871 123 4567",
    "+800 1234 5678",
    "+1 900 555 0100",
    "+61 1800 123 456",
    "+49 800 1234567",
    "+33 8 00 12 34 56",
  ])
    assert.equal(
      localPhoneCheck(service, parse).verdict,
      "toll_free_or_service",
      service
    );
  assert.deepEqual(localPhoneCheck("12", parse), {
    e164: null,
    verdict: "malformed",
  });
  assert.deepEqual(localPhoneCheck("+447700900123", parse), {
    e164: "+447700900123",
    verdict: null,
  });
  // A live parser's own service flag is honoured.
  assert.equal(
    localPhoneCheck("+15551234567", () => ({
      e164: "+15551234567",
      service: true,
    })).verdict,
    "toll_free_or_service"
  );
});

test("the live parser checks each number against its country's plan and flags service types", () => {
  const parse = libPhoneNumberParser;
  assert.deepEqual(parse("+44 (0)20 7946 0018"), {
    e164: "+442079460018",
    service: false,
  });
  assert.equal(parse("+39 06 6982 1234")?.e164, "+390669821234");
  assert.equal(parse("0044 20 7946 0018")?.e164, "+442079460018");
  assert.equal(parse("+91 98765 43210")?.service, false);
  for (const service of [
    "+1 800 555 0100",
    "+1 900 555 0199",
    "+44 800 111 1111",
    "+800 1234 5678",
    "+33 8 99 12 34 56",
    "+49 180 1234567",
    "+61 1300 123 456",
  ])
    assert.equal(parse(service)?.service, true, service);
  // Not valid for its country (a reserved UK drama range), national without
  // a country code, or not a number at all: unreadable, so malformed.
  assert.equal(parse("+44 7700 900123"), null);
  assert.equal(parse("020 7946 0018"), null);
  assert.equal(localPhoneCheck("not a phone", parse).verdict, "malformed");
});

test("each unique contact is verified once; another domain is flagged, and only anchors show a wrong person", async () => {
  const person = b2b!;
  const work = `p001@${person.companyDomain}`;
  const outcome = (
    providerId: string,
    values: string[],
    kind: "email" | "phone" = "email"
  ): LookupOutcome => ({
    providerId,
    personId: person.id,
    kind,
    status: "found",
    contacts: values.map((value) => ({ value, providerType: null })),
    latencyMs: 1,
    costUsd: 0,
    credits: 0,
  });
  let emailCalls = 0;
  let phoneCalls = 0;
  const verifiers = {
    hasMx: mx,
    parsePhone: internationalOnly,
    verifyEmail: async () => {
      emailCalls += 1;
      return "verified_deliverable" as const;
    },
    lookupPhone: async () => {
      phoneCalls += 1;
      return "verified_mobile" as const;
    },
  };
  const outcomes = [
    outcome("apollo", [work.toUpperCase(), work]),
    outcome("clay", [work, "p001@former-employer.test"]),
    outcome("sixtyfour", ["+44 7700 900001"], "phone"),
    outcome("clay", ["0044 7700 900001"], "phone"),
    // One toll-free number written two ways: graded once, never looked up.
    outcome("renidly", ["+1 800 555 0100", "+18005550100"], "phone"),
  ];
  const people = new Map([[person.id, person]]);
  const plain = await gradeOutcomes(outcomes, people, new Map(), verifiers);
  // The repeated work address is checked once; so is the repeated number.
  assert.equal(emailCalls, 2);
  assert.equal(phoneCalls, 1);
  assert.equal(plain.emailChecks, 2);
  // A provider repeating one address counts it once.
  assert.equal(
    plain.graded.filter((item) => item.providerId === "apollo").length,
    1
  );
  // A former employer's (or a family) domain is no proof of another person:
  // still a hit, flagged as another domain.
  const former = plain.graded.find((item) =>
    item.value.endsWith("former-employer.test")
  )!;
  assert.equal(former.identity, "unknown");
  assert.equal(former.otherDomain, true);
  assert.equal(isVerified(former, "strict"), true);
  assert.equal(
    plain.graded.find((item) => item.value === work)!.otherDomain,
    false
  );

  // For an anchor, only its known contacts of a kind it listed are its own;
  // it listed no phone, so its phones stay unknown, never wrong-person.
  const anchored = await gradeOutcomes(
    outcomes,
    people,
    new Map([[person.id, { personId: person.id, emails: [work], phones: [] }]]),
    verifiers
  );
  const identities = anchored.graded.map((item) => [
    item.providerId,
    item.kind,
    item.identity,
  ]);
  assert.deepEqual(identities, [
    ["apollo", "email", "confirmed"],
    ["clay", "email", "confirmed"],
    ["clay", "email", "contradicted"],
    ["sixtyfour", "phone", "unknown"],
    ["clay", "phone", "unknown"],
    ["renidly", "phone", "unknown"],
  ]);
  // With a listed phone, another number is the wrong person's.
  const withPhone = await gradeOutcomes(
    outcomes,
    people,
    new Map([
      [
        person.id,
        { personId: person.id, emails: [work], phones: ["+447700900001"] },
      ],
    ]),
    verifiers
  );
  assert.deepEqual(
    withPhone.graded
      .filter((item) => item.kind === "phone")
      .map((item) => item.identity),
    ["confirmed", "confirmed", "contradicted"]
  );

  // Only a lookup's first two distinct contacts are graded and paid for, so
  // its checks stay within what the plan reserves; a repeat does not use a place.
  emailCalls = 0;
  phoneCalls = 0;
  const capped = await gradeOutcomes(
    [
      outcome("crustdata", [
        work,
        work.toUpperCase(),
        `p001.b@${person.companyDomain}`,
        `p001.c@${person.companyDomain}`,
        `p001.d@${person.companyDomain}`,
      ]),
      outcome(
        "sixtyfour",
        ["+44 7700 900002", "+44 7700 900003", "+44 7700 900004"],
        "phone"
      ),
    ],
    people,
    new Map(),
    verifiers
  );
  assert.deepEqual(
    capped.graded.map((item) => [item.kind, item.rank]),
    [
      ["email", 0],
      ["email", 2],
      ["phone", 0],
      ["phone", 1],
    ]
  );
  assert.equal(emailCalls, 2);
  assert.equal(phoneCalls, 2);
});
