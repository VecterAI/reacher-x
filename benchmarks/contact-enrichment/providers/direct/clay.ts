import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import {
  amount,
  asList,
  asRecord,
  contact,
  contacts,
  isFetchFailure,
  linkedInUrlToSend,
  LookupStop,
  okBody,
  recordBody,
  refusedPollWaitMs,
  requireSecret,
  runLookup,
  waitToPoll,
  type LiveLookupDeps,
  type LookupContext,
} from "../outcome";

/**
 * Clay's managed Work Email and Mobile Phone Number functions, run as
 * routines with our own key. Every workspace has them already; their IDs
 * differ per workspace and come from `clay routines list`. A run is started,
 * then polled; its credits are the balance read before less the balance read
 * after, so Clay lookups must not run alongside each other. Balance reads are
 * not recorded.
 * https://developers.clay.com/routines/clay-managed-functions
 */
const BASE = "https://api.clay.com/public/v0";
const KEY = "CLAY_API_KEY";
export const CLAY_POLL_MS = 5_000;
export const CLAY_MAX_WAIT_MS = 300_000;

// The output field of each managed routine (`clay functions get`).
const OUTPUT_FIELD: Readonly<Record<ContactKind, string>> = {
  email: "Work Email",
  phone: "Mobile Phone",
};

/** A string field, or the first string of an array field. */
function firstString(raw: unknown): unknown {
  return Array.isArray(raw)
    ? raw.find((item) => typeof item === "string" && item.trim())
    : raw;
}

/**
 * The managed routine's inputs, without the ones we do not hold. Work Email
 * needs the full name, company name and domain; Mobile Phone Number needs
 * the profile URL, full name and company name (`clay routines get`). A
 * person with a domain but no company name (most found on X) gets the domain
 * as the company name for Work Email, so Clay is not left with a handful of
 * people; the report says so.
 */
export function clayInputs(person: Person, kind: ContactKind) {
  const profile = person.linkedinUrl && linkedInUrlToSend(person.linkedinUrl);
  const inputs =
    kind === "email"
      ? {
          "Full Name": person.fullName,
          "Company Name": person.company ?? person.companyDomain,
          "Company Domain": person.companyDomain,
          "Social Profile URL": profile,
        }
      : {
          "Social Profile URL": profile,
          "Full Name": person.fullName,
          "Company Name": person.company,
          "Company Domain": person.companyDomain,
        };
  return Object.fromEntries(
    Object.entries(inputs).filter(([, field]) => field !== null)
  );
}

export async function clayLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  const clay = deps.clay;
  if (!clay)
    throw new Error(
      "Clay routines are not configured: set the email and phone routine IDs."
    );
  const routineId =
    kind === "email" ? clay.emailRoutineId : clay.phoneRoutineId;
  if (!routineId)
    throw new Error(`Clay has no ${kind} routine: set its routine ID.`);
  const auth = { "clay-api-key": requireSecret(deps.secrets, KEY) };

  return runLookup(
    deps,
    { providerId: "clay", person, kind, billing: "credits" },
    async (context) => {
      // Read through the unrecorded transport: Clay's answer also names the
      // key's owner (a user ID, name and email). Only the number is kept.
      // Not timed: a balance read is not part of the lookup.
      const balance = async (step: string) => {
        try {
          const { response } = await context.untimed(() =>
            deps.balances({
              step,
              method: "GET",
              url: `${BASE}/credits/balance`,
              secretHeaders: auth,
            })
          );
          // A refused or failed read leaves the credits unknown, never the
          // lookup failed or its finished result lost.
          if (response.status < 200 || response.status >= 300) return null;
          return amount(asRecord(response.body).balance);
        } catch (error) {
          if (isFetchFailure(error)) return null;
          throw error;
        }
      };
      const before = await balance(`clay:${kind}:balance#before`);
      const run = { settled: false };
      try {
        return await runRoutine(context, routineId, auth, run);
      } finally {
        const after = await balance(`clay:${kind}:balance#after`);
        const spent = before === null || after === null ? null : before - after;
        // A negative difference means credits were added mid-run: unknown.
        const measured = spent !== null && spent >= 0 ? spent : null;
        // A run not seen to finish (a timeout, an error mid-run) may still be
        // charging after the closing balance read, so it is charged at least
        // Clay's estimate for the routine. That keeps the stage's metered
        // limit conservative; unknown credits are charged that estimate
        // anyway.
        context.setCredits(
          measured === null || run.settled
            ? measured
            : Math.max(measured, clay.creditsPerRun[kind])
        );
      }
    }
  );
}

/**
 * Starts the run and polls it. `run.settled` is set once nothing more can be
 * charged: the start was refused (a 4xx answer) or the run is complete.
 */
async function runRoutine(
  context: LookupContext,
  routineId: string,
  auth: Readonly<Record<string, string>>,
  run: { settled: boolean }
) {
  const { person, kind, deps } = context;
  const started = await context.send({
    step: `clay:${kind}:run`,
    method: "POST",
    // A managed routine's ID keeps its colon, as Clay writes it
    // (`/routines/function:t_abc123/run`); each part is encoded.
    url: `${BASE}/routines/${routineId.split(":").map(encodeURIComponent).join(":")}/run`,
    body: { items: [{ id: person.id, inputs: clayInputs(person, kind) }] },
    secretHeaders: auth,
  });
  const startStatus = started.response.status;
  if (startStatus >= 400 && startStatus < 500) run.settled = true;
  const runId = asRecord(recordBody(started, okBody(started))).routine_run_id;
  if (typeof runId !== "string" || !runId)
    throw new LookupStop("error", "Clay returned no routine run ID.");

  const since = deps.clock.now();
  let wait = CLAY_POLL_MS;
  for (let poll = 1; ; poll += 1) {
    await waitToPoll(deps.clock, {
      since,
      waitMs: wait,
      maxWaitMs: CLAY_MAX_WAIT_MS,
      timeout: "The Clay run did not finish in time.",
      signal: deps.signal,
    });
    const exchange = await context.send({
      step: `clay:${kind}:results#${poll}`,
      method: "GET",
      url: `${BASE}/routines/run/${encodeURIComponent(runId)}/results`,
      secretHeaders: auth,
    });
    // The run is started and billed: a refused poll is asked again later.
    const refused = refusedPollWaitMs(exchange, wait);
    wait = refused ?? CLAY_POLL_MS;
    if (refused !== null) continue;
    if (exchange.response.status === 202) continue;
    const body = recordBody(exchange, okBody(exchange));
    if (body.status !== "complete")
      throw new LookupStop("error", "The Clay run answered an unknown status.");
    run.settled = true;
    const item = asList(body.data)
      .map(asRecord)
      .find((row) => row.id === person.id);
    if (!item) throw new LookupStop("error", "The Clay run lost the item.");
    if (item.status !== "complete")
      throw new LookupStop("error", "The Clay routine failed for the item.");
    const result = asRecord(item.result);
    return {
      contacts: contacts([
        contact(firstString(result[OUTPUT_FIELD[kind]])),
      ]).slice(0, 1),
    };
  }
}
