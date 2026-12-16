import { CONTENDER_CATALOG } from "../catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildSixtyfourStruct,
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
import { normalizeXHandle } from "../../validation/normalize";
import type { CrossPlatformSeed, LookupOutcome } from "../../setup/schema";

const PEOPLE_START_URL =
  "https://treg.to/call/sixtyfour.people.intelligence.start";
const COMPANIES_START_URL =
  "https://treg.to/call/sixtyfour.companies.intelligence.start";
// Treg polls an async call by its call id (GET /tasks/{call_id}, free on
// treg's key). The job-status route is kept only for a start with no call id.
const TASK_POLL_PREFIX = "https://treg.to/tasks/";
const JOB_STATUS_PREFIX = "https://treg.to/call/sixtyfour/job-status/";
// Job states that mean "still working", matched case-insensitively; Sixtyfour
// reports them in capitals (e.g. RUNNING) through Treg.
const PENDING_JOB_STATES = new Set([
  "pending",
  "queued",
  "running",
  "processing",
  "in_progress",
  "continued_as_new",
]);

function readTregCostMicro(
  headers: Readonly<Record<string, string>>,
  body: Record<string, unknown> | null
): number | null {
  const headerMicro = asFiniteNumber(headers["x-treg-cost-micro"]);
  if (headerMicro !== null) return headerMicro;
  const tregMeta = asRecord(body?._treg);
  return asFiniteNumber(tregMeta?.charged_micro);
}

function buildLeadInfo(seed: CrossPlatformSeed): Record<string, unknown> {
  if (seed.seedType === "linkedin") {
    return { linkedin_url: seed.seedValue };
  }
  if (seed.seedType === "email") {
    return { email: seed.seedValue };
  }
  if (seed.seedType === "x") {
    const handle = normalizeXHandle(seed.seedValue);
    return handle
      ? { x_url: seed.seedValue, twitter_handle: handle }
      : { x_url: seed.seedValue };
  }
  if (seed.seedType === "github") {
    const slug = seed.seedValue.split("/").filter(Boolean).pop();
    return slug
      ? { github_url: seed.seedValue, github_username: slug }
      : { github_url: seed.seedValue };
  }
  return { website: seed.seedValue };
}

function buildTargetCompany(seed: CrossPlatformSeed): Record<string, unknown> {
  if (seed.seedType === "linkedin") {
    return { linkedin_url: seed.seedValue };
  }
  const handle = normalizeXHandle(seed.seedValue);
  return handle
    ? { x_url: seed.seedValue, twitter_handle: handle }
    : { x_url: seed.seedValue };
}

function unwrapSixtyfourResult(
  body: Record<string, unknown>
): Record<string, unknown> | null {
  const nestedResult = asRecord(body.result) ?? body;
  return (
    asRecord(nestedResult.structured_data) ??
    asRecord(nestedResult.data) ??
    asRecord(nestedResult.output) ??
    nestedResult
  );
}

export const sixtyfourAdapter: CrossPlatformAdapter = {
  id: "sixtyfour",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const tregToken = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.sixtyfour.envVar,
      CONTENDER_CATALOG.sixtyfour.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const tier = context.config.sixtyfourTier;
    const startedAt = Date.now();
    const startEndpoint =
      seed.kind === "company"
        ? "sixtyfour.companies.intelligence.start"
        : "sixtyfour.people.intelligence.start";
    const startUrl =
      seed.kind === "company" ? COMPANIES_START_URL : PEOPLE_START_URL;
    const endpointsCalled = [`POST ${startEndpoint} (${tier})`];

    const payload =
      seed.kind === "company"
        ? {
            target_company: buildTargetCompany(seed),
            struct: buildSixtyfourStruct("company"),
            tier,
          }
        : {
            lead_info: buildLeadInfo(seed),
            struct: buildSixtyfourStruct("person"),
            tier,
          };

    let startExchange;
    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfStopped(context.signal);
      try {
        startExchange = await context.transport({
          step: `sixtyfour.${seed.kind}.start`,
          method: "POST",
          url: startUrl,
          headers: { "content-type": "application/json" },
          secretHeaders: { "x-treg-token": tregToken },
          body: payload,
          timeoutMs: 90_000,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Sixtyfour start request timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const st = startExchange.response.status;
      if ((st === 429 || st === 502 || st === 503) && attempt < 2) {
        await sleep(
          parseRetryAfterMs(startExchange.response.headers),
          context.signal
        );
        continue;
      }
      break;
    }

    if (!startExchange) {
      return errorOutcome("error", "Sixtyfour did not respond.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
      });
    }

    const startStatus = startExchange.response.status;
    const startBody = asRecord(startExchange.response.body);
    const startMicro = readTregCostMicro(
      startExchange.response.headers,
      startBody
    );
    let totalCostMicro = startMicro ?? 0;
    // Whether Treg reported any charge, so an explicit $0 is kept as $0
    // rather than replaced by the tier estimate.
    let costReported = startMicro !== null;
    const knownCostUsd = () =>
      costReported ? totalCostMicro / 1_000_000 : null;

    if (startStatus === 401 || startStatus === 403) {
      return errorOutcome(
        "error",
        "Treg authentication failed for Sixtyfour.",
        {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: startStatus,
        }
      );
    }
    if (startStatus === 402) {
      return errorOutcome("error", "Treg balance insufficient for Sixtyfour.", {
        durationMs: Date.now() - startedAt,
        costUsd: totalCostMicro / 1_000_000,
        endpointsCalled,
        httpStatus: startStatus,
      });
    }

    // An error response can carry fields shaped like a pending job; reject it
    // before deciding to poll.
    if (startStatus < 200 || startStatus >= 300 || !startBody) {
      return errorOutcome(
        "error",
        asString(startBody?.error ?? startBody?.message) ??
          `Sixtyfour returned HTTP ${startStatus}.`,
        {
          durationMs: Date.now() - startedAt,
          costUsd: knownCostUsd(),
          endpointsCalled,
          httpStatus: startStatus,
        }
      );
    }

    let finalBody: Record<string, unknown> | null = startBody;
    let finalHttpStatus = startStatus;
    const tregMeta = asRecord(startBody?._treg);
    const isPending =
      startStatus === 202 ||
      asString(tregMeta?.outcome)?.toLowerCase() === "pending" ||
      PENDING_JOB_STATES.has(asString(startBody?.status)?.toLowerCase() ?? "");

    if (isPending) {
      const callId =
        asString(startExchange.response.headers["x-treg-call-id"]) ??
        asString(startBody.call_id);
      const taskId = asString(startBody.task_id ?? startBody.job_id);
      if (!callId && !taskId) {
        return errorOutcome(
          "error",
          "Sixtyfour returned pending status without task_id.",
          {
            durationMs: Date.now() - startedAt,
            costUsd: knownCostUsd(),
            endpointsCalled,
            httpStatus: startStatus,
          }
        );
      }

      endpointsCalled.push("GET sixtyfour.jobs.get");
      const pollUrl = callId
        ? `${TASK_POLL_PREFIX}${encodeURIComponent(callId)}`
        : `${JOB_STATUS_PREFIX}${encodeURIComponent(taskId ?? "")}`;
      // One deadline from the start request: waits and each poll are bounded
      // by the time left.
      const deadline = startedAt + CONTENDER_CATALOG.sixtyfour.pollTimeoutMs;
      let resolved = false;

      while (Date.now() < deadline) {
        await sleep(Math.min(5_000, remainingMs(deadline)), context.signal);
        if (Date.now() >= deadline) break;
        let pollExchange;
        try {
          pollExchange = await context.transport({
            step: "sixtyfour.jobs.get",
            method: "GET",
            url: pollUrl,
            secretHeaders: { "x-treg-token": tregToken },
            timeoutMs: timeoutWithin(deadline, 30_000),
          });
        } catch (error) {
          if (isTimeoutTransportError(error)) {
            return errorOutcome("timeout", "Sixtyfour job poll timed out.", {
              durationMs: Date.now() - startedAt,
              costUsd: knownCostUsd(),
              endpointsCalled,
            });
          }
          throw error;
        }

        const pollStatus = pollExchange.response.status;
        // Polls are free, so a rate limit or any 5xx (Cloudflare 520 included)
        // is retried until the deadline instead of failing the lookup.
        if (pollStatus === 429 || pollStatus >= 500) {
          await sleep(
            parseRetryAfterMs(pollExchange.response.headers),
            context.signal
          );
          continue;
        }
        const pollBody = asRecord(pollExchange.response.body);
        const pollMicro = readTregCostMicro(
          pollExchange.response.headers,
          pollBody
        );
        if (pollMicro !== null) {
          totalCostMicro += pollMicro;
          costReported = true;
        }

        if (pollStatus < 200 || pollStatus >= 300 || !pollBody) {
          return errorOutcome(
            "error",
            `Sixtyfour poll failed with HTTP ${pollStatus}.`,
            {
              durationMs: Date.now() - startedAt,
              costUsd: knownCostUsd(),
              endpointsCalled,
              httpStatus: pollStatus,
            }
          );
        }

        const jobStatus = asString(pollBody.status)?.toLowerCase() ?? "";
        if (PENDING_JOB_STATES.has(jobStatus)) continue;

        finalBody = pollBody;
        finalHttpStatus = pollStatus;
        resolved = true;

        if (jobStatus !== "completed" && jobStatus !== "succeeded") {
          return errorOutcome(
            "error",
            asString(pollBody.error) ??
              `Sixtyfour job ended with status ${jobStatus || "unknown"}.`,
            {
              durationMs: Date.now() - startedAt,
              costUsd: totalCostMicro / 1_000_000,
              endpointsCalled,
              httpStatus: pollStatus,
            }
          );
        }
        break;
      }

      if (!resolved) {
        return errorOutcome("timeout", "Sixtyfour exceeded polling deadline.", {
          durationMs: Date.now() - startedAt,
          costUsd: knownCostUsd(),
          endpointsCalled,
        });
      }
    }

    if (!finalBody) {
      return errorOutcome("error", "Sixtyfour returned an empty response.", {
        durationMs: Date.now() - startedAt,
        endpointsCalled,
        httpStatus: finalHttpStatus,
      });
    }

    const chargeCredits = asFiniteNumber(finalBody.charge_credits);
    const tierFallbackUsd = tier === "micro" ? 0.09 : 0.3;
    const costUsd = costReported
      ? totalCostMicro / 1_000_000
      : chargeCredits !== null
        ? Number((chargeCredits * 0.3).toFixed(6))
        : tierFallbackUsd;

    const resultObj = unwrapSixtyfourResult(finalBody);
    if (!resultObj) {
      return {
        status: "not_found",
        discoveredName: null,
        profiles: {},
        rawUrlsFound: [],
        depth: null,
        durationMs: Date.now() - startedAt,
        credits: chargeCredits,
        costUsd,
        servedBy: asString(asRecord(finalBody._treg)?.served_by) ?? "sixtyfour",
        endpointsCalled,
        httpStatus: finalHttpStatus,
        errorMessage: null,
      };
    }

    const discoveredName = firstNonEmptyText(
      asString(resultObj.full_name),
      asString(resultObj.company_name),
      asString(resultObj.name)
    );
    const { profiles, rawUrlsFound } = extractProfilesAndUrls(
      resultObj,
      seed.kind
    );
    const depth = depthFromStructuredRecord(seed.kind, resultObj);
    const foundAny =
      countDiscoveredProfiles(profiles) > 0 || discoveredName !== null;

    return {
      status: foundAny ? "found" : "not_found",
      discoveredName,
      profiles,
      rawUrlsFound,
      depth,
      durationMs: Date.now() - startedAt,
      credits: chargeCredits,
      costUsd,
      servedBy: asString(asRecord(finalBody._treg)?.served_by) ?? "sixtyfour",
      endpointsCalled,
      httpStatus: finalHttpStatus,
      errorMessage: null,
    };
  },
};
