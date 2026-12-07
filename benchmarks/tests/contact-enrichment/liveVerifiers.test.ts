import assert from "node:assert/strict";
import test from "node:test";
import {
  replayTransport,
  type Exchange,
  type Transport,
} from "../../core/calls/http";
import {
  liveVerifiers,
  VerifierFailure,
  VerifierUnsent,
  type LiveVerifierDeps,
} from "../../contact-enrichment/validation/live";
import { libPhoneNumberParser } from "../../contact-enrichment/validation/phone";

// Placeholder addresses and fictional numbers only (+1 202 555 01xx and
// +44 20 7946 0xxx), checked against the live parser below.
const EMAIL = "synthetic.person@example.com";
const US_MOBILE = "+12025550101";
const US_LANDLINE = "+12025550102";
const UK_MOBILE = "+442079460001";
const UK_LANDLINE = "+442079460002";
const TOLL_FREE = "+12025550103";
const INVALID = "+12025550104";
const VALUES = [
  EMAIL,
  US_MOBILE,
  US_LANDLINE,
  UK_MOBILE,
  UK_LANDLINE,
  TOLL_FREE,
  INVALID,
];

/** Replays the exchanges and checks every one was asked for. */
function verifiers(
  exchanges: readonly Exchange[],
  overrides: Partial<LiveVerifierDeps> = {}
) {
  const inner = replayTransport(exchanges);
  let calls = 0;
  const transport: Transport = async (request) => {
    calls += 1;
    return inner(request);
  };
  return {
    live: liveVerifiers({
      transport,
      secrets: { TREG_TOKEN: "test-treg" },
      resolveMx: async () => {
        throw new Error("DNS is not used here.");
      },
      ...overrides,
    }),
    done: () => assert.equal(calls, exchanges.length, "unused saved exchanges"),
  };
}

const treg = (
  step: string,
  endpoint: string,
  request: {
    method?: "GET" | "POST";
    query?: Record<string, string>;
    body?: unknown;
  },
  status: number,
  body: unknown
): Exchange => ({
  step,
  request: {
    method: request.method ?? "POST",
    url: `https://treg.to/call/${endpoint}`,
    ...(request.query ? { query: request.query } : {}),
    ...("body" in request ? { body: request.body } : {}),
    headers: { "X-Treg-Key-Protocol": "1" },
  },
  response: { status, body, headers: {} },
  latencyMs: 200,
});

const million = (attempt: number, status: number, body: unknown) =>
  treg(
    `millionverifier#${attempt}`,
    "millionverifier.people.email.verify",
    { method: "GET", query: { email: EMAIL, timeout: "20" } },
    status,
    body
  );
const mvAnswer = (result: string, error = "") => ({
  email: EMAIL,
  quality: "good",
  result,
  resultcode: 1,
  subresult: result,
  free: false,
  role: false,
  error,
  livemode: true,
});

const trestle = (
  attempt: number,
  phone: string,
  status: number,
  body: unknown
) =>
  treg(
    `trestleiq#${attempt}`,
    "trestleiq.people.phone.verify",
    { method: "GET", query: { phone } },
    status,
    body
  );
const line = (fields: Record<string, unknown>) => ({
  id: "Phone.synthetic",
  is_valid: true,
  activity_score: null,
  line_type: null,
  carrier: "Example Carrier",
  is_prepaid: false,
  error: null,
  warnings: [],
  ...fields,
});
const hlr = (attempt: number, phone: string, status: number, body: unknown) =>
  treg(
    `hlrlookup#${attempt}`,
    "hlrlookup.people.phone.verify",
    {
      body: {
        telephone_number: phone.slice(1),
        save_to_cache: "PRIVATE",
        cache_days_global: 0,
        cache_days_private: 0,
        ...(phone.startsWith("+1") ? { usa_status: "YES" } : {}),
      },
    },
    status,
    body
  );
const hlrAnswer = (liveStatus: string) => ({
  results: [
    {
      error: "NONE",
      credits_spent: 1,
      telephone_number_type: "MOBILE",
      live_status: liveStatus,
    },
  ],
});

test("fixture numbers are valid fictional numbers", () => {
  for (const phone of VALUES.slice(1))
    assert.equal(libPhoneNumberParser(phone)?.e164, phone, phone);
});

test("MX: records mean mail, ENOTFOUND or ENODATA mean none, a null MX refuses mail, other DNS errors fail", async () => {
  const withMx = (resolveMx: LiveVerifierDeps["resolveMx"]) =>
    verifiers([], { resolveMx }).live.hasMx("example.com");
  assert.equal(
    await withMx(async () => [{ exchange: "mx.example.com", priority: 10 }]),
    true
  );
  assert.equal(await withMx(async () => []), false);
  assert.equal(
    await withMx(async () => [{ exchange: ".", priority: 0 }]),
    false
  );
  for (const code of ["ENOTFOUND", "ENODATA"])
    assert.equal(
      await withMx(async () => {
        throw Object.assign(new Error("dns"), { code });
      }),
      false,
      code
    );
  await assert.rejects(
    withMx(async () => {
      throw Object.assign(new Error("dns"), { code: "ETIMEOUT" });
    }),
    (error) =>
      error instanceof VerifierFailure && /ETIMEOUT/.test(error.message)
  );
});

test("MillionVerifier results map to verdicts", async () => {
  for (const [result, verdict] of [
    ["ok", "verified_deliverable"],
    ["catch_all", "catch_all"],
    ["invalid", "invalid_bounce"],
    ["unknown", "risky_unknown"],
  ] as const) {
    const { live, done } = verifiers([million(1, 200, mvAnswer(result))]);
    assert.equal(await live.verifyEmail(EMAIL), verdict, result);
    done();
  }
});

test("a MillionVerifier check is retried only after an unbilled failure, and an error never becomes a verdict", async () => {
  // A non-2xx answer from Treg is not billed: tried once more.
  const recovered = verifiers([
    million(1, 503, { message: "busy" }),
    million(2, 200, mvAnswer("ok")),
  ]);
  assert.equal(await recovered.live.verifyEmail(EMAIL), "verified_deliverable");
  recovered.done();

  // An answer that came back may have been billed: it fails at once.
  const errorField = verifiers([
    million(1, 200, mvAnswer("unknown", "Insufficient credits")),
  ]);
  await assert.rejects(errorField.live.verifyEmail(EMAIL), VerifierFailure);
  errorField.done();

  const twice = verifiers([million(1, 200, mvAnswer("error"))]);
  await assert.rejects(twice.live.verifyEmail(EMAIL), (error) => {
    assert.ok(error instanceof VerifierFailure);
    assert.equal(error.message.includes(EMAIL), false);
    return true;
  });
  twice.done();
});

test("Trestle: an invalid number is unassigned and a toll-free line is a service number", async () => {
  const invalid = verifiers([
    trestle(
      1,
      INVALID,
      200,
      line({ is_valid: false, warnings: ["Invalid Input"] })
    ),
  ]);
  assert.equal(await invalid.live.lookupPhone(INVALID), "invalid_unassigned");
  invalid.done();
  for (const lineType of ["TollFree", "Premium", "Voicemail"]) {
    const service = verifiers([
      trestle(1, TOLL_FREE, 200, line({ line_type: lineType })),
    ]);
    assert.equal(
      await service.live.lookupPhone(TOLL_FREE),
      "toll_free_or_service",
      lineType
    );
    service.done();
  }
});

test("Trestle landlines are live by activity score: active, inactive or unknown", async () => {
  for (const [lineType, score, verdict] of [
    ["Landline", 80, "verified_other"],
    ["FixedVOIP", 51, "verified_other"],
    ["Landline", 10, "invalid_unassigned"],
    ["NonFixedVOIP", 35, "unverified"],
    ["Landline", null, "unverified"],
    ["Other", 90, "unverified"],
  ] as const) {
    const { live, done } = verifiers([
      trestle(
        1,
        UK_LANDLINE,
        200,
        line({ line_type: lineType, activity_score: score })
      ),
    ]);
    assert.equal(
      await live.lookupPhone(UK_LANDLINE),
      verdict,
      `${lineType} ${score}`
    );
    done();
  }
});

test("Trestle mobiles go to HLR: LIVE and ABSENT_SUBSCRIBER are live, DEAD is unassigned, others unknown", async () => {
  for (const [status, verdict] of [
    ["LIVE", "verified_mobile"],
    ["ABSENT_SUBSCRIBER", "verified_mobile"],
    ["DEAD", "invalid_unassigned"],
    ["INCONCLUSIVE", "unverified"],
  ] as const) {
    const { live, done } = verifiers([
      trestle(
        1,
        UK_MOBILE,
        200,
        line({ line_type: "Mobile", activity_score: 90 })
      ),
      hlr(1, UK_MOBILE, 200, hlrAnswer(status)),
    ]);
    assert.equal(await live.lookupPhone(UK_MOBILE), verdict, status);
    done();
  }
});

test("a +1 mobile asks HLR for its US status", async () => {
  const { live, done } = verifiers([
    trestle(1, US_MOBILE, 200, line({ line_type: "Mobile" })),
    hlr(1, US_MOBILE, 200, hlrAnswer("LIVE")),
  ]);
  assert.equal(await live.lookupPhone(US_MOBILE), "verified_mobile");
  done();
});

test("failed phone checks are retried only when unbilled, then throw VerifierFailure without the number", async () => {
  const recovered = verifiers([
    trestle(1, US_LANDLINE, 500, { message: "down" }),
    trestle(
      2,
      US_LANDLINE,
      200,
      line({ line_type: "Landline", activity_score: 70 })
    ),
  ]);
  assert.equal(await recovered.live.lookupPhone(US_LANDLINE), "verified_other");
  recovered.done();

  const failures: unknown[] = [];
  const trestleDown = verifiers([
    trestle(1, US_LANDLINE, 500, { message: "down" }),
    trestle(2, US_LANDLINE, 200, "<html>"),
  ]);
  await trestleDown.live.lookupPhone(US_LANDLINE).catch((error) => {
    failures.push(error);
  });
  trestleDown.done();

  // A 2xx Trestle answer is always billed: never repeated.
  const trestleError = verifiers([
    trestle(1, US_LANDLINE, 200, line({ error: { name: "InternalError" } })),
  ]);
  await trestleError.live.lookupPhone(US_LANDLINE).catch((error) => {
    failures.push(error);
  });
  trestleError.done();

  const hlrDown = verifiers([
    trestle(1, US_MOBILE, 200, line({ line_type: "Mobile" })),
    hlr(1, US_MOBILE, 502, { message: "bad gateway" }),
    hlr(2, US_MOBILE, 200, { results: [] }),
  ]);
  await hlrDown.live.lookupPhone(US_MOBILE).catch((error) => {
    failures.push(error);
  });
  hlrDown.done();

  // An answer with no validity verdict established nothing.
  const trestleEmpty = verifiers([trestle(1, US_LANDLINE, 200, {})]);
  await trestleEmpty.live.lookupPhone(US_LANDLINE).catch((error) => {
    failures.push(error);
  });
  trestleEmpty.done();

  // A result item that is not an object, or carries no status, is no verdict.
  for (const results of [[null], [{ error: "NONE" }]]) {
    const malformed = verifiers([
      trestle(1, US_MOBILE, 200, line({ line_type: "Mobile" })),
      hlr(1, US_MOBILE, 200, { results }),
    ]);
    await malformed.live.lookupPhone(US_MOBILE).catch((error) => {
      failures.push(error);
    });
    malformed.done();
  }

  // An HLR per-result error is free: tried once more.
  const hlrRecovered = verifiers([
    trestle(1, US_MOBILE, 200, line({ line_type: "Mobile" })),
    hlr(1, US_MOBILE, 200, {
      results: [{ error: "INTERNAL_ERROR", credits_spent: 0 }],
    }),
    hlr(2, US_MOBILE, 200, hlrAnswer("LIVE")),
  ]);
  assert.equal(
    await hlrRecovered.live.lookupPhone(US_MOBILE),
    "verified_mobile"
  );
  hlrRecovered.done();

  assert.equal(failures.length, 6);
  for (const error of failures) {
    assert.ok(error instanceof VerifierFailure);
    for (const value of VALUES)
      assert.equal(error.message.includes(value), false, error.message);
    assert.equal(error.message.includes(US_MOBILE.slice(1)), false);
  }
});

test("a check whose every attempt failed unbilled is unsent, unless a billed answer came before it", async () => {
  const email = verifiers([
    million(1, 503, { message: "busy" }),
    million(2, 500, { message: "down" }),
  ]);
  await assert.rejects(email.live.verifyEmail(EMAIL), (error) => {
    assert.ok(error instanceof VerifierUnsent);
    assert.equal(error.httpStatus, 500);
    return true;
  });
  email.done();

  const phone = verifiers([
    trestle(1, US_LANDLINE, 500, { message: "down" }),
    trestle(2, US_LANDLINE, 502, { message: "bad gateway" }),
  ]);
  await assert.rejects(phone.live.lookupPhone(US_LANDLINE), VerifierUnsent);
  phone.done();

  // An unbilled failure, then one that may have been billed: held.
  const mixed = verifiers([
    million(1, 503, { message: "busy" }),
    million(2, 200, mvAnswer("error")),
  ]);
  await assert.rejects(
    mixed.live.verifyEmail(EMAIL),
    (error) =>
      error instanceof VerifierFailure && !(error instanceof VerifierUnsent)
  );
  mixed.done();

  // TrestleIQ's 2xx answer was billed, so free HLR failures after it are held.
  const afterBilled = verifiers([
    trestle(1, US_MOBILE, 200, line({ line_type: "Mobile" })),
    hlr(1, US_MOBILE, 502, { message: "bad gateway" }),
    hlr(2, US_MOBILE, 200, {
      results: [{ error: "TOO_MANY_REQUESTS", credits_spent: 0 }],
    }),
  ]);
  await assert.rejects(
    afterBilled.live.lookupPhone(US_MOBILE),
    (error) =>
      error instanceof VerifierFailure && !(error instanceof VerifierUnsent)
  );
  afterBilled.done();
});

test("a timed-out verifier call fails without a retry, since it may have been billed; a missing token is a setup error", async () => {
  let calls = 0;
  const live = liveVerifiers({
    transport: async () => {
      calls += 1;
      throw new DOMException("slow", "TimeoutError");
    },
    secrets: { TREG_TOKEN: "test-treg" },
  });
  await assert.rejects(live.verifyEmail(EMAIL), VerifierFailure);
  assert.equal(calls, 1);
  const noToken = liveVerifiers({
    transport: async () => assert.fail("nothing is sent"),
    secrets: {},
  });
  await assert.rejects(noToken.verifyEmail(EMAIL), /TREG_TOKEN is not set/);
  assert.equal(live.parsePhone(UK_MOBILE)?.e164, UK_MOBILE);
});
