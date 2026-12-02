import { tregOutput } from "../../../people-search/tools/treg/treg";
import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import {
  amount,
  asList,
  asRecord,
  contact,
  contacts,
  linkedInUrlToSend,
  LookupStop,
  notApplicable,
  okBody,
  recordBody,
  refusedPollWaitMs,
  requireSecret,
  runLookup,
  value,
  waitToPoll,
  type LiveLookupDeps,
  type LookupContext,
} from "../outcome";

/**
 * Apollo through Treg. Email: People Enrichment, whose person email is the
 * only one used (never the organization's). Phone: a phone reveal that
 * answers later, polled until it settles. Every parameter rides in the
 * query string; there is no body. https://docs.apollo.io/reference/people-enrichment
 */
export const APOLLO_POLL_MS = 10_000;
// Reveals can take well over 10 minutes (the smoke run's late ones all
// arrived after it); polls are free, so the wait only costs time.
export const APOLLO_MAX_WAIT_MS = 1_800_000;
// Treg's catalog rate for one Apollo credit (27 Nov 2026).
const APOLLO_USD_PER_CREDIT = 0.026;
// Apollo's placeholder for an email the plan cannot unlock.
const LOCKED = /^email_not_unlocked@/i;
// A result still being worked on, rather than settled.
const IN_PROGRESS = new Set(["pending", "in_progress", "processing"]);

/** The strongest identifier we hold: the LinkedIn URL, else name + domain. */
function identify(person: Person, kind: ContactKind): Record<string, string> {
  if (person.linkedinUrl)
    return { linkedin_url: linkedInUrlToSend(person.linkedinUrl) };
  return kind === "email"
    ? {
        first_name: person.firstName!,
        last_name: person.lastName!,
        domain: person.companyDomain!,
      }
    : { name: person.fullName, domain: person.companyDomain! };
}

export async function apolloLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  requireSecret(deps.secrets, "TREG_TOKEN");
  const byName =
    person.firstName !== null &&
    person.lastName !== null &&
    person.companyDomain !== null;
  if (!person.linkedinUrl && !byName)
    return notApplicable("apollo", person, kind);
  return runLookup(
    deps,
    { providerId: "apollo", person, kind, billing: "treg" },
    (context) => (kind === "email" ? findEmail(context) : findPhone(context))
  );
}

// A no-match is a person stub at match_confidence none.
const isStub = (body: Record<string, unknown>, person: unknown) =>
  [body.match_confidence, asRecord(person).match_confidence].includes("none");

async function findEmail(context: LookupContext) {
  const { person } = context;
  const exchange = await context.treg({
    step: "apollo:email",
    endpoint: "apollo.people.enrich",
    query: {
      ...identify(person, "email"),
      ...(person.company ? { organization_name: person.company } : {}),
    },
  });
  const body = tregOutput(recordBody(exchange, okBody(exchange)));
  const found = asRecord(body.person);
  const email = value(found.email);
  if (isStub(body, body.person) || !email || LOCKED.test(email))
    return { contacts: [] };
  return { contacts: contacts([contact(email, found.email_status)]) };
}

async function findPhone(context: LookupContext) {
  const { person, deps } = context;
  const submitted = await context.treg({
    step: "apollo:phone",
    endpoint: "apollo.people.phone.find",
    query: {
      reveal_phone_number: "true",
      poll_only: "true",
      ...identify(person, "phone"),
    },
  });
  const body = tregOutput(recordBody(submitted, okBody(submitted)));
  const requestId = value(body.request_id_str);
  // No phone job started: nothing to reveal.
  if (isStub(body, body.person) || !requestId) return { contacts: [] };

  const since = deps.clock.now();
  let wait = APOLLO_POLL_MS;
  for (let poll = 1; ; poll += 1) {
    await waitToPoll(deps.clock, {
      since,
      waitMs: wait,
      maxWaitMs: APOLLO_MAX_WAIT_MS,
      timeout: "The Apollo phone reveal did not settle.",
      signal: deps.signal,
    });
    const exchange = await context.treg({
      step: `apollo:phone:result#${poll}`,
      endpoint: "apollo.people.phone.result",
      method: "GET",
      query: { request_id: requestId },
    });
    // The reveal is submitted and billed: a refused poll is asked again later.
    const refused = refusedPollWaitMs(exchange, wait);
    wait = refused ?? APOLLO_POLL_MS;
    if (refused !== null) continue;
    const answer = tregOutput(exchange.response.body);
    if (
      exchange.response.status === 404 &&
      answer.error_code === "result_pending"
    )
      continue;
    const result = asRecord(
      tregOutput(recordBody(exchange, okBody(exchange))).webhook_result
    );
    if (typeof result.status === "string" && IN_PROGRESS.has(result.status))
      continue;
    if (result.status !== "success")
      throw new LookupStop("error", "The Apollo phone reveal did not succeed.");
    // A company's head-office line is not the person's own number.
    const numbers = asList(result.people)
      .flatMap((item) => asList(asRecord(item).phone_numbers).map(asRecord))
      .filter((number) => number.type_cd !== "work_hq");
    const credits = amount(result.credits_consumed);
    // Mobiles first; the provider's order otherwise (a stable sort).
    const ranked = [...numbers].sort(
      (a, b) => Number(b.type_cd === "mobile") - Number(a.type_cd === "mobile")
    );
    return {
      contacts: contacts(
        ranked.map((number) => contact(number.sanitized_number, number.type_cd))
      ),
      // Settled from Apollo's own credits; Treg's header on the submission is
      // only the reserved amount.
      costUsd: credits === null ? undefined : credits * APOLLO_USD_PER_CREDIT,
    };
  }
}
