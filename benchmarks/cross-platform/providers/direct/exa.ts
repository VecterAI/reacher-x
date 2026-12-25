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
  requireSecret,
  sleepWithSignal,
  throwIfStopped,
  type CrossPlatformAdapter,
  type LookupContext,
} from "../outcome";
import type { CrossPlatformSeed, LookupOutcome } from "../../setup/schema";

const EXA_SEARCH_URL = "https://api.exa.ai/search";

function parseOutputContent(
  rawContent: unknown
): Record<string, unknown> | null {
  if (typeof rawContent === "string") {
    try {
      return asRecord(JSON.parse(rawContent));
    } catch {
      return null;
    }
  }
  return asRecord(rawContent);
}

export const exaAdapter: CrossPlatformAdapter = {
  id: "exa",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const apiKey = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.exa.envVar,
      CONTENDER_CATALOG.exa.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const startedAt = Date.now();
    const endpointsCalled = ["POST /search (type=deep)"];

    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfStopped(context.signal);
      let exchange;
      try {
        exchange = await context.transport({
          step: "exa.search.deep",
          method: "POST",
          url: EXA_SEARCH_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { "x-api-key": apiKey },
          body: {
            query: seed.seedValue,
            objective: buildDiscoveryPrompt(seed),
            type: "deep",
            numResults: 8,
            outputSchema: buildJsonSchema10(seed.kind),
          },
          timeoutMs: CONTENDER_CATALOG.exa.pollTimeoutMs,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Exa deep search timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const status = exchange.response.status;
      if (status === 401 || status === 403) {
        return errorOutcome("error", "Exa authentication failed.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 402) {
        return errorOutcome("error", "Exa balance exhausted.", {
          durationMs: Date.now() - startedAt,
          costUsd: 0,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if ((status === 429 || status === 502 || status === 503) && attempt < 2) {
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
          asString(body?.error ?? body?.message) ??
            `Exa returned HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const costDollars = asRecord(body.costDollars);
      const costUsd = asFiniteNumber(costDollars?.total);
      const output = asRecord(body.output);
      const content = parseOutputContent(output?.content);

      if (!content) {
        return {
          status: "not_found",
          discoveredName: null,
          profiles: {},
          rawUrlsFound: [],
          depth: null,
          durationMs: Date.now() - startedAt,
          credits: null,
          costUsd,
          servedBy: null,
          endpointsCalled,
          httpStatus: status,
          errorMessage: null,
        };
      }

      const discoveredName = firstNonEmptyText(
        asString(content.full_name),
        asString(content.company_name),
        asString(content.name)
      );
      const { profiles, rawUrlsFound } = extractProfilesAndUrls(
        content,
        seed.kind
      );
      const depth = depthFromStructuredRecord(seed.kind, content);
      const foundAny =
        countDiscoveredProfiles(profiles) > 0 || discoveredName !== null;

      return {
        status: foundAny ? "found" : "not_found",
        discoveredName,
        profiles,
        rawUrlsFound,
        depth,
        durationMs: Date.now() - startedAt,
        credits: null,
        costUsd,
        servedBy: null,
        endpointsCalled,
        httpStatus: status,
        errorMessage: null,
      };
    }

    return errorOutcome("error", "Exa exhausted rate-limit retries.", {
      durationMs: Date.now() - startedAt,
      endpointsCalled,
    });
  },
};
