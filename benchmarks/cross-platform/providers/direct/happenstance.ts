import { CONTENDER_CATALOG } from "../catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildDiscoveryPrompt,
  buildPersonDepth,
  countDiscoveredProfiles,
  errorOutcome,
  extractProfilesAndUrls,
  firstNonEmptyText,
  isTimeoutTransportError,
  LookupStop,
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

const BASE_URL = "https://api.happenstance.ai/v1/research";
const USAGE_URL = "https://api.happenstance.ai/v1/usage";

// Several Happenstance keys can share the work (HAPPENSTANCE_API_KEY, then
// HAPPENSTANCE_API_KEY_2 ...). Each key's balance is read once (free GET
// /v1/usage), one credit is claimed per lookup, and a key that runs out or
// answers 402 is skipped. Failed lookups are not refunded, so the pool errs
// toward moving to the next key early.
type KeyState = { remaining: Promise<number | null> };
const keyStates = new Map<string, KeyState>();

export function clearHappenstanceKeyState(): void {
  keyStates.clear();
}

async function readKeyBalance(
  apiKey: string,
  context: LookupContext
): Promise<number | null> {
  try {
    const exchange = await context.transport({
      step: "happenstance.usage",
      method: "GET",
      url: USAGE_URL,
      secretHeaders: { authorization: `Bearer ${apiKey}` },
      timeoutMs: 15_000,
    });
    if (exchange.response.status !== 200) return null;
    return asFiniteNumber(asRecord(exchange.response.body)?.balance_credits);
  } catch {
    return null;
  }
}

/** Claims one credit from the first key with credit left; null if none. */
async function claimKey(
  keys: readonly string[],
  context: LookupContext
): Promise<string | null> {
  for (const key of keys) {
    let state = keyStates.get(key);
    if (!state) {
      state = { remaining: readKeyBalance(key, context) };
      keyStates.set(key, state);
    }
    // Chained so concurrent claims on one key never read the same balance.
    const step = state.remaining.then((left) => ({
      left,
      took: left !== null && left >= 1,
    }));
    state.remaining = step.then(({ left, took }) =>
      took && left !== null ? left - 1 : left
    );
    const { left, took } = await step;
    // An unreadable balance is tried; a 402 then marks the key empty.
    if (left === null || took) return key;
  }
  return null;
}

function markKeyEmpty(key: string): void {
  keyStates.set(key, { remaining: Promise.resolve(0) });
}

function formatEmployment(raw: unknown): {
  currentRole: string | null;
  summary: string | null;
} {
  if (!Array.isArray(raw)) return { currentRole: null, summary: null };
  const parts: string[] = [];
  let currentRole: string | null = null;
  // The first entry, when it carries no dates or flags at all, is taken as
  // current; an entry with an end date or is_current: false never is.
  let undatedFirst: string | null = null;
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const title = asString(rec.title ?? rec.role ?? rec.position);
    const company = asString(
      rec.company ?? rec.company_name ?? rec.organization
    );
    const label = [title, company].filter(Boolean).join(" at ");
    if (!label) continue;
    parts.push(label);
    const isCurrent =
      rec.is_current === true ||
      rec.current === true ||
      rec.end_date === null ||
      rec.end_year === null;
    if (!currentRole && isCurrent) currentRole = label;
    const hasEndEvidence =
      rec.is_current === false ||
      rec.current === false ||
      (rec.end_date !== undefined && rec.end_date !== null) ||
      (rec.end_year !== undefined && rec.end_year !== null);
    if (parts.length === 1 && !hasEndEvidence) undatedFirst = label;
  }
  if (!currentRole) currentRole = undatedFirst;
  return {
    currentRole,
    summary: parts.length > 0 ? parts.slice(0, 5).join("; ") : null,
  };
}

function formatEducation(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const parts: string[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const school = asString(rec.school ?? rec.institution ?? rec.university);
    const degree = asString(rec.degree ?? rec.field_of_study);
    const label = [degree, school].filter(Boolean).join(", ");
    if (label) parts.push(label);
  }
  return parts.length > 0 ? parts.slice(0, 3).join("; ") : null;
}

export const happenstanceAdapter: CrossPlatformAdapter = {
  id: "happenstance",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    if (seed.kind === "company") {
      throw new LookupStop("Happenstance does not support the company track.");
    }
    const keys = secretPool(
      context.secrets,
      CONTENDER_CATALOG.happenstance.envVar
    );
    if (keys.length === 0) {
      requireSecret(
        context.secrets,
        CONTENDER_CATALOG.happenstance.envVar,
        CONTENDER_CATALOG.happenstance.displayName
      );
    }
    const sleep = context.sleep ?? sleepWithSignal;
    // One deadline: waits and each poll are bounded by the time left.
    const deadline = Date.now() + CONTENDER_CATALOG.happenstance.pollTimeoutMs;
    const startedAt = Date.now();
    const endpointsCalled = ["POST /v1/research"];

    let researchId: string | null = null;
    throwIfStopped(context.signal);
    let apiKey = await claimKey(keys, context);
    if (!apiKey) {
      return errorOutcome(
        "error",
        `Happenstance credits exhausted on all ${keys.length} keys.`,
        { durationMs: Date.now() - startedAt, credits: 0, endpointsCalled }
      );
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      throwIfStopped(context.signal);
      let exchange;
      try {
        exchange = await context.transport({
          step: "happenstance.research.create",
          method: "POST",
          url: BASE_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          body: { description: buildDiscoveryPrompt(seed) },
          timeoutMs: 30_000,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome(
            "timeout",
            "Happenstance create request timed out.",
            {
              durationMs: Date.now() - startedAt,
              endpointsCalled,
            }
          );
        }
        throw error;
      }

      const status = exchange.response.status;
      const body = asRecord(exchange.response.body);
      if (status === 401 || status === 403) {
        return errorOutcome("error", "Happenstance authentication failed.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 402) {
        // Nothing is charged on 402; move to the next key with credit.
        markKeyEmpty(apiKey);
        const next = await claimKey(keys, context);
        if (next) {
          apiKey = next;
          attempt -= 1;
          continue;
        }
        return errorOutcome(
          "error",
          `Happenstance credits exhausted on all ${keys.length} keys.`,
          {
            durationMs: Date.now() - startedAt,
            credits: 0,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }
      if ((status === 429 || status === 502 || status === 503) && attempt < 3) {
        await sleep(
          parseRetryAfterMs(exchange.response.headers),
          context.signal
        );
        continue;
      }
      if (status < 200 || status >= 300) {
        return errorOutcome(
          "error",
          asString(body?.message) ?? `Happenstance returned HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }
      researchId = asString(body?.id);
      if (!researchId) {
        return errorOutcome("error", "Happenstance omitted research id.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      break;
    }

    if (!researchId) {
      return errorOutcome("error", "Happenstance did not start research.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
      });
    }

    const pollUrl = `${BASE_URL}/${encodeURIComponent(researchId)}`;
    endpointsCalled.push("GET /v1/research/{id}");

    while (Date.now() < deadline) {
      await sleep(Math.min(3_000, remainingMs(deadline)), context.signal);
      if (Date.now() >= deadline) break;
      let exchange;
      try {
        exchange = await context.transport({
          step: "happenstance.research.get",
          method: "GET",
          url: pollUrl,
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          timeoutMs: timeoutWithin(deadline, 30_000),
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Happenstance poll timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const status = exchange.response.status;
      if (status === 429 || status === 502 || status === 503) {
        await sleep(
          parseRetryAfterMs(exchange.response.headers),
          context.signal
        );
        continue;
      }
      const body = asRecord(exchange.response.body);
      if (status < 200 || status >= 300 || !body) {
        return errorOutcome(
          "error",
          `Happenstance poll failed with HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const jobStatus = asString(body.status)?.toUpperCase();
      if (
        jobStatus === "RUNNING" ||
        jobStatus === "PENDING" ||
        jobStatus === "QUEUED"
      ) {
        continue;
      }
      if (jobStatus === "FAILED_AMBIGUOUS") {
        return {
          status: "not_found",
          discoveredName: null,
          profiles: {},
          rawUrlsFound: [],
          depth: null,
          durationMs: Date.now() - startedAt,
          credits: 0,
          costUsd: null,
          servedBy: null,
          endpointsCalled,
          httpStatus: status,
          errorMessage: "Ambiguous match reported by Happenstance.",
        };
      }
      if (jobStatus !== "COMPLETED") {
        return errorOutcome(
          "error",
          `Happenstance finished with status ${jobStatus ?? "UNKNOWN"}.`,
          {
            durationMs: Date.now() - startedAt,
            credits: 0,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const profile = asRecord(body.profile);
      const metadata = asRecord(profile?.person_metadata);
      const fullName = asString(metadata?.full_name);

      const urlStrings: string[] = [];
      if (Array.isArray(metadata?.profile_urls)) {
        for (const item of metadata.profile_urls) {
          if (typeof item === "string") urlStrings.push(item);
          const rec = asRecord(item);
          const u = rec ? asString(rec.url ?? rec.link) : null;
          if (u) urlStrings.push(u);
        }
      }

      const { profiles, rawUrlsFound } = extractProfilesAndUrls(
        metadata,
        "person",
        urlStrings
      );

      const employment = formatEmployment(profile?.employment);
      const education = formatEducation(profile?.education);
      const locations = Array.isArray(metadata?.current_locations)
        ? (metadata.current_locations as unknown[])
            .map((loc) => asString(loc))
            .filter((loc): loc is string => loc !== null)
            .join("; ")
        : asString(metadata?.current_locations);

      const depth = buildPersonDepth({
        currentRole: employment.currentRole,
        location: locations,
        bio: firstNonEmptyText(
          asString(metadata?.tagline),
          asString(profile?.summary)
        ),
        careerOrEducation: [employment.summary, education]
          .filter(Boolean)
          .join(" | "),
      });

      const credits = asFiniteNumber(body.credits_used) ?? 1;
      const foundAny =
        countDiscoveredProfiles(profiles) > 0 || fullName !== null;

      return {
        status: foundAny ? "found" : "not_found",
        discoveredName: fullName,
        profiles,
        rawUrlsFound,
        depth,
        durationMs: Date.now() - startedAt,
        credits,
        costUsd: null,
        servedBy: null,
        endpointsCalled,
        httpStatus: status,
        errorMessage: null,
      };
    }

    return errorOutcome("timeout", "Happenstance exceeded polling deadline.", {
      durationMs: Date.now() - startedAt,
      endpointsCalled,
    });
  },
};
