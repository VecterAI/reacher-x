import { CONTENDER_CATALOG } from "../catalog";
import {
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

const RUNS_URL = "https://api.parallel.ai/v1/tasks/runs";

const ACTIVE_STATUSES = new Set([
  "queued",
  "running",
  "action_required",
  "pending",
]);

function parseOutputContent(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      return asRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return asRecord(raw);
}

export const parallelAdapter: CrossPlatformAdapter = {
  id: "parallel",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const apiKey = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.parallel.envVar,
      CONTENDER_CATALOG.parallel.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const processor = context.config.parallelProcessor;
    const runCostUsd = processor === "base" ? 0.01 : 0.025;
    // One deadline: waits, status polls and the result fetch are bounded by
    // the time left.
    const deadline = Date.now() + CONTENDER_CATALOG.parallel.pollTimeoutMs;
    const startedAt = Date.now();
    const endpointsCalled = [`POST /v1/tasks/runs (${processor})`];

    let runId: string | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      throwIfStopped(context.signal);
      let exchange;
      try {
        exchange = await context.transport({
          step: "parallel.tasks.create",
          method: "POST",
          url: RUNS_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { "x-api-key": apiKey },
          body: {
            input: buildDiscoveryPrompt(seed),
            processor,
            task_spec: {
              output_schema: {
                type: "json",
                json_schema: buildJsonSchema10(seed.kind),
              },
            },
          },
          timeoutMs: 30_000,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Parallel create task timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const status = exchange.response.status;
      const body = asRecord(exchange.response.body);
      if (status === 401 || status === 403) {
        return errorOutcome("error", "Parallel authentication failed.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 402) {
        return errorOutcome("error", "Parallel balance exhausted.", {
          durationMs: Date.now() - startedAt,
          costUsd: 0,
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
          asString(body?.message ?? body?.error) ??
            `Parallel returned HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      runId = asString(body.run_id);
      if (!runId) {
        return errorOutcome("error", "Parallel omitted run_id.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      break;
    }

    if (!runId) {
      return errorOutcome("error", "Parallel task did not start.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
      });
    }

    const statusUrl = `${RUNS_URL}/${encodeURIComponent(runId)}`;
    const resultUrl = `${statusUrl}/result`;
    endpointsCalled.push("GET /v1/tasks/runs/{id}");

    while (Date.now() < deadline) {
      await sleep(Math.min(3_000, remainingMs(deadline)), context.signal);
      if (Date.now() >= deadline) break;
      let exchange;
      try {
        exchange = await context.transport({
          step: "parallel.tasks.status",
          method: "GET",
          url: statusUrl,
          secretHeaders: { "x-api-key": apiKey },
          timeoutMs: timeoutWithin(deadline, 30_000),
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Parallel status poll timed out.", {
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
          `Parallel status check failed with HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const taskStatus = asString(body.status)?.toLowerCase() ?? "";
      const isActive =
        body.is_active === true || ACTIVE_STATUSES.has(taskStatus);
      if (isActive && taskStatus !== "completed") {
        continue;
      }
      if (taskStatus !== "completed") {
        return errorOutcome(
          "error",
          asString(body.error) ??
            `Parallel run ended with status ${taskStatus || "unknown"}.`,
          {
            durationMs: Date.now() - startedAt,
            costUsd: 0,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      endpointsCalled.push("GET /v1/tasks/runs/{id}/result");
      let resultExchange;
      try {
        resultExchange = await context.transport({
          step: "parallel.tasks.result",
          method: "GET",
          url: resultUrl,
          secretHeaders: { "x-api-key": apiKey },
          timeoutMs: timeoutWithin(deadline, 30_000),
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          // The run already completed, so its cost is incurred.
          return errorOutcome("timeout", "Parallel result fetch timed out.", {
            durationMs: Date.now() - startedAt,
            costUsd: runCostUsd,
            endpointsCalled,
          });
        }
        throw error;
      }

      const resultBody = asRecord(resultExchange.response.body);
      if (
        resultExchange.response.status < 200 ||
        resultExchange.response.status >= 300 ||
        !resultBody
      ) {
        return errorOutcome(
          "error",
          `Parallel result failed with HTTP ${resultExchange.response.status}.`,
          {
            durationMs: Date.now() - startedAt,
            costUsd: runCostUsd,
            endpointsCalled,
            httpStatus: resultExchange.response.status,
          }
        );
      }

      const output = asRecord(resultBody.output);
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
          costUsd: runCostUsd,
          servedBy: null,
          endpointsCalled,
          httpStatus: resultExchange.response.status,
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
        costUsd: runCostUsd,
        servedBy: null,
        endpointsCalled,
        httpStatus: resultExchange.response.status,
        errorMessage: null,
      };
    }

    return errorOutcome("timeout", "Parallel run exceeded polling deadline.", {
      durationMs: Date.now() - startedAt,
      endpointsCalled,
    });
  },
};
