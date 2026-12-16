import { CONTENDER_CATALOG } from "../catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildDiscoveryPrompt,
  buildJsonSchema10,
  countDiscoveredProfiles,
  depthFromStructuredRecord,
  errorOutcome,
  extractProfilesAndUrls,
  firstNonEmptyText,
  isTimeoutTransportError,
  parseRetryAfterMs,
  remainingMs,
  requireSecret,
  secretPool,
  sleepWithSignal,
  timeoutWithin,
  throwIfStopped,
  type CrossPlatformAdapter,
  type LookupContext,
} from "../outcome";
import type { CrossPlatformSeed, LookupOutcome } from "../../setup/schema";

const AGENT_URL = "https://api.firecrawl.dev/v2/agent";
const SEARCH_URL = "https://api.firecrawl.dev/v2/search";
const USAGE_URL = "https://api.firecrawl.dev/v2/team/credit-usage";
// A search of 10 web results costs about 2 credits.
const SEARCH_RESERVE_CREDITS = 2;

// Several Firecrawl keys can share the work (FIRECRAWL_API_KEY, then
// FIRECRAWL_API_KEY_2 ...). Each key's balance is read once (free GET
// /v2/team/credit-usage). A lookup reserves its worst case (the agent
// maxCredits cap) on the first key that can cover it, and gives back what the
// job did not use once it ends. A key that answers 402 is skipped. Firecrawl
// often omits creditsUsed, so a finished job may keep its whole reservation:
// before reporting every key empty, the real balances are read again (minus
// what in-flight lookups still hold).
type KeyState = {
  remaining: Promise<number | null>;
  inFlight: number;
  refused: boolean;
};
const keyStates = new Map<string, KeyState>();

export function clearFirecrawlKeyState(): void {
  keyStates.clear();
}

type Lease = { key: string; reserved: number; started: boolean };

async function readKeyBalance(
  apiKey: string,
  context: LookupContext
): Promise<number | null> {
  try {
    const exchange = await context.transport({
      step: "firecrawl.usage",
      method: "GET",
      url: USAGE_URL,
      secretHeaders: { authorization: `Bearer ${apiKey}` },
      timeoutMs: 15_000,
    });
    if (exchange.response.status !== 200) return null;
    const data = asRecord(asRecord(exchange.response.body)?.data);
    return asFiniteNumber(data?.remainingCredits);
  } catch {
    return null;
  }
}

/** Reserves `need` credits on the first key that can cover them. */
async function claimKey(
  keys: readonly string[],
  need: number,
  context: LookupContext
): Promise<Lease | null> {
  const lease = await claimFromTracked(keys, need, context);
  if (lease) return lease;
  // The tracked balances can undercount; read the real ones once and retry.
  for (const key of keys) {
    const state = keyStates.get(key);
    if (!state || state.refused) continue;
    const held = () => state.inFlight;
    state.remaining = readKeyBalance(key, context).then((real) =>
      real === null ? 0 : Math.max(0, real - held())
    );
  }
  return claimFromTracked(keys, need, context);
}

async function claimFromTracked(
  keys: readonly string[],
  need: number,
  context: LookupContext
): Promise<Lease | null> {
  for (const key of keys) {
    let state = keyStates.get(key);
    if (!state) {
      state = {
        remaining: readKeyBalance(key, context),
        inFlight: 0,
        refused: false,
      };
      keyStates.set(key, state);
    }
    if (state.refused) continue;
    // Chained so concurrent claims on one key never read the same balance.
    const step = state.remaining.then((left) => ({
      left,
      took: left !== null && left >= need,
    }));
    state.remaining = step.then(({ left, took }) =>
      took && left !== null ? left - need : left
    );
    const { left, took } = await step;
    // An unreadable balance is tried; a 402 then marks the key empty.
    if (left === null) return { key, reserved: 0, started: false };
    if (took) {
      state.inFlight += need;
      return { key, reserved: need, started: false };
    }
  }
  return null;
}

function markKeyEmpty(key: string): void {
  const state = keyStates.get(key);
  if (!state) return;
  state.remaining = Promise.resolve(0);
  state.refused = true;
}

/** Gives back the part of a reservation the lookup did not spend. */
function settleLease(lease: Lease | null, used: number | null | undefined) {
  if (!lease || lease.reserved === 0) return;
  const state = keyStates.get(lease.key);
  if (!state) return;
  state.inFlight = Math.max(0, state.inFlight - lease.reserved);
  const spent = used ?? (lease.started ? lease.reserved : 0);
  const refund = lease.reserved - Math.min(spent, lease.reserved);
  if (refund <= 0) return;
  state.remaining = state.remaining.then((left) =>
    left === null ? null : left + refund
  );
}

function exhaustedOutcome(
  keyCount: number,
  startedAt: number,
  endpointsCalled: string[],
  httpStatus?: number
): LookupOutcome {
  return errorOutcome(
    "error",
    `Firecrawl credits exhausted on all ${keyCount} keys.`,
    {
      durationMs: Date.now() - startedAt,
      credits: 0,
      endpointsCalled,
      ...(httpStatus === undefined ? {} : { httpStatus }),
    }
  );
}

function parseAgentData(rawData: unknown): Record<string, unknown> | null {
  if (typeof rawData === "string") {
    try {
      return asRecord(JSON.parse(rawData));
    } catch {
      return null;
    }
  }
  return asRecord(rawData);
}

async function runFirecrawlSearch(
  seed: CrossPlatformSeed,
  keys: readonly string[],
  context: LookupContext,
  startedAt: number
): Promise<LookupOutcome> {
  const endpointsCalled = ["POST /v2/search"];
  throwIfStopped(context.signal);
  let lease = await claimKey(keys, SEARCH_RESERVE_CREDITS, context);
  let outcome: LookupOutcome | null = null;
  try {
    outcome = await searchOnce();
    return outcome;
  } finally {
    settleLease(lease, outcome?.credits);
  }

  async function searchOnce(): Promise<LookupOutcome> {
    for (;;) {
      if (!lease)
        return exhaustedOutcome(keys.length, startedAt, endpointsCalled);
      const apiKey = lease.key;
      let exchange;
      try {
        exchange = await context.transport({
          step: "firecrawl.search",
          method: "POST",
          url: SEARCH_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          body: {
            query: seed.seedValue,
            sources: ["web"],
            limit: 10,
          },
          timeoutMs: 60_000,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Firecrawl search timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const status = exchange.response.status;
      const body = asRecord(exchange.response.body);
      if (status === 402) {
        // Nothing is charged on 402; move to the next key with credit.
        markKeyEmpty(lease.key);
        lease = await claimKey(keys, SEARCH_RESERVE_CREDITS, context);
        if (lease) continue;
        return exhaustedOutcome(
          keys.length,
          startedAt,
          endpointsCalled,
          status
        );
      }
      lease.started = true;
      if (status < 200 || status >= 300 || !body) {
        return errorOutcome(
          "error",
          asString(body?.error ?? body?.message) ??
            `Firecrawl returned HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const data = asRecord(body.data);
      const webRows = Array.isArray(data?.web)
        ? data.web
        : Array.isArray(body.web)
          ? body.web
          : [];
      const urls: string[] = [];
      for (const row of webRows) {
        const rec = asRecord(row);
        const u = rec ? asString(rec.url) : null;
        if (u) urls.push(u);
      }
      const { profiles, rawUrlsFound } = extractProfilesAndUrls(
        null,
        seed.kind,
        urls
      );
      const credits = asFiniteNumber(body.creditsUsed) ?? 2;
      return {
        status: countDiscoveredProfiles(profiles) > 0 ? "found" : "not_found",
        discoveredName: null,
        profiles,
        rawUrlsFound,
        depth: null,
        durationMs: Date.now() - startedAt,
        credits,
        costUsd: null,
        servedBy: null,
        endpointsCalled,
        httpStatus: status,
        errorMessage: null,
      };
    }
  }
}

export const firecrawlAdapter: CrossPlatformAdapter = {
  id: "firecrawl",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const keys = secretPool(
      context.secrets,
      CONTENDER_CATALOG.firecrawl.envVar
    );
    if (keys.length === 0) {
      requireSecret(
        context.secrets,
        CONTENDER_CATALOG.firecrawl.envVar,
        CONTENDER_CATALOG.firecrawl.displayName
      );
    }
    const startedAt = Date.now();

    if (context.config.firecrawlMode === "search") {
      return runFirecrawlSearch(seed, keys, context, startedAt);
    }

    throwIfStopped(context.signal);
    const lease = await claimKey(
      keys,
      context.config.firecrawlMaxCredits,
      context
    );
    if (!lease) {
      return exhaustedOutcome(keys.length, startedAt, ["POST /v2/agent"]);
    }
    let outcome: LookupOutcome | null = null;
    try {
      outcome = await runFirecrawlAgent(seed, keys, lease, context, startedAt);
      return outcome;
    } finally {
      settleLease(lease, outcome?.credits);
    }
  },
};

async function runFirecrawlAgent(
  seed: CrossPlatformSeed,
  keys: readonly string[],
  lease: Lease,
  context: LookupContext,
  startedAt: number
): Promise<LookupOutcome> {
  const sleep = context.sleep ?? sleepWithSignal;
  const endpointsCalled = ["POST /v2/agent"];
  let jobId: string | null = null;
  let apiKey = lease.key;

  for (let attempt = 0; attempt < 4; attempt++) {
    throwIfStopped(context.signal);
    let exchange;
    try {
      exchange = await context.transport({
        step: "firecrawl.agent.create",
        method: "POST",
        url: AGENT_URL,
        headers: { "content-type": "application/json" },
        secretHeaders: { authorization: `Bearer ${apiKey}` },
        body: {
          prompt: buildDiscoveryPrompt(seed),
          schema: buildJsonSchema10(seed.kind),
          maxCredits: context.config.firecrawlMaxCredits,
        },
        timeoutMs: 30_000,
      });
    } catch (error) {
      if (isTimeoutTransportError(error)) {
        return errorOutcome("timeout", "Firecrawl agent create timed out.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
        });
      }
      throw error;
    }

    const status = exchange.response.status;
    const body = asRecord(exchange.response.body);
    if (status === 401 || status === 403) {
      return errorOutcome("error", "Firecrawl authentication failed.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
        httpStatus: status,
      });
    }
    if (status === 402) {
      // Nothing is charged on 402; give back this key's reservation, mark
      // it empty and move the lookup to the next key that can cover it.
      settleLease(lease, 0);
      markKeyEmpty(apiKey);
      const next = await claimKey(
        keys,
        context.config.firecrawlMaxCredits,
        context
      );
      if (!next) {
        lease.reserved = 0;
        return exhaustedOutcome(
          keys.length,
          startedAt,
          endpointsCalled,
          status
        );
      }
      Object.assign(lease, next);
      apiKey = next.key;
      attempt -= 1;
      continue;
    }
    if ((status === 429 || status === 502 || status === 503) && attempt < 3) {
      await sleep(parseRetryAfterMs(exchange.response.headers), context.signal);
      continue;
    }
    if (status < 200 || status >= 300 || !body) {
      return errorOutcome(
        "error",
        asString(body?.error ?? body?.message) ??
          `Firecrawl returned HTTP ${status}.`,
        {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        }
      );
    }

    lease.started = true;
    jobId = asString(body.id);
    if (!jobId) {
      return errorOutcome("error", "Firecrawl omitted agent job id.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
        httpStatus: status,
      });
    }
    break;
  }

  if (!jobId) {
    return errorOutcome("error", "Firecrawl agent did not start.", {
      durationMs: Date.now() - startedAt,
      endpointsCalled,
    });
  }

  const pollUrl = `${AGENT_URL}/${encodeURIComponent(jobId)}`;
  endpointsCalled.push("GET /v2/agent/{id}");
  // One deadline: waits and each request are bounded by the time left.
  const deadline = startedAt + CONTENDER_CATALOG.firecrawl.pollTimeoutMs;

  while (Date.now() < deadline) {
    await sleep(Math.min(3_000, remainingMs(deadline)), context.signal);
    if (Date.now() >= deadline) break;
    let exchange;
    try {
      exchange = await context.transport({
        step: "firecrawl.agent.get",
        method: "GET",
        url: pollUrl,
        secretHeaders: { authorization: `Bearer ${apiKey}` },
        timeoutMs: timeoutWithin(deadline, 30_000),
      });
    } catch (error) {
      if (isTimeoutTransportError(error)) {
        return errorOutcome("timeout", "Firecrawl agent poll timed out.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
        });
      }
      throw error;
    }

    const status = exchange.response.status;
    if (status === 429 || status === 502 || status === 503) {
      await sleep(parseRetryAfterMs(exchange.response.headers), context.signal);
      continue;
    }
    const body = asRecord(exchange.response.body);
    if (status < 200 || status >= 300 || !body) {
      return errorOutcome(
        "error",
        `Firecrawl agent poll failed with HTTP ${status}.`,
        {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        }
      );
    }

    const jobStatus = asString(body.status)?.toLowerCase();
    if (
      jobStatus === "processing" ||
      jobStatus === "pending" ||
      jobStatus === "running"
    ) {
      continue;
    }

    const creditsUsed = asFiniteNumber(body.creditsUsed);
    const data = parseAgentData(body.data);

    if (jobStatus !== "completed" && !data) {
      return errorOutcome(
        "error",
        asString(body.error) ??
          `Firecrawl finished with status ${jobStatus ?? "unknown"}.`,
        {
          durationMs: Date.now() - startedAt,
          credits: creditsUsed,
          endpointsCalled,
          httpStatus: status,
        }
      );
    }

    if (!data) {
      return {
        status: "not_found",
        discoveredName: null,
        profiles: {},
        rawUrlsFound: [],
        depth: null,
        durationMs: Date.now() - startedAt,
        credits: creditsUsed,
        costUsd: null,
        servedBy: null,
        endpointsCalled,
        httpStatus: status,
        errorMessage: null,
      };
    }

    const discoveredName = firstNonEmptyText(
      asString(data.full_name),
      asString(data.company_name),
      asString(data.name)
    );
    const { profiles, rawUrlsFound } = extractProfilesAndUrls(data, seed.kind);
    const depth = depthFromStructuredRecord(seed.kind, data);
    const foundAny =
      countDiscoveredProfiles(profiles) > 0 || discoveredName !== null;

    return {
      status: foundAny ? "found" : "not_found",
      discoveredName,
      profiles,
      rawUrlsFound,
      depth,
      durationMs: Date.now() - startedAt,
      credits: creditsUsed,
      costUsd: null,
      servedBy: null,
      endpointsCalled,
      httpStatus: status,
      errorMessage: null,
    };
  }

  return errorOutcome("timeout", "Firecrawl agent exceeded polling deadline.", {
    durationMs: Date.now() - startedAt,
    endpointsCalled,
  });
}
