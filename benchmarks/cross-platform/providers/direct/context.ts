import { CONTENDER_CATALOG } from "../catalog";
import {
  asFiniteNumber,
  asRecord,
  asString,
  buildContextExample,
  buildDiscoveryPrompt,
  buildPersonDepth,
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

const ENRICH_URL = "https://api.context.dev/v1/people/enrich";
const ANSWERS_URL = "https://api.context.dev/v1/web/answers";
const USD_PER_CREDIT = 0.002;

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "hey.com",
]);

function isFreeEmailSeed(seed: CrossPlatformSeed): boolean {
  if (seed.seedType !== "email") return false;
  const domain = seed.seedValue.split("@")[1]?.toLowerCase() ?? "";
  return FREE_EMAIL_DOMAINS.has(domain);
}

function buildEnrichPayload(seed: CrossPlatformSeed): Record<string, unknown> {
  if (seed.seedType === "email") {
    return { email: seed.seedValue };
  }
  return { social_urls: [seed.seedValue] };
}

function formatRole(roleRaw: unknown): string | null {
  const role = asRecord(roleRaw);
  if (!role) return null;
  const title = asString(role.title);
  const org = asRecord(role.organization);
  const company = asString(org?.name ?? role.company);
  return [title, company].filter(Boolean).join(" at ") || null;
}

function formatLocation(locRaw: unknown): string | null {
  if (typeof locRaw === "string") return firstNonEmptyText(locRaw);
  const loc = asRecord(locRaw);
  if (!loc) return null;
  return (
    asString(loc.display) ??
    ([asString(loc.city), asString(loc.region), asString(loc.country)]
      .filter(Boolean)
      .join(", ") ||
      null)
  );
}

function formatListItems(
  itemsRaw: unknown,
  keys: readonly string[]
): string | null {
  if (!Array.isArray(itemsRaw)) return null;
  const labels: string[] = [];
  for (const item of itemsRaw.slice(0, 4)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const parts = keys
      .map((k) => {
        const val = rec[k];
        if (typeof val === "string") return asString(val);
        const nested = asRecord(val);
        return nested ? asString(nested.name) : null;
      })
      .filter((v): v is string => v !== null);
    if (parts.length > 0) labels.push(parts.join(" at "));
  }
  return labels.length > 0 ? labels.join("; ") : null;
}

/**
 * Usage Context.dev reports for a call: `key_metadata.credits_consumed` in the
 * body, then the `X-Credits-Used` header, then the legacy `credits_used`.
 * An explicit zero is kept; null means nothing was reported.
 */
function readReportedCredits(
  body: Record<string, unknown> | null,
  headers: Readonly<Record<string, string>>
): number | null {
  const header = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "x-credits-used"
  )?.[1];
  return (
    asFiniteNumber(asRecord(body?.key_metadata)?.credits_consumed) ??
    asFiniteNumber(header) ??
    asFiniteNumber(body?.credits_used)
  );
}

function parseAnswersObject(
  body: Record<string, unknown>
): Record<string, unknown> | null {
  // Context.dev returns the structured answer in `json_content` (an object,
  // or a JSON string); null there is an explicit "nothing found". The other
  // names are older shapes, kept for saved exchanges.
  const candidate =
    "json_content" in body
      ? body.json_content
      : (body.answer ?? body.data ?? body.result);
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      return asRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  const obj = asRecord(candidate);
  if (obj) return obj;
  // Fall back to checking direct profile fields on root response.
  if (
    "linkedin_url" in body ||
    "x_url" in body ||
    "full_name" in body ||
    "company_name" in body
  ) {
    return body;
  }
  return null;
}

export const contextAdapter: CrossPlatformAdapter = {
  id: "context",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const apiKey = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.context.envVar,
      CONTENDER_CATALOG.context.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const startedAt = Date.now();
    const endpointsCalled: string[] = [];
    // Credits reported by people/enrich when it misses and we fall through.
    let enrichCredits = 0;

    // Step 1: Try /v1/people/enrich for eligible person seeds under hybrid strategy.
    const tryEnrich =
      seed.kind === "person" &&
      context.config.contextStrategy === "hybrid" &&
      !isFreeEmailSeed(seed);

    if (tryEnrich) {
      endpointsCalled.push("POST /v1/people/enrich");
      throwIfStopped(context.signal);
      let exchange;
      try {
        exchange = await context.transport({
          step: "context.people.enrich",
          method: "POST",
          url: ENRICH_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          body: buildEnrichPayload(seed),
          timeoutMs: 60_000,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome(
            "timeout",
            "Context.dev people/enrich timed out.",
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
        return errorOutcome("error", "Context.dev authentication failed.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 402) {
        return errorOutcome("error", "Context.dev credits exhausted.", {
          durationMs: Date.now() - startedAt,
          credits: 0,
          costUsd: 0,
          endpointsCalled,
          httpStatus: status,
        });
      }

      if (status >= 200 && status < 300 && body) {
        const match = asRecord(body.match);
        const matchStatus = asString(match?.status);
        const person = asRecord(match?.person);
        if (matchStatus === "candidate" && person) {
          const nameObj = asRecord(person.name);
          const fullName =
            asString(nameObj?.full) ??
            ([asString(nameObj?.first), asString(nameObj?.last)]
              .filter(Boolean)
              .join(" ") ||
              null);
          const { profiles, rawUrlsFound } = extractProfilesAndUrls(
            person,
            "person"
          );
          const career = [
            formatListItems(person.experience, [
              "title",
              "organization",
              "company",
            ]),
            formatListItems(person.education, [
              "degree",
              "institution",
              "school",
            ]),
          ]
            .filter(Boolean)
            .join(" | ");
          const depth = buildPersonDepth({
            currentRole: formatRole(person.current_role),
            location: formatLocation(person.location),
            bio: asString(person.bio),
            careerOrEducation: career || null,
          });
          const credits =
            readReportedCredits(body, exchange.response.headers) ?? 20;
          return {
            status:
              countDiscoveredProfiles(profiles) > 0 || fullName !== null
                ? "found"
                : "not_found",
            discoveredName: fullName,
            profiles,
            rawUrlsFound,
            depth,
            durationMs: Date.now() - startedAt,
            credits,
            costUsd: Number((credits * USD_PER_CREDIT).toFixed(6)),
            servedBy: null,
            endpointsCalled,
            httpStatus: status,
            errorMessage: null,
          };
        }
      }
      // On not_found (0 credits) or free-email 422 (0 credits), fall through to Web Answers.
      enrichCredits = readReportedCredits(body, exchange.response.headers) ?? 0;
    }

    // Step 2: Structured web research via /v1/web/answers.
    const mode = context.config.contextMode;
    const answersCredits = mode === "ultra" ? 100 : 10;
    endpointsCalled.push(`POST /v1/web/answers (${mode})`);

    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfStopped(context.signal);
      let exchange;
      try {
        exchange = await context.transport({
          step: "context.web.answers",
          method: "POST",
          url: ANSWERS_URL,
          headers: { "content-type": "application/json" },
          secretHeaders: { authorization: `Bearer ${apiKey}` },
          body: {
            task: buildDiscoveryPrompt(seed),
            mode,
            json_format: buildContextExample(seed.kind),
          },
          timeoutMs: CONTENDER_CATALOG.context.pollTimeoutMs,
        });
      } catch (error) {
        if (isTimeoutTransportError(error)) {
          return errorOutcome("timeout", "Context.dev answers timed out.", {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
          });
        }
        throw error;
      }

      const status = exchange.response.status;
      if (status === 401 || status === 403) {
        return errorOutcome("error", "Context.dev authentication failed.", {
          durationMs: Date.now() - startedAt,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 402) {
        return errorOutcome("error", "Context.dev credits exhausted.", {
          durationMs: Date.now() - startedAt,
          credits: 0,
          costUsd: 0,
          endpointsCalled,
          httpStatus: status,
        });
      }
      if (status === 429 && attempt < 2) {
        await sleep(
          parseRetryAfterMs(exchange.response.headers),
          context.signal
        );
        continue;
      }
      if (status === 504) {
        return errorOutcome(
          "timeout",
          "Context.dev answers returned 504 timeout.",
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }
      const body = asRecord(exchange.response.body);
      if (status === 500) {
        // Context.dev documents 500 INTERNAL_ERROR for upstream failures, so
        // an outage must not read as a run of completed misses. It is not
        // billed.
        const detail = asString(body?.message) ?? asString(body?.error);
        return errorOutcome(
          "error",
          `Context.dev answers returned HTTP 500${detail ? `: ${detail}` : "."}`,
          {
            durationMs: Date.now() - startedAt,
            credits: 0,
            costUsd: 0,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      if (status < 200 || status >= 300 || !body) {
        return errorOutcome(
          "error",
          asString(body?.message) ?? `Context.dev returned HTTP ${status}.`,
          {
            durationMs: Date.now() - startedAt,
            endpointsCalled,
            httpStatus: status,
          }
        );
      }

      const answer = parseAnswersObject(body);
      // A successful answer is billed whether or not it holds a usable
      // profile; the mode's rate applies only when no usage was reported.
      const creditsUsed =
        enrichCredits +
        (readReportedCredits(body, exchange.response.headers) ??
          answersCredits);

      if (!answer) {
        return {
          status: "not_found",
          discoveredName: null,
          profiles: {},
          rawUrlsFound: [],
          depth: null,
          durationMs: Date.now() - startedAt,
          credits: creditsUsed,
          costUsd: Number((creditsUsed * USD_PER_CREDIT).toFixed(6)),
          servedBy: null,
          endpointsCalled,
          httpStatus: status,
          errorMessage: null,
        };
      }

      const discoveredName = firstNonEmptyText(
        asString(answer.full_name),
        asString(answer.company_name),
        asString(answer.name)
      );
      const { profiles, rawUrlsFound } = extractProfilesAndUrls(
        answer,
        seed.kind
      );
      const depth = depthFromStructuredRecord(seed.kind, answer);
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
        costUsd: Number((creditsUsed * USD_PER_CREDIT).toFixed(6)),
        servedBy: null,
        endpointsCalled,
        httpStatus: status,
        errorMessage: null,
      };
    }

    return errorOutcome("error", "Context.dev exhausted rate-limit retries.", {
      durationMs: Date.now() - startedAt,
      endpointsCalled,
    });
  },
};
