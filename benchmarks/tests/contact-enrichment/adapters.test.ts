import assert from "node:assert/strict";
import test from "node:test";
import {
  recordingTransport,
  replayTransport,
  type Exchange,
  type Transport,
} from "../../core/calls/http";
import type { Clock } from "../../core/execution/workspaceRun";
import {
  applies,
  lookupOrSkip,
  providerById,
} from "../../contact-enrichment/providers/catalog";
import { clayInputs } from "../../contact-enrichment/providers/direct/clay";
import { contextTask } from "../../contact-enrichment/providers/direct/context";
import { NotSent } from "../../contact-enrichment/providers/outcome";
import {
  liveLookup,
  type LiveLookupDeps,
} from "../../contact-enrichment/providers/live";
import {
  lookupOutcomeSchema,
  personSchema,
  type ContactKind,
  type LookupOutcome,
  type Person,
} from "../../contact-enrichment/setup/schema";
import { libPhoneNumberParser } from "../../contact-enrichment/validation/phone";

// Placeholder people and contacts only: example.com / example.org, synthetic
// LinkedIn slugs, and fictional numbers (+1 202 555 01xx, +44 20 7946 0xxx).
const EMAIL = "synthetic.person@example.com";
const EMAIL_2 = "s.person@example.org";
const PHONES = [
  "+12025550101",
  "+12025550102",
  "+12025550103",
  "+12025550104",
  "+12025550105",
  "+12025550106",
  "+442079460001",
  "+442079460002",
];
const CONTACT_VALUES = [EMAIL, EMAIL_2, ...PHONES];

const linked: Person = {
  id: "ce-fix-001",
  platform: "linkedin",
  personaBucket: "linkedin_b2b",
  personaSubType: null,
  signalTier: null,
  fullName: "Synthetic Person",
  firstName: "Synthetic",
  lastName: "Person",
  linkedinUrl: "https://www.linkedin.com/in/synthetic-person-001",
  xHandle: "synthetic_001",
  company: "Example Corp",
  companyDomain: "example.com",
  title: null,
  location: null,
};
// Name and domain, no LinkedIn profile.
const named: Person = {
  ...linked,
  id: "ce-fix-002",
  platform: "x",
  personaBucket: "x_with_domain",
  linkedinUrl: null,
};
// An X handle and a name only.
const handleOnly: Person = {
  ...named,
  id: "ce-fix-003",
  personaBucket: "x_handle_only",
  firstName: null,
  lastName: null,
  company: null,
  companyDomain: null,
};

const SECRETS = {
  TREG_TOKEN: "test-treg",
  LINKDAPI_API_KEY: "test-renidly",
  CONTEXT_DEV_API_KEY: "test-context",
  CLAY_API_KEY: "test-clay",
};
const CLAY = {
  emailRoutineId: "rt-email",
  phoneRoutineId: "rt-phone",
  creditsPerRun: { email: 1.1, phone: 10.3 },
};

/** A clock that records sleeps and moves time on without waiting. */
function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
  // A replayed exchange takes its saved latency on this clock.
  const timed =
    (transport: Transport): Transport =>
    async (request) => {
      const answer = await transport(request);
      now += answer.latencyMs;
      return answer;
    };
  return { clock, sleeps, timed };
}

/** Replays the exchanges and checks every one was asked for. */
function replay(exchanges: readonly Exchange[]) {
  const inner = replayTransport(exchanges);
  let calls = 0;
  const transport: Transport = async (request) => {
    calls += 1;
    return inner(request);
  };
  return {
    transport,
    done: () => assert.equal(calls, exchanges.length, "unused saved exchanges"),
  };
}

/** For lookups that read no balance. */
const NO_BALANCES: Transport = async () => {
  throw new Error("No balance read was expected.");
};
const isBalanceRead = (saved: Exchange) =>
  saved.request.url.endsWith("/credits/balance");

/**
 * Runs one lookup on saved exchanges. Balance reads are answered by their own
 * transport, as in the CLI; `recorded` is what the recording transport saw.
 */
async function run(
  providerId: string,
  person: Person,
  kind: ContactKind,
  exchanges: readonly Exchange[],
  overrides: Partial<LiveLookupDeps> = {}
) {
  const { clock, sleeps, timed } = fakeClock();
  const saved = replay(exchanges.filter((item) => !isBalanceRead(item)));
  const balances = replay(exchanges.filter(isBalanceRead));
  const recorded: Exchange[] = [];
  const outcome = await liveLookup({
    transport: recordingTransport(timed(saved.transport), (item) => {
      recorded.push(item);
    }),
    balances: timed(balances.transport),
    secrets: SECRETS,
    clock,
    contextMode: "ultra",
    clay: CLAY,
    ...overrides,
  })(providerById(providerId), person, kind);
  saved.done();
  balances.done();
  lookupOutcomeSchema.parse(outcome);
  if (outcome.status !== "found") assert.deepEqual(outcome.contacts, []);
  return { outcome, sleeps, recorded };
}

type Reply = Readonly<{
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
}>;

const exchange = (
  step: string,
  request: Exchange["request"],
  reply: Reply,
  latencyMs = 100
): Exchange => ({
  step,
  request,
  response: {
    status: reply.status ?? 200,
    body: reply.body,
    headers: reply.headers ?? {},
  },
  latencyMs,
});

/** A Treg exchange; `costMicro` is the price Treg reports. */
const treg = (
  step: string,
  endpoint: string,
  request: Omit<Exchange["request"], "url" | "method"> & {
    method?: "GET" | "POST";
  },
  reply: Reply & { costMicro?: number },
  latencyMs = 100
) =>
  exchange(
    step,
    {
      method: request.method ?? "POST",
      url: `https://treg.to/call/${endpoint}`,
      ...(request.query ? { query: request.query } : {}),
      ...("body" in request ? { body: request.body } : {}),
      headers: { ...request.headers, "X-Treg-Key-Protocol": "1" },
    },
    {
      ...reply,
      headers: {
        ...reply.headers,
        ...(reply.costMicro === undefined
          ? {}
          : { "x-treg-cost-micro": String(reply.costMicro) }),
      },
    },
    latencyMs
  );

const found = (outcome: LookupOutcome) =>
  outcome.contacts.map((item) => [item.value, item.providerType]);

test("fixture numbers are valid fictional numbers", () => {
  for (const phone of PHONES)
    assert.equal(libPhoneNumberParser(phone)?.e164, phone, phone);
});

// Renidly

const renidly = (
  path: string,
  query: Record<string, string>,
  reply: Reply,
  step: string
) =>
  exchange(
    step,
    { method: "GET", url: `https://renidly.com${path}`, query },
    reply
  );
const envelope = (data: unknown) => ({
  success: true,
  statusCode: 200,
  message: "OK",
  errors: null,
  data,
});

test("Renidly finds a work email by LinkedIn URL and reports its credits", async () => {
  const { outcome } = await run("renidly", linked, "email", [
    renidly(
      "/api/emails/v1/find/linkedin",
      { url: linked.linkedinUrl! },
      {
        body: envelope({
          email: EMAIL,
          found: true,
          catch_all: false,
          confidence: "high",
        }),
        headers: { "X-Credits-Consumed": "5" },
      },
      "renidly:email"
    ),
  ]);
  assert.equal(outcome.status, "found");
  assert.deepEqual(found(outcome), [[EMAIL, "high"]]);
  assert.equal(outcome.credits, 5);
  assert.equal(outcome.costUsd, null);
  assert.equal(outcome.latencyMs, 100);
});

test("Renidly falls back to name and domain; a miss without a credit header has unknown credits", async () => {
  const { outcome } = await run("renidly", named, "email", [
    renidly(
      "/api/emails/v1/find",
      { first_name: "Synthetic", last_name: "Person", domain: "example.com" },
      {
        body: envelope({
          email: "",
          found: false,
          catch_all: false,
          confidence: "low",
        }),
      },
      "renidly:email"
    ),
  ]);
  assert.equal(outcome.status, "not_found");
  assert.equal(outcome.credits, null);
});

test("Renidly phones keep the provider's order and label type/line type", async () => {
  const { outcome } = await run("renidly", linked, "phone", [
    renidly(
      "/api/phones/v1/find",
      { url: linked.linkedinUrl! },
      {
        body: envelope({
          found: true,
          person: { full_name: "Synthetic Person" },
          phones: [
            {
              phone: PHONES[0],
              type: "mobile",
              line_type: "fixed_line_or_mobile",
              country: "US",
              is_shared: false,
            },
            { phone: PHONES[1], type: "direct", line_type: "" },
          ],
        }),
        headers: { "x-credits-consumed": "5" },
      },
      "renidly:phone"
    ),
  ]);
  assert.deepEqual(found(outcome), [
    [PHONES[0], "mobile/fixed_line_or_mobile"],
    [PHONES[1], "direct"],
  ]);
  assert.equal(outcome.credits, 5);
});

test("a Renidly phone miss is not_found and a failure envelope or unreadable body is an error", async () => {
  const phone = (reply: Reply) =>
    run("renidly", linked, "phone", [
      renidly(
        "/api/phones/v1/find",
        { url: linked.linkedinUrl! },
        reply,
        "renidly:phone"
      ),
    ]);
  const miss = await phone({
    body: envelope({ found: false, person: null, phones: [] }),
    headers: { "x-credits-consumed": "1" },
  });
  assert.equal(miss.outcome.status, "not_found");
  assert.equal(miss.outcome.credits, 1);
  const optedOut = await phone({
    status: 403,
    body: {
      success: false,
      statusCode: 403,
      message: "Opted out",
      error_code: "OPTED_OUT",
      errors: null,
      data: null,
    },
  });
  // An opted-out person has nothing to find, and is not billed.
  assert.equal(optedOut.outcome.status, "not_found");
  // A number listed for several people (a switchboard) is not the person's.
  const shared = await phone({
    body: envelope({
      found: true,
      phones: [
        {
          phone: PHONES[0],
          type: "direct",
          line_type: "fixed_line",
          is_shared: true,
        },
        {
          phone: PHONES[1],
          type: "mobile",
          line_type: "mobile",
          is_shared: false,
        },
      ],
    }),
  });
  assert.deepEqual(found(shared.outcome), [[PHONES[1], "mobile/mobile"]]);
  const failed = await phone({
    body: { ...envelope(null), success: false },
  });
  assert.equal(failed.outcome.status, "error");
  const html = await phone({ status: 502, body: "<html>Bad gateway</html>" });
  assert.equal(html.outcome.status, "error");
});

test("a Renidly phone lookup without a LinkedIn URL sends nothing", async () => {
  const { outcome } = await run("renidly", named, "phone", []);
  assert.equal(outcome.status, "not_applicable");
});

// Context.dev

const answers = (
  person: Person,
  kind: ContactKind,
  mode: "ultra" | "fast",
  reply: Reply
) =>
  exchange(
    `context:${kind}`,
    {
      method: "POST",
      url: "https://api.context.dev/v1/web/answers",
      body: {
        task: contextTask(person, kind),
        mode,
        json_format: {
          [kind === "email" ? "work_email" : "phone"]: "",
          source_url: "",
        },
      },
    },
    reply,
    40_000
  );

test("the Context.dev task names the person by every identifier held", () => {
  const task = contextTask(linked, "email");
  for (const part of [
    "Synthetic Person",
    "Example Corp",
    "example.com",
    linked.linkedinUrl!,
    "@synthetic_001",
    "null",
  ])
    assert.ok(task.includes(part), part);
  assert.ok(contextTask(linked, "phone").includes("direct phone number"));
  assert.equal(
    contextTask(handleOnly, "email").includes("company"),
    false,
    "no empty identifiers"
  );
});

test("Context.dev answers a work email with its credits", async () => {
  const { outcome } = await run("context", linked, "email", [
    answers(linked, "email", "ultra", {
      body: {
        json_content: {
          work_email: EMAIL,
          source_url: "https://example.com/team",
        },
        sources: [{ url: "https://example.com/team" }],
        key_metadata: { credits_consumed: 100 },
      },
    }),
  ]);
  assert.deepEqual(found(outcome), [[EMAIL, null]]);
  assert.equal(outcome.credits, 100);
  assert.equal(outcome.latencyMs, 40_000);
});

test("Context.dev: a null answer is not_found, 500 is a free miss, 504 a timeout, 401 an error", async () => {
  const phone = (reply: Reply) =>
    run(
      "context",
      handleOnly,
      "phone",
      [answers(handleOnly, "phone", "fast", reply)],
      { contextMode: "fast" }
    );
  const empty = await phone({
    body: {
      json_content: { phone: null, source_url: null },
      sources: [],
      key_metadata: { credits_consumed: 10 },
    },
  });
  assert.equal(empty.outcome.status, "not_found");
  assert.equal(empty.outcome.credits, 10);
  const blank = await phone({
    body: { json_content: { phone: "  " }, key_metadata: {} },
  });
  assert.equal(blank.outcome.status, "not_found");
  assert.equal(blank.outcome.credits, null);
  const noEvidence = await phone({
    status: 500,
    body: { message: "no usable evidence" },
  });
  assert.equal(noEvidence.outcome.status, "not_found");
  assert.equal(noEvidence.outcome.credits, 0);
  const slow = await phone({ status: 504, body: { message: "deadline" } });
  assert.equal(slow.outcome.status, "timeout");
  const denied = await phone({ status: 401, body: { message: "bad key" } });
  assert.equal(denied.outcome.status, "error");
});

test("a fetch timeout or network failure becomes an outcome; any other transport error propagates", async () => {
  const failing =
    (error: Error): Transport =>
    async () => {
      throw error;
    };
  const lookup = (transport: Transport) =>
    liveLookup({
      transport,
      balances: NO_BALANCES,
      secrets: SECRETS,
      clock: fakeClock().clock,
      contextMode: "ultra",
      clay: null,
    })(providerById("context"), linked, "email");
  assert.equal(
    (await lookup(failing(new DOMException("slow", "TimeoutError")))).status,
    "timeout"
  );
  assert.equal(
    (await lookup(failing(new DOMException("stop", "AbortError")))).status,
    "timeout"
  );
  assert.equal(
    (await lookup(failing(new TypeError("fetch failed")))).status,
    "error"
  );
  await assert.rejects(lookup(failing(new Error("replay mismatch"))), {
    message: "replay mismatch",
  });
});

// Clay

const clay = (
  step: string,
  method: "GET" | "POST",
  path: string,
  reply: Reply,
  body?: unknown
) =>
  exchange(
    step,
    {
      method,
      url: `https://api.clay.com/public/v0${path}`,
      ...(body === undefined ? {} : { body }),
    },
    reply,
    50
  );
const balance = (kind: ContactKind, when: string, reply: Reply) =>
  clay(`clay:${kind}:balance#${when}`, "GET", "/credits/balance", reply);
const clayRun = (person: Person, kind: ContactKind, routine: string) =>
  clay(
    `clay:${kind}:run`,
    "POST",
    `/routines/${routine}/run`,
    { status: 202, body: { routine_run_id: "run-1", status: "in_progress" } },
    {
      items: [
        {
          id: person.id,
          inputs: Object.fromEntries(
            Object.entries(
              kind === "email"
                ? {
                    "Full Name": person.fullName,
                    "Company Name": person.company ?? person.companyDomain,
                    "Company Domain": person.companyDomain,
                    "Social Profile URL": person.linkedinUrl,
                  }
                : {
                    "Social Profile URL": person.linkedinUrl,
                    "Full Name": person.fullName,
                    "Company Name": person.company,
                    "Company Domain": person.companyDomain,
                  }
            ).filter(([, value]) => value !== null)
          ),
        },
      ],
    }
  );
const clayPoll = (kind: ContactKind, poll: number, reply: Reply) =>
  clay(
    `clay:${kind}:results#${poll}`,
    "GET",
    "/routines/run/run-1/results",
    reply
  );
const pending = {
  status: 202,
  body: { routine_run_id: "run-1", status: "in_progress", total: 1 },
};
const complete = (personId: string, item: Record<string, unknown>) => ({
  body: {
    routine_run_id: "run-1",
    status: "complete",
    total: 1,
    finished: 1,
    data: [{ id: personId, ...item }],
  },
});

test("Clay runs the email routine, polls until complete and measures credits by balance", async () => {
  const { outcome, sleeps } = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 1000 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll("email", 1, pending),
    clayPoll(
      "email",
      2,
      complete(linked.id, {
        status: "complete",
        result: { "Work Email": [EMAIL, EMAIL_2] },
      })
    ),
    balance("email", "after", { body: { balance: 997.5 } }),
  ]);
  assert.deepEqual(found(outcome), [[EMAIL, null]]);
  assert.equal(outcome.credits, 2.5);
  assert.deepEqual(sleeps, [5_000, 5_000]);
  // The run, its polls and the waits between them; balance reads are not
  // the lookup's latency.
  assert.equal(outcome.latencyMs, 50 * 3 + 10_000);
  assert.equal(outcome.costUsd, null);
});

test("Clay's balance reads go through the unrecorded transport and keep only the number", async () => {
  // Clay's balance answer names the key's owner.
  const owner = { id: 7, name: "Synthetic Owner", email: "owner@example.org" };
  const { outcome, recorded } = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 1000, user: owner } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll(
      "email",
      1,
      complete(linked.id, {
        status: "complete",
        result: { "Work Email": EMAIL },
      })
    ),
    balance("email", "after", { body: { balance: 998.9, user: owner } }),
  ]);
  assert.equal(outcome.credits, 1000 - 998.9);
  assert.deepEqual(
    recorded.map((item) => item.step),
    ["clay:email:run", "clay:email:results#1"]
  );
  assert.ok(recorded.every((item) => !isBalanceRead(item)));
  assert.doesNotMatch(JSON.stringify(recorded), /owner@example\.org|Owner/);
  // A failed read leaves the credits unknown.
  const failing: Transport = async () => {
    throw new TypeError("fetch failed");
  };
  const unread = await run(
    "clay",
    linked,
    "email",
    [
      clayRun(linked, "email", "rt-email"),
      clayPoll(
        "email",
        1,
        complete(linked.id, {
          status: "complete",
          result: { "Work Email": EMAIL },
        })
      ),
    ],
    { balances: failing }
  );
  assert.deepEqual(found(unread.outcome), [[EMAIL, null]]);
  assert.equal(unread.outcome.credits, null);
});

test("a refused closing Clay balance read keeps the finished result, with credits unknown", async () => {
  const { outcome } = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 1000 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll(
      "email",
      1,
      complete(linked.id, {
        status: "complete",
        result: { "Work Email": EMAIL },
      })
    ),
    balance("email", "after", { status: 429, body: { message: "slow down" } }),
  ]);
  assert.deepEqual(found(outcome), [[EMAIL, null]]);
  assert.equal(outcome.credits, null);
});

test("Clay reads the Mobile Phone output and ignores other fields", async () => {
  const { outcome } = await run("clay", linked, "phone", [
    balance("phone", "before", { body: { balance: 10 } }),
    clayRun(linked, "phone", "rt-phone"),
    clayPoll(
      "phone",
      1,
      complete(linked.id, {
        status: "complete",
        result: { "Mobile Phone": PHONES[2], phone: PHONES[0] },
      })
    ),
    balance("phone", "after", { body: { balance: 9 } }),
  ]);
  assert.deepEqual(found(outcome), [[PHONES[2], null]]);
  assert.equal(outcome.credits, 1);
});

test("Clay: an empty result is not_found, a failed item an error, and an unread balance leaves credits unknown", async () => {
  const miss = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 10 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll(
      "email",
      1,
      complete(linked.id, { status: "complete", result: { email: null } })
    ),
    balance("email", "after", { body: { balance: 10 } }),
  ]);
  assert.equal(miss.outcome.status, "not_found");
  assert.equal(miss.outcome.credits, 0);

  const failed = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 10 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll(
      "email",
      1,
      complete(linked.id, { status: "failed", error: { message: "boom" } })
    ),
    balance("email", "after", { status: 500, body: { message: "down" } }),
  ]);
  assert.equal(failed.outcome.status, "error");
  assert.equal(failed.outcome.credits, null);

  // Credits added mid-run: the difference is not a spend.
  const topUp = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 10 } }),
    clay(
      "clay:email:run",
      "POST",
      "/routines/rt-email/run",
      { status: 403, body: { message: "forbidden" } },
      clayRun(linked, "email", "rt-email").request.body
    ),
    balance("email", "after", { body: { balance: 500 } }),
  ]);
  assert.equal(topUp.outcome.status, "error");
  assert.equal(topUp.outcome.credits, null);
});

test("a Clay routine ID keeps its colon in the run path", async () => {
  const { outcome } = await run(
    "clay",
    linked,
    "email",
    [
      balance("email", "before", { body: { balance: 10 } }),
      clayRun(linked, "email", "function:t_abc123"),
      clayPoll(
        "email",
        1,
        complete(linked.id, { status: "complete", result: {} })
      ),
      balance("email", "after", { body: { balance: 10 } }),
    ],
    { clay: { ...CLAY, emailRoutineId: "function:t_abc123" } }
  );
  assert.equal(outcome.status, "not_found");
});

test("Clay takes only people with its managed routines' required inputs", () => {
  const spec = providerById("clay");
  // Work Email: full name, company name and domain; the domain stands in
  // for a missing company name.
  assert.equal(applies(spec, named, "email"), true);
  assert.equal(applies(spec, { ...named, company: null }, "email"), true);
  assert.equal(
    applies(spec, { ...linked, companyDomain: null }, "email"),
    false
  );
  // Mobile Phone Number: profile URL, full name and company name.
  assert.equal(applies(spec, linked, "phone"), true);
  assert.equal(applies(spec, named, "phone"), false);
  assert.equal(applies(spec, { ...linked, company: null }, "phone"), false);
  assert.equal(applies(spec, handleOnly, "email"), false);
});

test("Clay's inputs leave out the fields a person does not have", () => {
  assert.deepEqual(clayInputs(named, "email"), {
    "Full Name": "Synthetic Person",
    "Company Name": "Example Corp",
    "Company Domain": "example.com",
  });
  assert.deepEqual(clayInputs({ ...named, company: null }, "email"), {
    "Full Name": "Synthetic Person",
    "Company Name": "example.com",
    "Company Domain": "example.com",
  });
  assert.deepEqual(clayInputs({ ...linked, companyDomain: null }, "phone"), {
    "Social Profile URL": "https://www.linkedin.com/in/synthetic-person-001",
    "Full Name": "Synthetic Person",
    "Company Name": "Example Corp",
  });
});

test("a Clay run that never completes times out after the maximum wait", async () => {
  const polls = Array.from({ length: 60 }, (_, i) =>
    clayPoll("phone", i + 1, pending)
  );
  const { outcome, sleeps } = await run("clay", linked, "phone", [
    balance("phone", "before", { body: { balance: 10 } }),
    clayRun(linked, "phone", "rt-phone"),
    ...polls,
    balance("phone", "after", { body: { balance: 8 } }),
  ]);
  assert.equal(outcome.status, "timeout");
  assert.equal(sleeps.length, 60);
  // The run may still be charging after the closing balance read: at least
  // Clay's estimate for the routine.
  assert.equal(outcome.credits, 10.3);
  // A run not seen to finish keeps a larger measured difference.
  const dearer = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 100 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll("email", 1, { status: 500, body: { message: "down" } }),
    balance("email", "after", { body: { balance: 97 } }),
  ]);
  assert.equal(dearer.outcome.status, "error");
  assert.equal(dearer.outcome.credits, 3);
  const cheaper = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 100 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll("email", 1, { status: 500, body: { message: "down" } }),
    balance("email", "after", { body: { balance: 100 } }),
  ]);
  assert.equal(cheaper.outcome.credits, 1.1);
  // A run seen to complete, even with a failed item, keeps what was measured.
  const failedItem = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 100 } }),
    clayRun(linked, "email", "rt-email"),
    clayPoll(
      "email",
      1,
      complete(linked.id, { status: "failed", error: { message: "boom" } })
    ),
    balance("email", "after", { body: { balance: 100 } }),
  ]);
  assert.equal(failedItem.outcome.status, "error");
  assert.equal(failedItem.outcome.credits, 0);
});

test("a refused Clay poll after the run started waits and asks again, honouring Retry-After; a refused start is not sent", async () => {
  const refused = (status: number, headers: Record<string, string> = {}) => ({
    status,
    headers,
    body: { message: "slow down" },
  });
  const { outcome, sleeps } = await run("clay", linked, "phone", [
    balance("phone", "before", { body: { balance: 100 } }),
    clayRun(linked, "phone", "rt-phone"),
    clayPoll("phone", 1, refused(429, { "retry-after": "30" })),
    clayPoll("phone", 2, refused(503)),
    clayPoll(
      "phone",
      3,
      complete(linked.id, {
        status: "complete",
        result: { "Mobile Phone": PHONES[2] },
      })
    ),
    balance("phone", "after", { body: { balance: 90 } }),
  ]);
  assert.deepEqual(found(outcome), [[PHONES[2], null]]);
  assert.equal(outcome.credits, 10);
  // Retry-After, then twice the last wait.
  assert.deepEqual(sleeps, [5_000, 30_000, 60_000]);

  // Refused until the maximum wait: a timeout outcome, never NotSent, and
  // the wait never runs past the maximum.
  // Each 50 ms poll counts too, so the last wait is what is left of 300 s.
  const waits = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 44_650];
  const stuck = await run("clay", linked, "email", [
    balance("email", "before", { body: { balance: 100 } }),
    clayRun(linked, "email", "rt-email"),
    ...waits.map((_, i) => clayPoll("email", i + 1, refused(429))),
    balance("email", "after", { body: { balance: 98 } }),
  ]);
  assert.equal(stuck.outcome.status, "timeout");
  assert.deepEqual(stuck.sleeps, waits);
  assert.equal(stuck.outcome.credits, 2);

  // The first request refused: nothing started, so nothing was billed.
  await assert.rejects(
    run("clay", linked, "email", [
      balance("email", "before", { body: { balance: 100 } }),
      clay(
        "clay:email:run",
        "POST",
        "/routines/rt-email/run",
        refused(429),
        clayRun(linked, "email", "rt-email").request.body
      ),
      balance("email", "after", { body: { balance: 100 } }),
    ]),
    (error: Error) => error instanceof NotSent && error.httpStatus === 429
  );
});

test("Clay without routines, or any provider without its key, is a setup error that names no contact", async () => {
  const errors: unknown[] = [];
  const attempt = async (
    providerId: string,
    overrides: Partial<LiveLookupDeps>
  ) => {
    const { clock } = fakeClock();
    const saved = replay([]);
    try {
      await liveLookup({
        transport: saved.transport,
        balances: NO_BALANCES,
        secrets: SECRETS,
        clock,
        contextMode: "ultra",
        clay: CLAY,
        ...overrides,
      })(providerById(providerId), linked, "email");
      assert.fail(`${providerId} should throw`);
    } catch (error) {
      errors.push(error);
    }
    saved.done();
  };
  await attempt("clay", { clay: null });
  for (const [providerId, key] of [
    ["clay", "CLAY_API_KEY"],
    ["renidly", "LINKDAPI_API_KEY"],
    ["context", "CONTEXT_DEV_API_KEY"],
    ["apollo", "TREG_TOKEN"],
    ["crustdata", "TREG_TOKEN"],
    ["sixtyfour", "TREG_TOKEN"],
  ] as const) {
    const secrets: Record<string, string> = { ...SECRETS };
    delete secrets[key];
    await attempt(providerId, { secrets });
    assert.match((errors.at(-1) as Error).message, new RegExp(key));
  }
  assert.match((errors[0] as Error).message, /Clay routines/);
  for (const error of errors) {
    const message = (error as Error).message;
    for (const value of [...CONTACT_VALUES, ...Object.values(SECRETS)])
      assert.equal(message.includes(value), false, message);
  }
});

// Apollo

test("Apollo email comes from the person only, labelled by email_status, at Treg's price", async () => {
  const { outcome } = await run("apollo", linked, "email", [
    treg(
      "apollo:email",
      "apollo.people.enrich",
      {
        query: {
          linkedin_url: linked.linkedinUrl!,
          organization_name: "Example Corp",
        },
      },
      {
        costMicro: 26_000,
        body: {
          person: {
            name: "Synthetic Person",
            email: EMAIL,
            email_status: "verified",
            organization: {
              name: "Example Corp",
              email: EMAIL_2,
              primary_phone: { sanitized_number: PHONES[0] },
            },
          },
        },
      }
    ),
  ]);
  assert.deepEqual(found(outcome), [[EMAIL, "verified"]]);
  assert.equal(outcome.costUsd, 0.026);
  assert.equal(outcome.credits, null);
});

test("Apollo by name and domain: a stub, a locked placeholder or a person without email is not_found", async () => {
  const email = (body: unknown) =>
    run("apollo", named, "email", [
      treg(
        "apollo:email",
        "apollo.people.enrich",
        {
          query: {
            first_name: "Synthetic",
            last_name: "Person",
            domain: "example.com",
            organization_name: "Example Corp",
          },
        },
        { costMicro: 0, body }
      ),
    ]);
  for (const body of [
    { person: { match_confidence: "none", email: EMAIL } },
    { match_confidence: "none", person: { email: EMAIL } },
    { person: { email: "email_not_unlocked@domain.com" } },
    { output: { person: { email: null, organization: { email: EMAIL_2 } } } },
  ]) {
    const { outcome } = await email(body);
    assert.equal(outcome.status, "not_found", JSON.stringify(body));
    assert.equal(outcome.costUsd, 0);
  }
  // A body that is not an object cannot be read.
  const unreadable = await email("<html>");
  assert.equal(unreadable.outcome.status, "error");
});

test("an Apollo error answer is an error and still carries Treg's reported cost", async () => {
  const { outcome } = await run("apollo", linked, "email", [
    treg(
      "apollo:email",
      "apollo.people.enrich",
      {
        query: {
          linkedin_url: linked.linkedinUrl!,
          organization_name: "Example Corp",
        },
      },
      { status: 502, costMicro: 1_000, body: { error: "upstream" } }
    ),
  ]);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.costUsd, 0.001);
});

const phoneFind = (
  query: Record<string, string>,
  reply: Reply & { costMicro?: number }
) =>
  treg(
    "apollo:phone",
    "apollo.people.phone.find",
    { query: { reveal_phone_number: "true", poll_only: "true", ...query } },
    reply
  );
const phoneResult = (poll: number, reply: Reply & { costMicro?: number }) =>
  treg(
    `apollo:phone:result#${poll}`,
    "apollo.people.phone.result",
    { method: "GET", query: { request_id: "1039995589705121900" } },
    reply,
    300
  );
const resultPending = {
  status: 404,
  costMicro: 0,
  body: { error_code: "result_pending", retry_after_seconds: 10 },
};
const submitted = {
  costMicro: 26_000,
  body: {
    person: { name: "Synthetic Person" },
    phone_enrichment: { status: "pending", request_id: "internal-id" },
    request_id_str: "1039995589705121900",
  },
};

test("a stop request ends an Apollo reveal's wait instead of polling on", async () => {
  const controller = new AbortController();
  controller.abort();
  // The submitted reveal may be billed, so the lookup throws (its unit is
  // held for review) rather than settling as a timeout.
  await assert.rejects(
    run(
      "apollo",
      linked,
      "phone",
      [phoneFind({ linkedin_url: linked.linkedinUrl! }, submitted)],
      { signal: controller.signal }
    ),
    { name: "AbortError" }
  );
});

test("Apollo phone polls a pending reveal to success, ranks mobiles first and sums Treg's cost", async () => {
  const { outcome, sleeps } = await run("apollo", linked, "phone", [
    phoneFind({ linkedin_url: linked.linkedinUrl! }, submitted),
    phoneResult(1, resultPending),
    phoneResult(2, {
      costMicro: 208_000,
      body: {
        request_id: "1039995589705121900",
        webhook_result: {
          status: "success",
          credits_consumed: 8,
          people: [
            {
              id: "p",
              status: "success",
              phone_numbers: [
                { sanitized_number: PHONES[3], type_cd: "work_direct" },
                { sanitized_number: PHONES[4], type_cd: "mobile" },
                { sanitized_number: PHONES[5], type_cd: "work_hq" },
              ],
            },
          ],
        },
      },
    }),
  ]);
  // The head-office line is the company's, not the person's.
  assert.deepEqual(found(outcome), [
    [PHONES[4], "mobile"],
    [PHONES[3], "work_direct"],
  ]);
  assert.deepEqual(sleeps, [10_000, 10_000]);
  // Settled from Apollo's 8 credits, not Treg's reservation headers.
  assert.equal(outcome.costUsd, 8 * 0.026);
  // The submission, both polls and the waits between them.
  assert.equal(outcome.latencyMs, 100 + 300 * 2 + 20_000);
});

test("a refused Apollo phone poll after the reveal was submitted waits and asks again", async () => {
  const { outcome, sleeps } = await run("apollo", linked, "phone", [
    phoneFind({ linkedin_url: linked.linkedinUrl! }, submitted),
    phoneResult(1, {
      status: 429,
      headers: { "retry-after": "20" },
      body: { error: "rate limited" },
    }),
    phoneResult(2, {
      body: {
        webhook_result: {
          status: "success",
          credits_consumed: 8,
          people: [
            {
              phone_numbers: [
                { sanitized_number: PHONES[4], type_cd: "mobile" },
              ],
            },
          ],
        },
      },
    }),
  ]);
  assert.deepEqual(found(outcome), [[PHONES[4], "mobile"]]);
  assert.deepEqual(sleeps, [10_000, 20_000]);
  // A submission refused before it was sent is still not an outcome.
  await assert.rejects(
    run("apollo", linked, "phone", [
      phoneFind(
        { linkedin_url: linked.linkedinUrl! },
        { status: 503, body: { error: "busy" } }
      ),
    ]),
    NotSent
  );
});

test("an Apollo phone reveal still pending after the maximum wait is a timeout", async () => {
  const { outcome, sleeps } = await run("apollo", linked, "phone", [
    phoneFind({ linkedin_url: linked.linkedinUrl! }, submitted),
    ...Array.from({ length: 175 }, (_, i) => phoneResult(i + 1, resultPending)),
  ]);
  assert.equal(outcome.status, "timeout");
  // The maximum wait counts each 300 ms poll too: 174 full waits, then what
  // is left of the 1,800 s.
  assert.deepEqual(sleeps, [...Array<number>(174).fill(10_000), 7_800]);
  assert.equal(outcome.costUsd, 0.026);
});

test("Apollo phone by name and domain without a phone job is not_found; a failed reveal is an error", async () => {
  const none = await run("apollo", named, "phone", [
    phoneFind(
      { name: "Synthetic Person", domain: "example.com" },
      { costMicro: 0, body: { person: { name: "Synthetic Person" } } }
    ),
  ]);
  assert.equal(none.outcome.status, "not_found");
  const failed = await run("apollo", linked, "phone", [
    phoneFind({ linkedin_url: linked.linkedinUrl! }, submitted),
    phoneResult(1, { body: { webhook_result: { status: "failed" } } }),
  ]);
  assert.equal(failed.outcome.status, "error");
});

// Crustdata

const crustdata = (kind: ContactKind, reply: Reply & { costMicro?: number }) =>
  treg(
    `crustdata:${kind}`,
    "crustdata.people.enrich",
    {
      body: {
        professional_network_profile_urls: [linked.linkedinUrl!],
        fields: [
          kind === "email"
            ? "contact.business_emails"
            : "contact.phone_numbers_info",
        ],
      },
      headers: { "x-api-version": "2025-11-01" },
    },
    reply
  );
const crustMatch = (contact: unknown) => [
  {
    matched_on: linked.linkedinUrl,
    match_type: "professional_network_profile_url",
    matches: [{ confidence_score: 1, person_data: { contact } }],
  },
];

test("Crustdata business emails keep their status; empty matches are not_found", async () => {
  const hit = await run("crustdata", linked, "email", [
    crustdata("email", {
      costMicro: 600_000,
      body: crustMatch({
        business_emails: [
          { email: EMAIL, status: "verified" },
          { email: EMAIL_2, status: "unverified" },
        ],
      }),
    }),
  ]);
  assert.deepEqual(found(hit.outcome), [
    [EMAIL, "verified"],
    [EMAIL_2, "unverified"],
  ]);
  assert.equal(hit.outcome.costUsd, 0.6);
  const miss = await run("crustdata", linked, "email", [
    crustdata("email", {
      costMicro: 300_000,
      body: [{ matched_on: linked.linkedinUrl, matches: [] }],
    }),
  ]);
  assert.equal(miss.outcome.status, "not_found");
  assert.equal(miss.outcome.costUsd, 0.3);
});

test("Crustdata phones come from phone_numbers_info, else phone_numbers; errors and odd bodies are errors", async () => {
  const detailed = await run("crustdata", linked, "phone", [
    crustdata("phone", {
      body: {
        output: crustMatch({
          phone_numbers_info: [{ phone_number: PHONES[6], type: "work" }],
          phone_numbers: [PHONES[7]],
        }),
      },
    }),
  ]);
  assert.deepEqual(found(detailed.outcome), [[PHONES[6], "work"]]);
  assert.equal(detailed.outcome.costUsd, null);
  const plain = await run("crustdata", linked, "phone", [
    crustdata("phone", { body: crustMatch({ phone_numbers: [PHONES[7]] }) }),
  ]);
  assert.deepEqual(found(plain.outcome), [[PHONES[7], null]]);
  // A detailed number given without its calling code gets it.
  const national = await run("crustdata", linked, "phone", [
    crustdata("phone", {
      body: crustMatch({
        phone_numbers_info: [
          { phone_number: "020 7946 0001", country_code: "+44", type: "work" },
        ],
      }),
    }),
  ]);
  assert.deepEqual(found(national.outcome), [["+44 20 7946 0001", "work"]]);
  // Without a calling code, the number is read in the item's ISO country; a
  // number not valid there is kept as given, to be graded malformed.
  const byCountry = await run("crustdata", linked, "phone", [
    crustdata("phone", {
      body: crustMatch({
        phone_numbers_info: [
          { phone_number: "020 7946 0001", country: "GB", type: "work" },
          { phone_number: "(202) 555-0102", country: "us", type: "mobile" },
          { phone_number: "020 7946 0002", country: "US", type: "work" },
          { phone_number: "020 7946 0003", type: "work" },
          { phone_number: "020 7946 0004", country: "XX", type: "work" },
        ],
      }),
    }),
  ]);
  assert.deepEqual(found(byCountry.outcome), [
    [PHONES[6], "work"],
    [PHONES[1], "mobile"],
    ["020 7946 0002", "work"],
    ["020 7946 0003", "work"],
    ["020 7946 0004", "work"],
  ]);
  const failed = await run("crustdata", linked, "phone", [
    crustdata("phone", { status: 500, body: { error: "upstream" } }),
  ]);
  assert.equal(failed.outcome.status, "error");
  // Refused before it was sent (spend cap, rate limit, no capacity): not an
  // outcome at all; the stage stops and runs it again later.
  for (const status of [402, 429, 503])
    await assert.rejects(
      run("crustdata", linked, "phone", [
        crustdata("phone", { status, body: { error: "refused" } }),
      ]),
      (error: Error) => error instanceof NotSent && !/\+\d/.test(error.message)
    );
  const odd = await run("crustdata", linked, "phone", [
    crustdata("phone", { body: { message: "unexpected" } }),
  ]);
  assert.equal(odd.outcome.status, "error");
});

// Sixtyfour

const sixtyfour = (
  kind: ContactKind,
  lead: Record<string, string>,
  reply: Reply & { costMicro?: number }
) =>
  treg(
    `sixtyfour:${kind}`,
    kind === "email"
      ? "sixtyfour.people.email.find.work"
      : "sixtyfour.people.phone.find",
    { body: kind === "email" ? { lead, mode: "PROFESSIONAL" } : { lead } },
    reply,
    65_000
  );
const fullLead = {
  name: "Synthetic Person",
  company: "Example Corp",
  domain: "example.com",
  linkedin: linked.linkedinUrl!,
};

test("Sixtyfour email tuples become contacts labelled by status and type", async () => {
  const { outcome } = await run("sixtyfour", linked, "email", [
    sixtyfour("email", fullLead, {
      costMicro: 150_000,
      body: {
        output: {
          name: "Synthetic Person",
          email: [
            [EMAIL, "OK", "COMPANY"],
            [EMAIL_2, "UNKNOWN", "COMPANY"],
            [null, "OK", "COMPANY"],
          ],
          other_emails: [],
        },
      },
    }),
  ]);
  assert.deepEqual(found(outcome), [
    [EMAIL, "OK COMPANY"],
    [EMAIL_2, "UNKNOWN COMPANY"],
  ]);
  assert.equal(outcome.costUsd, 0.15);
  assert.equal(outcome.latencyMs, 65_000);
});

test("Sixtyfour: no email or phone is not_found, a phone string is found, an error answer is an error", async () => {
  const miss = await run("sixtyfour", linked, "email", [
    sixtyfour("email", fullLead, { costMicro: 0, body: { email: [] } }),
  ]);
  assert.equal(miss.outcome.status, "not_found");
  const phone = await run("sixtyfour", linked, "phone", [
    sixtyfour("phone", fullLead, {
      costMicro: 900_000,
      body: { name: "Synthetic Person", phone: PHONES[5] },
    }),
  ]);
  assert.deepEqual(found(phone.outcome), [[PHONES[5], null]]);
  assert.equal(phone.outcome.costUsd, 0.9);
  // A handle-only person sends only the name it has.
  const none = await run("sixtyfour", handleOnly, "phone", [
    sixtyfour("phone", { name: "Synthetic Person" }, { body: { phone: "" } }),
  ]);
  assert.equal(none.outcome.status, "not_found");
  const failed = await run("sixtyfour", linked, "phone", [
    sixtyfour("phone", fullLead, { status: 500, body: { detail: "agent" } }),
  ]);
  assert.equal(failed.outcome.status, "error");
});

test("every adapter sends a LinkedIn URL percent-encoded, while the stored form stays decoded", async () => {
  const stored = personSchema.parse({
    ...linked,
    linkedinUrl: "https://www.linkedin.com/in/J%C3%B6rg-Synthetic/",
  });
  // The stored form, used for dedupe and identity, is unchanged.
  assert.equal(
    stored.linkedinUrl,
    "https://www.linkedin.com/in/jörg-synthetic"
  );
  const encoded = "https://www.linkedin.com/in/j%C3%B6rg-synthetic";
  for (const [providerId, kind] of [
    ["renidly", "email"],
    ["renidly", "phone"],
    ["context", "email"],
    ["clay", "email"],
    ["clay", "phone"],
    ["apollo", "email"],
    ["apollo", "phone"],
    ["crustdata", "phone"],
    ["sixtyfour", "email"],
  ] as const) {
    const sent: string[] = [];
    const transport: Transport = async (request) => {
      sent.push(JSON.stringify([request.url, request.query, request.body]));
      return {
        step: request.step,
        request: { method: request.method, url: request.url },
        response: { status: 500, body: { message: "down" }, headers: {} },
        latencyMs: 1,
      };
    };
    await liveLookup({
      transport,
      balances: async (request) => ({
        step: request.step,
        request: { method: request.method, url: request.url },
        response: { status: 200, body: { balance: 1 }, headers: {} },
        latencyMs: 1,
      }),
      secrets: SECRETS,
      clock: fakeClock().clock,
      contextMode: "ultra",
      clay: CLAY,
    })(providerById(providerId), stored, kind);
    const label = `${providerId} ${kind}`;
    assert.ok(sent.length > 0, label);
    assert.ok(
      sent.some((text) => text.includes(encoded)),
      label
    );
    assert.ok(
      sent.every((text) => !text.includes("jörg")),
      label
    );
  }
});

test("lookupOrSkip keeps ineligible people away from the live adapters", async () => {
  const saved = replay([]);
  const outcome = await lookupOrSkip(
    liveLookup({
      transport: saved.transport,
      balances: NO_BALANCES,
      secrets: SECRETS,
      clock: fakeClock().clock,
      contextMode: "ultra",
      clay: CLAY,
    }),
    providerById("crustdata"),
    named,
    "email"
  );
  saved.done();
  assert.equal(outcome.status, "not_applicable");
  await assert.rejects(
    liveLookup({
      transport: saved.transport,
      balances: NO_BALANCES,
      secrets: SECRETS,
      clock: fakeClock().clock,
      contextMode: "ultra",
      clay: CLAY,
    })({ ...providerById("apollo"), id: "unknown" }, linked, "email"),
    /No live adapter/
  );
});
