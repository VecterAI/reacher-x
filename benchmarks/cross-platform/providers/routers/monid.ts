import { CONTENDER_CATALOG } from "../catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildCompanyDepth,
  buildPersonDepth,
  countDiscoveredProfiles,
  errorOutcome,
  extractProfilesAndUrls,
  extractUrlsFromText,
  firstNonEmptyText,
  isSeedOwnResult,
  isTimeoutTransportError,
  LookupStop,
  mergePlatformUrls,
  parseRetryAfterMs,
  remainingMs,
  requireSecret,
  sleepWithSignal,
  timeoutWithin,
  throwIfStopped,
  type CrossPlatformAdapter,
  type LookupContext,
  requestableProfileUrl,
} from "../outcome";
import {
  cleanHost,
  classifyProfileUrl,
  normalizeXHandle,
  parseCandidateUrl,
} from "../../validation/normalize";
import type {
  CrossPlatformSeed,
  LookupOutcome,
  PlatformUrls,
} from "../../setup/schema";

const MONID_DISCOVER_URL = "https://api.monid.ai/v1/discover";
const MONID_INSPECT_URL = "https://api.monid.ai/v1/inspect";
const MONID_RUN_URL = "https://api.monid.ai/v1/run";
const MONID_RUNS_PREFIX = "https://api.monid.ai/v1/runs/";

const TERMINAL_RUN_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "STOPPED",
  "TIMED_OUT",
]);

const preflightPromises = new Map<string, Promise<void>>();

export function clearMonidPreflightCache(): void {
  preflightPromises.clear();
}

const PREFLIGHT_REQUESTS = [
  {
    step: "monid.discover",
    url: MONID_DISCOVER_URL,
    body: { query: "people and company profile enrichment", limit: 10 },
  },
  {
    step: "monid.inspect.orbit",
    url: MONID_INSPECT_URL,
    body: { provider: "orbit", endpoint: "/v3/search" },
  },
  {
    step: "monid.inspect.datalegion",
    url: MONID_INSPECT_URL,
    body: { provider: "datalegion", endpoint: "/company/enrich/base" },
  },
] as const;

/**
 * Discover and Inspect once per key. The result is cached only when all three
 * requests return 2xx; a failure rejects and evicts the entry, so the next
 * lookup retries.
 */
async function ensureMonidPreflight(
  apiKey: string,
  context: LookupContext
): Promise<void> {
  let pending = preflightPromises.get(apiKey);
  if (!pending) {
    pending = (async () => {
      for (const request of PREFLIGHT_REQUESTS) {
        throwIfStopped(context.signal);
        const exchange = await context.transport({
          step: request.step,
          method: "POST",
          url: request.url,
          headers: { "content-type": "application/json" },
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          body: request.body,
          timeoutMs: 20_000,
        });
        const status = exchange.response.status;
        if (status < 200 || status >= 300) {
          throw new Error(`Monid ${request.step} returned HTTP ${status}.`);
        }
      }
    })().catch((err) => {
      preflightPromises.delete(apiKey);
      throw err;
    });
    preflightPromises.set(apiKey, pending);
  }
  await pending;
}

function readMonidCostUsd(body: Record<string, unknown> | null): number {
  if (!body) return 0;
  const costObj = asRecord(body.cost);
  if (costObj) {
    const amount = asRecord(costObj.amount);
    const val = asFiniteNumber(amount?.value ?? costObj.value);
    if (val !== null) {
      return asString(costObj.unit)?.toUpperCase() === "MICRO_DOLLAR"
        ? val / 1_000_000
        : val;
    }
  }
  const directCost = asFiniteNumber(body.cost);
  if (directCost !== null) return directCost;

  const billing = asRecord(body.billing);
  if (billing) {
    const pickCostField = (field: unknown): number | null => {
      const rec = asRecord(field);
      if (!rec) return null;
      const val = asFiniteNumber(rec.value);
      if (val === null) return null;
      return asString(rec.unit)?.toUpperCase() === "MICRO_DOLLAR"
        ? val / 1_000_000
        : val;
    };
    const reported = pickCostField(billing.reportedCost);
    if (reported !== null) return reported;
    const actual = pickCostField(billing.actualCost);
    if (actual !== null && actual > 0) return actual;
    const calculated = pickCostField(billing.calculatedCost);
    if (calculated !== null && asFiniteNumber(body.billedUnits) !== 0) {
      return calculated;
    }
  }

  const billedUnits = asFiniteNumber(body.billedUnits);
  const priceAmount = asFiniteNumber(
    asRecord(asRecord(body.price)?.amount)?.value
  );
  if (billedUnits !== null && priceAmount !== null) {
    return billedUnits * priceAmount;
  }
  return 0;
}

function extractDomain(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const parsed = parseCandidateUrl(rawUrl);
  return parsed ? cleanHost(parsed.hostname) : null;
}

function parseSearch1Urls(output: unknown, seed: CrossPlatformSeed): string[] {
  const rec = asRecord(output);
  const rows = Array.isArray(output)
    ? output
    : Array.isArray(rec?.results)
      ? rec.results
      : Array.isArray(rec?.organic)
        ? rec.organic
        : [];
  const urls: string[] = [];

  for (const row of rows) {
    const r = asRecord(row);
    if (!r) continue;
    const url = asString(r.link ?? r.url);
    if (url) urls.push(url);
    if (url && isSeedOwnResult(url, seed)) {
      urls.push(
        ...extractUrlsFromText(
          [asString(r.snippet), asString(r.content)].filter(Boolean).join(" ")
        )
      );
    }
  }
  return urls;
}

export const monidAdapter: CrossPlatformAdapter = {
  id: "monid",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const apiKey = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.monid.envVar,
      CONTENDER_CATALOG.monid.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const startedAt = Date.now();
    const endpointsCalled: string[] = [];
    const servedBySet = new Set<string>();
    let totalCostUsd = 0;
    let lastStatus: number | null = null;
    // Endpoint calls that failed (transport or non-2xx), as opposed to a
    // successful call that found nothing.
    const failures: string[] = [];

    const runEndpoint = async (
      provider: string,
      endpoint: string,
      input: Record<string, unknown>,
      timeoutMs = 90_000
    ): Promise<unknown> => {
      const label = `${provider}${endpoint}`;
      endpointsCalled.push(label);
      servedBySet.add(provider);
      const fail = (reason: string): null => {
        failures.push(`${label} ${reason}`);
        return null;
      };

      let exchange;
      for (let attempt = 0; attempt < 2; attempt++) {
        throwIfStopped(context.signal);
        try {
          exchange = await context.transport({
            step: `monid.${provider}${endpoint}`,
            method: "POST",
            url: MONID_RUN_URL,
            headers: { "content-type": "application/json" },
            secretHeaders: { authorization: `Bearer ${apiKey}` },
            body: { provider, endpoint, input },
            timeoutMs: Math.min(timeoutMs, 120_000),
          });
        } catch (error) {
          if (isTimeoutTransportError(error)) throw error;
          return fail(error instanceof Error ? error.message : "failed");
        }
        lastStatus = exchange.response.status;
        if (lastStatus === 429 && attempt === 0) {
          await sleep(
            parseRetryAfterMs(exchange.response.headers),
            context.signal
          );
          continue;
        }
        break;
      }

      if (!exchange) return null;
      if (lastStatus === 401 || lastStatus === 403) {
        throw new Error("Monid authentication failed.");
      }
      if (lastStatus === 402) {
        throw new Error("Monid wallet balance insufficient.");
      }

      const runHttp = exchange.response.status;
      // An error response can carry fields shaped like a success payload.
      if (runHttp < 200 || runHttp >= 300) return fail(`HTTP ${runHttp}`);

      let body = asRecord(exchange.response.body);
      if (runHttp === 202 && body) {
        const runId = asString(body.runId);
        if (!runId) return fail("HTTP 202 without runId");
        const pollUrl = `${MONID_RUNS_PREFIX}${encodeURIComponent(runId)}`;
        const deadline =
          startedAt +
          Math.max(timeoutMs, CONTENDER_CATALOG.monid.pollTimeoutMs);
        let terminal = false;
        while (Date.now() < deadline) {
          await sleep(Math.min(4_000, remainingMs(deadline)), context.signal);
          if (Date.now() >= deadline) break;
          let pollExchange;
          try {
            pollExchange = await context.transport({
              step: "monid.runs.get",
              method: "GET",
              url: pollUrl,
              secretHeaders: { authorization: `Bearer ${apiKey}` },
              timeoutMs: timeoutWithin(deadline, 30_000),
            });
          } catch (error) {
            if (isTimeoutTransportError(error)) throw error;
            return fail(error instanceof Error ? error.message : "poll failed");
          }
          lastStatus = pollExchange.response.status;
          if (lastStatus === 429 || lastStatus === 502 || lastStatus === 503) {
            await sleep(
              parseRetryAfterMs(pollExchange.response.headers),
              context.signal
            );
            continue;
          }
          const pollHttp = pollExchange.response.status;
          if (pollHttp < 200 || pollHttp >= 300) {
            return fail(`poll HTTP ${pollHttp}`);
          }
          const pollBody = asRecord(pollExchange.response.body);
          if (!pollBody) return fail("poll returned no body");
          const runStatus = asString(pollBody.status)?.toUpperCase() ?? "";
          if (!TERMINAL_RUN_STATUSES.has(runStatus)) continue;
          body = pollBody;
          terminal = true;
          break;
        }
        if (!terminal) {
          // Never reached a terminal status: a timeout, not an empty result.
          // The outer handler keeps the cost of earlier endpoints.
          throw Object.assign(
            new Error(`Monid run ${runId} timed out before finishing.`),
            { name: "TimeoutError" }
          );
        }
      }

      totalCostUsd += readMonidCostUsd(body);
      if (!body) return null;
      const runStatus = asString(body.status)?.toUpperCase();
      if (runStatus && runStatus !== "COMPLETED") return null;

      const providerHttp = asFiniteNumber(
        asRecord(body.providerResponse)?.httpStatus
      );
      if (providerHttp !== null && providerHttp >= 400) {
        return null;
      }
      return body.output ?? null;
    };

    let profiles: PlatformUrls = {};
    const rawUrls = new Set<string>();
    let discoveredName: string | null = null;
    let roleOrIndustry: string | null = null;
    let locationOrHq: string | null = null;
    let bioOrDescription: string | null = null;
    let careerOrSize: string | null = null;
    let domainHint: string | null = null;

    const absorbOutput = (
      rawOutput: unknown,
      extraUrls: readonly string[] = []
    ) => {
      // Unwrap common array wrappers like Orbit results[0], crawl4ai rows[0] or
      // data.profile.
      let rec = asRecord(rawOutput);
      if (rec) {
        const list =
          (Array.isArray(rec.results) ? rec.results : null) ??
          (Array.isArray(rec.rows) ? rec.rows : null) ??
          (Array.isArray(rec.profiles) ? rec.profiles : null) ??
          (Array.isArray(rec.candidates) ? rec.candidates : null);
        if (list && list.length > 0) {
          rec = asRecord(list[0]) ?? rec;
        }
        rec =
          asRecord(rec.profile) ??
          asRecord(rec.person) ??
          asRecord(rec.company) ??
          rec;
      }

      const inlineUrls: string[] = [...extraUrls];
      if (rec) {
        inlineUrls.push(
          ...extractUrlsFromText(
            [asString(rec.bio), asString(rec.description), asString(rec.url)]
              .filter(Boolean)
              .join(" ")
          )
        );
      }

      const { profiles: extracted, rawUrlsFound } = extractProfilesAndUrls(
        rec,
        seed.kind,
        inlineUrls
      );
      profiles = mergePlatformUrls(seed.kind, profiles, extracted);
      for (const u of rawUrlsFound) rawUrls.add(u);

      if (!rec) return;
      discoveredName =
        discoveredName ??
        firstNonEmptyText(
          asString(rec.full_name),
          asString(rec.name),
          asString(rec.company_name),
          asString(rec.displayName)
        );

      if (seed.kind === "person") {
        roleOrIndustry =
          roleOrIndustry ??
          firstNonEmptyText(
            [
              asString(rec.job_title ?? rec.title ?? rec.current_title),
              asString(rec.company ?? rec.company_name ?? rec.current_company),
            ]
              .filter(Boolean)
              .join(" at ") || null,
            asString(rec.headline)
          );
        locationOrHq =
          locationOrHq ??
          firstNonEmptyText(
            asString(rec.location),
            [asString(rec.city), asString(rec.country)]
              .filter(Boolean)
              .join(", ") || null
          );
        bioOrDescription =
          bioOrDescription ??
          firstNonEmptyText(
            asString(rec.bio),
            asString(rec.summary),
            asString(rec.about),
            asString(rec.headline)
          );
        const expArr = Array.isArray(rec.experience) ? rec.experience : [];
        const eduArr = Array.isArray(rec.education) ? rec.education : [];
        const expText = expArr
          .slice(0, 3)
          .map((e) => {
            const item = asRecord(e);
            return item
              ? [
                  asString(item.title),
                  asString(item.company ?? item.companyName),
                ]
                  .filter(Boolean)
                  .join(" at ")
              : "";
          })
          .filter(Boolean)
          .join("; ");
        const eduText = eduArr
          .slice(0, 2)
          .map((e) => {
            const item = asRecord(e);
            return item
              ? (asString(item.school ?? item.institution) ?? "")
              : "";
          })
          .filter(Boolean)
          .join("; ");
        careerOrSize =
          careerOrSize ??
          firstNonEmptyText([expText, eduText].filter(Boolean).join(" | "));
      } else {
        roleOrIndustry =
          roleOrIndustry ?? firstNonEmptyText(asString(rec.industry));
        locationOrHq =
          locationOrHq ??
          firstNonEmptyText(
            asString(rec.headquarters),
            asString(rec.location),
            [asString(rec.city), asString(rec.country)]
              .filter(Boolean)
              .join(", ") || null
          );
        bioOrDescription =
          bioOrDescription ??
          firstNonEmptyText(
            asString(rec.description),
            asString(rec.about),
            asString(rec.summary)
          );
        careerOrSize =
          careerOrSize ??
          firstNonEmptyText(
            asString(rec.employee_range ?? rec.size),
            asFiniteNumber(rec.employee_count ?? rec.staffCount)?.toString() ??
              null
          );
      }

      domainHint =
        domainHint ??
        extractDomain(asString(rec.domain ?? rec.website ?? profiles.website));
    };

    try {
      // Inside the try, so a preflight timeout or failure becomes this
      // lookup's outcome instead of rejecting the live stage.
      await ensureMonidPreflight(apiKey, context);
      if (seed.kind === "person") {
        if (seed.seedType === "x") {
          const handle = normalizeXHandle(seed.seedValue);
          if (handle) {
            const xProfile = await runEndpoint("crawl4ai", "/x/profile", {
              username: handle,
            });
            absorbOutput(xProfile);
          }
          const orbitOut = await runEndpoint(
            "orbit",
            "/v3/search",
            {
              signals: {
                urls: [seed.seedValue],
                ...(handle ? { usernames: [handle] } : {}),
              },
              candidate_discovery: true,
              candidate_discovery_limit: 1,
              include_profile: true,
              profile_depth: "partial",
              limit: 1,
            },
            360_000
          );
          absorbOutput(orbitOut);

          const searchOut = await runEndpoint("search1api", "/search", {
            query: `"${seed.seedValue}" OR "${discoveredName ?? handle ?? seed.seedValue}" linkedin github`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));
        } else if (seed.seedType === "linkedin") {
          const dlOut = await runEndpoint(
            "datalegion",
            "/person/enrich/base/no-pii",
            { social_url: seed.seedValue }
          );
          absorbOutput(dlOut);

          if (!bioOrDescription || !careerOrSize) {
            const scOut = await runEndpoint(
              "scrapecreators",
              "/linkedin/profile",
              {
                url: seed.seedValue,
              }
            );
            absorbOutput(scOut);
          }

          const orbitOut = await runEndpoint(
            "orbit",
            "/v3/search",
            {
              signals: { linkedin_url: seed.seedValue },
              candidate_discovery: true,
              candidate_discovery_limit: 1,
              include_profile: true,
              profile_depth: "partial",
              limit: 1,
            },
            360_000
          );
          absorbOutput(orbitOut);

          const searchOut = await runEndpoint("search1api", "/search", {
            query: discoveredName
              ? `"${discoveredName}" ${domainHint ?? ""} (x.com OR github.com OR youtube.com OR substack)`
              : `"${seed.seedValue}"`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));
        } else if (seed.seedType === "email") {
          const dlOut = await runEndpoint(
            "datalegion",
            "/person/enrich/base/no-pii",
            { email: seed.seedValue }
          );
          absorbOutput(dlOut);

          const orbitOut = await runEndpoint(
            "orbit",
            "/v3/search",
            {
              signals: { email: seed.seedValue },
              candidate_discovery: true,
              candidate_discovery_limit: 1,
              include_profile: true,
              profile_depth: "partial",
              limit: 1,
            },
            360_000
          );
          absorbOutput(orbitOut);

          const searchOut = await runEndpoint("search1api", "/search", {
            query: discoveredName
              ? `"${discoveredName}" ${domainHint ?? ""} linkedin github x.com`
              : `"${seed.seedValue}"`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));
        } else {
          // github or web seed
          const slug =
            seed.seedType === "github"
              ? seed.seedValue.split("/").filter(Boolean).pop()
              : undefined;
          const orbitOut = await runEndpoint(
            "orbit",
            "/v3/search",
            {
              signals: {
                urls: [seed.seedValue],
                ...(slug ? { usernames: [slug] } : {}),
              },
              candidate_discovery: true,
              candidate_discovery_limit: 1,
              include_profile: true,
              profile_depth: "partial",
              limit: 1,
            },
            360_000
          );
          absorbOutput(orbitOut);

          const searchOut = await runEndpoint("search1api", "/search", {
            query: `"${seed.seedValue}"`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));

          const linkedinInput = requestableProfileUrl(
            "linkedin",
            profiles.linkedin,
            seed.kind
          );
          if (linkedinInput) {
            const dlOut = await runEndpoint(
              "datalegion",
              "/person/enrich/base/no-pii",
              { social_url: linkedinInput }
            );
            absorbOutput(dlOut);
          }
        }
      } else {
        // Company track
        if (seed.seedType === "linkedin") {
          const dlOut = await runEndpoint(
            "datalegion",
            "/company/enrich/base",
            {
              social_url: seed.seedValue,
            }
          );
          absorbOutput(dlOut);

          if (!discoveredName) {
            const slug = seed.seedValue.split("/").filter(Boolean).pop();
            if (slug) {
              const liteOut = await runEndpoint(
                "litescrape",
                "/linkedin/company",
                {
                  company: slug,
                }
              );
              absorbOutput(liteOut);
            }
          }

          const searchOut = await runEndpoint("search1api", "/search", {
            query: discoveredName
              ? `"${discoveredName}" ${domainHint ?? ""} (x.com OR github.com OR youtube.com OR blog)`
              : `"${seed.seedValue}"`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));
        } else {
          const handle = normalizeXHandle(seed.seedValue);
          if (handle) {
            const xProfile = await runEndpoint("crawl4ai", "/x/profile", {
              username: handle,
            });
            absorbOutput(xProfile);
          }
          if (domainHint || discoveredName) {
            const dlOut = await runEndpoint(
              "datalegion",
              "/company/enrich/base",
              domainHint
                ? { domain: domainHint }
                : { name: discoveredName ?? "" }
            );
            absorbOutput(dlOut);
          }
          const searchOut = await runEndpoint("search1api", "/search", {
            query: domainHint
              ? `"${domainHint}" (linkedin.com/company OR github.com OR youtube.com)`
              : `"${seed.seedValue}" linkedin.com/company`,
            max_results: 8,
          });
          absorbOutput(null, parseSearch1Urls(searchOut, seed));
        }
      }
    } catch (error) {
      // Cancellation goes to the runner's interruption handling, not into a
      // completed outcome.
      if (error instanceof LookupStop) throw error;
      if (isTimeoutTransportError(error)) {
        return errorOutcome("timeout", "Monid lookup timed out.", {
          durationMs: Date.now() - startedAt,
          costUsd: Number(totalCostUsd.toFixed(6)),
          servedBy: [...servedBySet].join(", ") || null,
          endpointsCalled,
          httpStatus: lastStatus,
        });
      }
      return errorOutcome(
        "error",
        error instanceof Error ? error.message : "Monid lookup failed.",
        {
          durationMs: Date.now() - startedAt,
          costUsd: Number(totalCostUsd.toFixed(6)),
          servedBy: [...servedBySet].join(", ") || null,
          endpointsCalled,
          httpStatus: lastStatus,
        }
      );
    }

    const validUrls = [...rawUrls].filter((u) => {
      const c = classifyProfileUrl(u, seed.kind);
      return c !== null && !c.kindMismatch;
    });
    const finalMerged = mergePlatformUrls(
      seed.kind,
      profiles,
      extractProfilesAndUrls(null, seed.kind, validUrls).profiles
    );

    const depth =
      seed.kind === "person"
        ? buildPersonDepth({
            currentRole: roleOrIndustry,
            location: locationOrHq,
            bio: bioOrDescription,
            careerOrEducation: careerOrSize,
          })
        : buildCompanyDepth({
            industry: roleOrIndustry,
            sizeOrStage: careerOrSize,
            headquarters: locationOrHq,
            description: bioOrDescription,
          });

    const foundAny =
      countDiscoveredProfiles(finalMerged) > 0 || discoveredName !== null;

    if (!foundAny && failures.length > 0) {
      // Nothing found and some calls failed: not a clean miss.
      return errorOutcome(
        "error",
        `Monid endpoints failed: ${failures.join("; ")}.`,
        {
          durationMs: Date.now() - startedAt,
          costUsd: Number(totalCostUsd.toFixed(6)),
          servedBy: [...servedBySet].join(", ") || null,
          endpointsCalled,
          httpStatus: lastStatus,
        }
      );
    }

    return {
      status: foundAny ? "found" : "not_found",
      discoveredName,
      profiles: finalMerged,
      rawUrlsFound: [...rawUrls],
      depth,
      durationMs: Date.now() - startedAt,
      credits: null,
      costUsd: Number(totalCostUsd.toFixed(6)),
      servedBy: [...servedBySet].join(", ") || null,
      endpointsCalled,
      httpStatus: lastStatus,
      errorMessage: null,
    };
  },
};
