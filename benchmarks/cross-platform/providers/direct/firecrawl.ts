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
  sleepWithSignal,
  timeoutWithin,
  throwIfStopped,
  type CrossPlatformAdapter,
  type LookupContext,
} from "../outcome";
import type { CrossPlatformSeed, LookupOutcome } from "../../setup/schema";

const AGENT_URL = "https://api.firecrawl.dev/v2/agent";
const SEARCH_URL = "https://api.firecrawl.dev/v2/search";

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
  apiKey: string,
  context: LookupContext,
  startedAt: number
): Promise<LookupOutcome> {
  const endpointsCalled = ["POST /v2/search"];
  throwIfStopped(context.signal);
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

export const firecrawlAdapter: CrossPlatformAdapter = {
  id: "firecrawl",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const apiKey = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.firecrawl.envVar,
      CONTENDER_CATALOG.firecrawl.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const startedAt = Date.now();

    if (context.config.firecrawlMode === "search") {
      return runFirecrawlSearch(seed, apiKey, context, startedAt);
    }

    const endpointsCalled = ["POST /v2/agent"];
    let jobId: string | null = null;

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
        return errorOutcome("error", "Firecrawl credits exhausted.", {
          durationMs: Date.now() - startedAt,
          credits: 0,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if ((status === 429 || status === 502 || status === 503) && attempt < 3) {
        await sleep(
          parseRetryAfterMs(exchange.response.headers),
          context.signal
        );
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
      const { profiles, rawUrlsFound } = extractProfilesAndUrls(
        data,
        seed.kind
      );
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

    return errorOutcome(
      "timeout",
      "Firecrawl agent exceeded polling deadline.",
      {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
      }
    );
  },
};
