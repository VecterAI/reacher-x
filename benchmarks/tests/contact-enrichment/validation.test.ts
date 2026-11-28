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
  assert.equal(internationalOnly("+44 7700 900123"), "+447700900123");
  assert.equal(internationalOnly("0044 (7700) 900-123"), "+447700900123");
  assert.equal(internationalOnly("07700 900123"), null);
  assert.deepEqual(localPhoneCheck("+1 800 555 0100"), {
    e164: "+18005550100",
    verdict: "toll_free_or_service",
  });
  for (const service of [
    "+44 800 123 4567",
    "+44 845 123 4567",
    "+44 871 123 4567",
    "+800 1234 5678",
  ])
    assert.equal(localPhoneCheck(service).verdict, "toll_free_or_service");
  assert.deepEqual(localPhoneCheck("12"), { e164: null, verdict: "malformed" });
  assert.deepEqual(localPhoneCheck("+447700900123"), {
    e164: "+447700900123",
    verdict: null,
  });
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

  // For an anchor, only its known contacts are its own.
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
    ["sixtyfour", "phone", "contradicted"],
    ["clay", "phone", "contradicted"],
    ["renidly", "phone", "contradicted"],
  ]);
});
