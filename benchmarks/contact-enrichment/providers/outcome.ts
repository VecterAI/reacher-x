import { z } from "zod";
import type { Exchange, HttpRequest, Transport } from "../../core/calls/http";
import type { Clock } from "../../core/execution/workspaceRun";
import { sendTreg, type TregCall } from "../../people-search/tools/treg/treg";
import type { ContactKind, LookupOutcome, Person } from "../setup/schema";

/**
 * What every live contact adapter shares (#171): requests that are recorded
 * for the outcome's latency and cost, and provider trouble turned into an
 * outcome instead of an exception. Only setup mistakes throw. Messages here
 * never carry a contact value.
 */

export type LiveLookupDeps = Readonly<{
  // Every provider exchange goes through it (the CLI records them privately).
  transport: Transport;
  // Balance reads only, never recorded: a balance answer can name the key's
  // owner, so only the number is kept.
  balances: Transport;
  secrets: Readonly<Record<string, string>>;
  clock: Clock;
  // A stop request ends a poll wait (an Apollo reveal, a Clay run); the
  // lookup then throws and its unit is held for review, since it may be billed.
  signal?: AbortSignal;
  contextMode: "ultra" | "fast";
  // Clay runs only through Routines set up in the Clay app; null leaves
  // Clay out (a Clay lookup then throws a config error). A kind the
  // approval does not run for Clay may have no routine. `creditsPerRun` is
  // Clay's estimate per run of each routine, at the frozen prices.
  clay: Readonly<{
    emailRoutineId?: string;
    phoneRoutineId?: string;
    creditsPerRun: Readonly<Record<ContactKind, number>>;
  }> | null;
}>;

export type Contact = LookupOutcome["contacts"][number];

/** Ends a lookup early with this status; the reason is for review only. */
export class LookupStop extends Error {
  constructor(
    readonly status: "error" | "timeout" | "not_found",
    message: string
  ) {
    super(message);
  }
}

/**
 * The provider refused the lookup's first request before doing any work
 * (rate limit, capacity, spend cap): nothing was looked up or billed. The
 * lookup is not an outcome; the stage stops and runs it again later.
 */
export class NotSent extends Error {
  constructor(
    readonly step: string,
    readonly httpStatus: number
  ) {
    super(`${step} was refused before it was sent (HTTP ${httpStatus}).`);
  }
}

// Answers that Treg, Renidly and Context.dev document as refused unsent and
// unbilled: payment or spend cap (402), timeout before work (408), rate
// limit (429) and no capacity (503).
const NOT_SENT_STATUSES = new Set([402, 408, 429, 503]);

/** Throws NotSent for a documented unsent refusal. */
export function assertSent(exchange: Exchange) {
  if (NOT_SENT_STATUSES.has(exchange.response.status))
    throw new NotSent(exchange.step, exchange.response.status);
}

// The longest wait between polls after refusals without a Retry-After.
const MAX_BACKOFF_MS = 60_000;

/**
 * The wait before polling again after a refused poll (one of the statuses
 * above, on a poll of work already started): the provider's Retry-After in
 * seconds when it gives one, else twice the last wait, at most a minute.
 * Null when the poll was not refused.
 */
export function refusedPollWaitMs(
  exchange: Exchange,
  lastWaitMs: number
): number | null {
  if (!NOT_SENT_STATUSES.has(exchange.response.status)) return null;
  const retryAfter = responseHeader(exchange, "retry-after")?.trim();
  if (retryAfter && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  return Math.min(lastWaitMs * 2, MAX_BACKOFF_MS);
}

/**
 * Sleeps before a poll, never past the poll's maximum wait; throws a timeout
 * once that wait is used up.
 */
export async function waitToPoll(
  clock: Clock,
  args: Readonly<{
    since: number;
    waitMs: number;
    maxWaitMs: number;
    timeout: string;
    signal?: AbortSignal;
  }>
) {
  args.signal?.throwIfAborted();
  const waited = clock.now() - args.since;
  if (waited >= args.maxWaitMs) throw new LookupStop("timeout", args.timeout);
  await clock.sleep(
    Math.min(args.waitMs, args.maxWaitMs - waited),
    args.signal
  );
}

/**
 * A LinkedIn URL as sent to a provider, with its slug percent-encoded. The
 * stored form keeps the slug decoded (`/in/jörg`), the one form used for
 * dedupe and identity and part of the dataset's hash; providers get a valid
 * URI (`/in/j%C3%B6rg`), which Clay requires.
 */
export function linkedInUrlToSend(url: string) {
  const slug = /^https:\/\/www\.linkedin\.com\/in\/([^/?#\s]+)$/.exec(url)?.[1];
  return slug === undefined
    ? url
    : `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
}

/** A required key; a setup error naming the variable, never its value. */
export function requireSecret(
  secrets: Readonly<Record<string, string>>,
  name: string
): string {
  const value = secrets[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

// fetch rejects with these when its signal aborts or times out.
const isTimeout = (error: unknown) =>
  error instanceof Error &&
  (error.name === "AbortError" || error.name === "TimeoutError");

/** A fetch timeout, abort or network failure (fetch's TypeError). */
export const isFetchFailure = (error: unknown) =>
  isTimeout(error) || error instanceof TypeError;

export type LookupContext = Readonly<{
  deps: LiveLookupDeps;
  person: Person;
  kind: ContactKind;
  /**
   * One request; a timeout or network failure ends the lookup. A refusal of
   * the first request throws NotSent; later ones are returned as answers.
   */
  send(request: HttpRequest): Promise<Exchange>;
  /** One Treg call through `send`. */
  treg(call: TregCall): Promise<Exchange>;
  /** Runs work that is not part of the lookup's latency (a balance read). */
  untimed<T>(task: () => Promise<T>): Promise<T>;
  /** Credits the provider reported; null when it did not. */
  setCredits(credits: number | null): void;
}>;

export type LookupResult = Readonly<{
  contacts: readonly Contact[];
  // Overrides the default status for these contacts (found or not_found).
  status?: LookupOutcome["status"];
  // The settled cash cost, when the provider reports it apart from Treg's
  // per-call header (which, for an asynchronous call, is only a reservation).
  costUsd?: number | null;
}>;

/**
 * Runs one adapter's work and builds its outcome. `billing` says where the
 * cost comes from: Treg's cost header (cash) or the provider's credits.
 */
export async function runLookup(
  deps: LiveLookupDeps,
  args: Readonly<{
    providerId: string;
    person: Person;
    kind: ContactKind;
    billing: "treg" | "credits";
  }>,
  work: (context: LookupContext) => Promise<LookupResult>
): Promise<LookupOutcome> {
  const exchanges: Exchange[] = [];
  // Latency is the lookup's whole wait by the clock, polls and the sleeps
  // between them included, less untimed work (Clay's balance reads).
  const startedAt = deps.clock.now();
  let untimedMs = 0;
  let credits: number | null = null;
  // Only the first request can be refused unsent. Once one got through (a
  // started run, a submitted reveal) the lookup may be billed, so a later
  // refusal is returned for the adapter to handle (a poll waits and asks
  // again); a rerun would pay for the started work twice.
  let accepted = false;
  const send = async (request: HttpRequest) => {
    try {
      const exchange = await deps.transport(request);
      exchanges.push(exchange);
      if (!accepted) assertSent(exchange);
      accepted = true;
      return exchange;
    } catch (error) {
      if (isTimeout(error))
        throw new LookupStop("timeout", `${request.step} timed out.`);
      // fetch reports a network failure as a TypeError; anything else
      // (a replay mismatch, a bug) is not provider trouble and propagates.
      if (error instanceof TypeError)
        throw new LookupStop("error", `${request.step} failed to connect.`);
      throw error;
    }
  };
  const context: LookupContext = {
    deps,
    person: args.person,
    kind: args.kind,
    send,
    treg: async (call) =>
      (await sendTreg({ transport: send, secrets: deps.secrets }, call))
        .exchange,
    untimed: async (task) => {
      const before = deps.clock.now();
      try {
        return await task();
      } finally {
        untimedMs += deps.clock.now() - before;
      }
    },
    setCredits: (value) => {
      credits = value;
    },
  };

  let status: LookupOutcome["status"];
  let contacts: readonly Contact[] = [];
  let settledUsd: number | null | undefined;
  try {
    const result = await work(context);
    contacts = result.contacts;
    settledUsd = result.costUsd;
    status = result.status ?? (contacts.length ? "found" : "not_found");
  } catch (error) {
    if (!(error instanceof LookupStop)) throw error;
    status = error.status;
  }

  // Summed in whole micro-dollars, so no rounding error builds up.
  const costs = exchanges
    .map((exchange) => responseHeader(exchange, "x-treg-cost-micro"))
    .filter(
      (micro): micro is string => micro !== undefined && /^\d+$/.test(micro)
    )
    .map(Number);
  return {
    providerId: args.providerId,
    personId: args.person.id,
    kind: args.kind,
    status,
    contacts: status === "found" ? dedupe(contacts) : [],
    latencyMs: Math.max(0, deps.clock.now() - startedAt - untimedMs),
    // Treg reports cash per call; a lookup without any report stays unpriced.
    costUsd:
      args.billing !== "treg"
        ? null
        : settledUsd !== undefined && settledUsd !== null
          ? settledUsd
          : costs.length
            ? costs.reduce((sum, micro) => sum + micro, 0) / 1_000_000
            : null,
    credits: args.billing === "credits" ? credits : null,
  };
}

const dedupe = (contacts: readonly Contact[]) => {
  const seen = new Set<string>();
  return contacts.filter((contact) => {
    if (seen.has(contact.value)) return false;
    seen.add(contact.value);
    return true;
  });
};

/** For an adapter asked about a person it cannot take: nothing is sent. */
export const notApplicable = (
  providerId: string,
  person: Person,
  kind: ContactKind
): LookupOutcome => ({
  providerId,
  personId: person.id,
  kind,
  status: "not_applicable",
  contacts: [],
  latencyMs: 0,
  costUsd: 0,
  credits: 0,
});

/** The body of a 2xx answer; anything else ends the lookup as an error. */
export function okBody(exchange: Exchange): unknown {
  const { status, body } = exchange.response;
  if (status < 200 || status >= 300)
    throw new LookupStop("error", `${exchange.step} returned HTTP ${status}.`);
  return body;
}

/** A response header, case-insensitive. */
export const responseHeader = (exchange: Exchange, name: string) =>
  Object.entries(exchange.response.headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase()
  )?.[1];

const loose = z.record(z.string(), z.unknown());
export const asRecord = (value: unknown) => loose.catch({}).parse(value);
export const asList = (value: unknown) =>
  z.array(z.unknown()).catch([]).parse(value);
/** An object body, or an error when the body cannot be read as one. */
export function recordBody(exchange: Exchange, body: unknown) {
  const parsed = loose.safeParse(body);
  if (!parsed.success)
    throw new LookupStop(
      "error",
      `${exchange.step} returned an unreadable body.`
    );
  return parsed.data;
}

/** Trimmed non-empty text, or null. */
export function value(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

/** A non-negative number from a number or numeric string, or null. */
export function amount(raw: unknown): number | null {
  const number =
    typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? number
    : null;
}

/** A contact, or null when there is no value. */
export const contact = (
  raw: unknown,
  providerType: unknown = null
): Contact | null => {
  const text = value(raw);
  return text ? { value: text, providerType: value(providerType) } : null;
};

export const contacts = (items: readonly (Contact | null)[]): Contact[] =>
  items.filter((item): item is Contact => item !== null);
