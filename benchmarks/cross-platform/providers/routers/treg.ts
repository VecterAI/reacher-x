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
  requireSecret,
  sleepWithSignal,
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

const TREG_CALL = "https://treg.to/call/";

interface TregCallAccumulator {
  costUsd: number;
  servedByList: Set<string>;
  endpointsCalled: string[];
  lastStatus: number | null;
}

function readTregMeta(
  headers: Readonly<Record<string, string>>,
  body: Record<string, unknown> | null
): { costUsd: number; servedBy: string | null } {
  const tregMeta = asRecord(body?._treg);
  const micro =
    asFiniteNumber(headers["x-treg-cost-micro"]) ??
    asFiniteNumber(tregMeta?.charged_micro) ??
    0;
  const servedBy =
    asString(headers["x-treg-served-by"]) ?? asString(tregMeta?.served_by);
  return { costUsd: micro / 1_000_000, servedBy };
}

function extractDomainFromUrl(
  rawUrl: string | null | undefined
): string | null {
  if (!rawUrl) return null;
  const parsed = parseCandidateUrl(rawUrl);
  return parsed ? cleanHost(parsed.hostname) : null;
}

function cleanBodyObject(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "string" && value.trim()) cleaned[key] = value.trim();
    else if (typeof value === "number" || typeof value === "boolean") {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

function parseWebSearchUrls(
  body: Record<string, unknown> | null,
  seed: CrossPlatformSeed
): string[] {
  if (!body) return [];
  const output = asRecord(body.output);
  const raw = asRecord(body.raw);
  const candidates =
    (Array.isArray(output?.results) ? output.results : null) ??
    (Array.isArray(output?.rows) ? output.rows : null) ??
    (Array.isArray(raw?.results) ? raw.results : null) ??
    (Array.isArray(body.results) ? body.results : null) ??
    [];

  const urls: string[] = [];

  for (const item of candidates) {
    const rec = asRecord(item);
    if (!rec) continue;
    const url = asString(rec.url ?? rec.link ?? rec.page_url);
    if (url) urls.push(url);
    // Extract inline links only when the result URL itself belongs to the target seed site or first-party profile.
    if (url && isSeedOwnResult(url, seed)) {
      const textBlob = [
        asString(rec.snippet),
        asString(rec.text),
        asString(rec.passage),
      ]
        .filter(Boolean)
        .join(" ");
      urls.push(...extractUrlsFromText(textBlob));
    }
  }
  return urls;
}

export const tregAdapter: CrossPlatformAdapter = {
  id: "treg",
  async lookup(
    seed: CrossPlatformSeed,
    context: LookupContext
  ): Promise<LookupOutcome> {
    const token = requireSecret(
      context.secrets,
      CONTENDER_CATALOG.treg.envVar,
      CONTENDER_CATALOG.treg.displayName
    );
    const sleep = context.sleep ?? sleepWithSignal;
    const maxCostHeader = String(context.config.tregRouteMaxCostUsd);
    const startedAt = Date.now();
    const acc: TregCallAccumulator = {
      costUsd: 0,
      servedByList: new Set<string>(),
      endpointsCalled: [],
      lastStatus: null,
    };
    // Calls that failed (transport or non-2xx), as opposed to a successful
    // call that matched nothing.
    const failures: string[] = [];

    const callTreg = async (
      endpointId: string,
      options: Readonly<{
        method?: "GET" | "POST";
        body?: Record<string, unknown>;
        query?: Record<string, string>;
      }>
    ): Promise<Record<string, unknown> | null> => {
      const method = options.method ?? "POST";
      acc.endpointsCalled.push(`${method} ${endpointId}`);
      for (let attempt = 0; attempt < 2; attempt++) {
        throwIfStopped(context.signal);
        let exchange;
        try {
          exchange = await context.transport({
            step: `treg.${endpointId}`,
            method,
            url: `${TREG_CALL}${endpointId}`,
            query: options.query,
            headers:
              method === "POST"
                ? {
                    "content-type": "application/json",
                    "x-treg-route-max-cost": maxCostHeader,
                  }
                : {
                    "x-treg-route-max-cost": maxCostHeader,
                  },
            secretHeaders: { "x-treg-token": token },
            body: options.body ? cleanBodyObject(options.body) : undefined,
            timeoutMs: CONTENDER_CATALOG.treg.pollTimeoutMs,
          });
        } catch (error) {
          if (isTimeoutTransportError(error)) {
            throw error;
          }
          failures.push(
            `${endpointId}: ${error instanceof Error ? error.message : "failed"}`
          );
          return null;
        }

        acc.lastStatus = exchange.response.status;
        const body = asRecord(exchange.response.body);
        const meta = readTregMeta(exchange.response.headers, body);
        acc.costUsd += meta.costUsd;
        if (meta.servedBy) acc.servedByList.add(meta.servedBy);

        if (
          exchange.response.status === 401 ||
          exchange.response.status === 403
        ) {
          throw new Error("Treg authentication failed.");
        }
        if (exchange.response.status === 402) {
          throw new Error("Treg account balance insufficient.");
        }
        if (exchange.response.status === 429 && attempt === 0) {
          await sleep(
            parseRetryAfterMs(exchange.response.headers),
            context.signal
          );
          continue;
        }
        if (exchange.response.status >= 200 && exchange.response.status < 300) {
          return body;
        }
        failures.push(`${endpointId} HTTP ${exchange.response.status}`);
        return null;
      }
      return null;
    };

    let profiles: PlatformUrls = {};
    // Follow-up requests only send profiles valid for the entity kind; a
    // rejected claim stays in its slot for grading but is never a subject.
    const linkedinInput = () =>
      requestableProfileUrl("linkedin", profiles.linkedin, seed.kind);
    const xInput = () => requestableProfileUrl("x", profiles.x, seed.kind);
    const rawUrls = new Set<string>();
    let discoveredName: string | null = null;
    let roleOrIndustry: string | null = null;
    let locationOrHq: string | null = null;
    let bioOrDescription: string | null = null;
    let careerOrSize: string | null = null;
    let domainHint: string | null = null;

    const absorbStructured = (
      record: Record<string, unknown> | null,
      extraUrls: readonly string[] = []
    ) => {
      if (!record && extraUrls.length === 0) return;
      const out = record ? (asRecord(record.output) ?? record) : null;
      const { profiles: extracted, rawUrlsFound } = extractProfilesAndUrls(
        out,
        seed.kind,
        extraUrls
      );
      profiles = mergePlatformUrls(seed.kind, profiles, extracted);
      for (const u of rawUrlsFound) rawUrls.add(u);

      if (!out) return;
      discoveredName =
        discoveredName ??
        firstNonEmptyText(
          asString(out.full_name),
          asString(out.name),
          asString(out.company_name)
        );

      if (seed.kind === "person") {
        roleOrIndustry =
          roleOrIndustry ??
          firstNonEmptyText(
            [
              asString(out.job_title ?? out.title),
              asString(out.company ?? out.company_name),
            ]
              .filter(Boolean)
              .join(" at ") || null,
            asString(out.headline)
          );
        locationOrHq =
          locationOrHq ??
          firstNonEmptyText(
            asString(out.location),
            [asString(out.city), asString(out.country)]
              .filter(Boolean)
              .join(", ") || null
          );
        bioOrDescription =
          bioOrDescription ??
          firstNonEmptyText(
            asString(out.bio),
            asString(out.description),
            asString(out.summary),
            // treg.linkedin.user.profile puts the biography in `about`.
            asString(out.about),
            asString(out.headline)
          );
        const expArr = Array.isArray(out.experience) ? out.experience : [];
        const eduArr = Array.isArray(out.education) ? out.education : [];
        const expText = expArr
          .slice(0, 3)
          .map((e) => {
            const rec = asRecord(e);
            return rec
              ? [asString(rec.title), asString(rec.company ?? rec.company_name)]
                  .filter(Boolean)
                  .join(" at ")
              : "";
          })
          .filter(Boolean)
          .join("; ");
        const eduText = eduArr
          .slice(0, 2)
          .map((e) => {
            const rec = asRecord(e);
            return rec ? (asString(rec.school ?? rec.institution) ?? "") : "";
          })
          .filter(Boolean)
          .join("; ");
        careerOrSize =
          careerOrSize ??
          firstNonEmptyText([expText, eduText].filter(Boolean).join(" | "));
      } else {
        roleOrIndustry =
          roleOrIndustry ?? firstNonEmptyText(asString(out.industry));
        locationOrHq =
          locationOrHq ??
          firstNonEmptyText(
            asString(out.headquarters),
            asString(out.location),
            [asString(out.city), asString(out.country)]
              .filter(Boolean)
              .join(", ") || null
          );
        bioOrDescription =
          bioOrDescription ??
          firstNonEmptyText(asString(out.description), asString(out.summary));
        careerOrSize =
          careerOrSize ??
          firstNonEmptyText(
            // treg.companies.enrich: a headcount or range such as "11-50".
            asString(out.employees),
            asString(out.employee_range),
            asFiniteNumber(out.employee_count)?.toString() ?? null,
            asString(out.funding_stage)
          );
      }

      domainHint =
        domainHint ??
        extractDomainFromUrl(
          asString(out.domain ?? out.website ?? profiles.website)
        );
    };

    try {
      if (seed.kind === "person") {
        if (seed.seedType === "x") {
          const handle = normalizeXHandle(seed.seedValue);
          if (handle) {
            const xBody = await callTreg("treg.x.user.profile", {
              body: { username: handle },
            });
            const out = asRecord(xBody?.output) ?? xBody;
            const bioUrls = extractUrlsFromText(
              [
                asString(out?.bio),
                asString(out?.description),
                asString(out?.url),
              ]
                .filter(Boolean)
                .join(" ")
            );
            absorbStructured(xBody, bioUrls);
          }
          const webQuery = discoveredName
            ? `"${seed.seedValue}" OR ("${discoveredName}" ${domainHint ?? ""}) (linkedin.com/in OR github.com)`
            : `"${seed.seedValue}" (linkedin.com/in OR github.com)`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery.trim(), limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));

          if (linkedinInput() || (discoveredName && domainHint)) {
            const enrichBody = await callTreg("treg.people.enrich", {
              body: linkedinInput()
                ? { linkedin_url: linkedinInput() }
                : { full_name: discoveredName ?? "", domain: domainHint ?? "" },
            });
            absorbStructured(enrichBody);
          }
        } else if (seed.seedType === "linkedin") {
          const enrichBody = await callTreg("treg.people.enrich", {
            body: { linkedin_url: seed.seedValue },
          });
          absorbStructured(enrichBody);

          if (!discoveredName) {
            const liBody = await callTreg("treg.linkedin.user.profile", {
              body: { linkedin_url: seed.seedValue },
            });
            absorbStructured(liBody);
          }

          const webQuery = discoveredName
            ? `"${discoveredName}" ${domainHint ?? ""} (x.com OR github.com OR substack.com OR youtube.com)`
            : `"${seed.seedValue}"`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery.trim(), limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));
        } else if (seed.seedType === "github") {
          const slug = seed.seedValue.split("/").filter(Boolean).pop() ?? "";
          if (slug) {
            const ghBody = await callTreg("scrapecreators.x.v1-github-user", {
              method: "GET",
              query: { handle: slug },
            });
            const ghRec = asRecord(ghBody?.user) ?? ghBody;
            const ghUrls: string[] = [];
            const tw = asString(ghRec?.twitter_username);
            if (tw) ghUrls.push(`https://x.com/${tw}`);
            const blogUrl = asString(ghRec?.blog);
            if (blogUrl) ghUrls.push(blogUrl);
            ghUrls.push(...extractUrlsFromText(asString(ghRec?.bio)));
            absorbStructured(ghRec, ghUrls);
          }
          const webQuery = discoveredName
            ? `"${seed.seedValue}" OR ("${discoveredName}" "${slug}") (linkedin.com/in OR x.com)`
            : `"${seed.seedValue}" (linkedin.com/in OR x.com)`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery.trim(), limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));

          if (linkedinInput()) {
            const enrichBody = await callTreg("treg.people.enrich", {
              body: { linkedin_url: linkedinInput() },
            });
            absorbStructured(enrichBody);
          }
        } else if (seed.seedType === "email") {
          const resolveBody = await callTreg("treg.people.identity.resolve", {
            body: { email: seed.seedValue },
          });
          absorbStructured(resolveBody);

          const enrichBody = await callTreg("treg.people.enrich", {
            body: linkedinInput()
              ? { linkedin_url: linkedinInput() }
              : { email: seed.seedValue },
          });
          absorbStructured(enrichBody);

          const webQuery = discoveredName
            ? `"${seed.seedValue}" OR ("${discoveredName}" ${domainHint ?? ""}) (linkedin.com/in OR github.com OR x.com)`
            : `"${seed.seedValue}"`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery.trim(), limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));
        } else {
          // Web / blog / YouTube / other seed
          const searchBody = await callTreg("treg.web.search", {
            body: { q: `"${seed.seedValue}"`, limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));

          if (linkedinInput()) {
            const enrichBody = await callTreg("treg.people.enrich", {
              body: { linkedin_url: linkedinInput() },
            });
            absorbStructured(enrichBody);
          } else if (xInput()) {
            const handle = normalizeXHandle(xInput()!);
            if (handle) {
              const xBody = await callTreg("treg.x.user.profile", {
                body: { username: handle },
              });
              absorbStructured(xBody);
            }
          }
        }
      } else {
        // Company track
        if (seed.seedType === "linkedin") {
          const compBody = await callTreg("treg.companies.enrich", {
            body: { linkedin_url: seed.seedValue },
          });
          absorbStructured(compBody);

          if (!discoveredName) {
            const liComp = await callTreg("treg.linkedin.company.profile", {
              body: { linkedin_url: seed.seedValue },
            });
            absorbStructured(liComp);
          }

          const webQuery = discoveredName
            ? `"${discoveredName}" ${domainHint ?? ""} (x.com OR github.com OR blog OR youtube.com)`
            : `"${seed.seedValue}"`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery.trim(), limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));
        } else {
          const handle = normalizeXHandle(seed.seedValue);
          if (handle) {
            const xBody = await callTreg("treg.x.user.profile", {
              body: { username: handle },
            });
            const out = asRecord(xBody?.output) ?? xBody;
            const bioUrls = extractUrlsFromText(
              [
                asString(out?.bio),
                asString(out?.description),
                asString(out?.url),
              ]
                .filter(Boolean)
                .join(" ")
            );
            absorbStructured(xBody, bioUrls);
          }

          const companySearch = domainHint
            ? { domain: domainHint }
            : discoveredName
              ? { name: discoveredName }
              : null;
          if (companySearch) {
            const compBody = await callTreg("treg.companies.enrich", {
              body: companySearch,
            });
            absorbStructured(compBody);
          }

          const webQuery = domainHint
            ? `"${domainHint}" (linkedin.com/company OR github.com OR youtube.com)`
            : `"${seed.seedValue}" linkedin.com/company`;
          const searchBody = await callTreg("treg.web.search", {
            body: { q: webQuery, limit: 8, contents: true },
          });
          absorbStructured(null, parseWebSearchUrls(searchBody, seed));
        }
      }
    } catch (error) {
      // Cancellation goes to the runner's interruption handling, not into a
      // completed outcome.
      if (error instanceof LookupStop) throw error;
      if (isTimeoutTransportError(error)) {
        return errorOutcome("timeout", "Treg lookup timed out.", {
          durationMs: Date.now() - startedAt,
          costUsd: acc.costUsd,
          servedBy: [...acc.servedByList].join(", ") || null,
          endpointsCalled: acc.endpointsCalled,
          httpStatus: acc.lastStatus,
        });
      }
      return errorOutcome(
        "error",
        error instanceof Error ? error.message : "Treg lookup failed.",
        {
          durationMs: Date.now() - startedAt,
          costUsd: acc.costUsd,
          servedBy: [...acc.servedByList].join(", ") || null,
          endpointsCalled: acc.endpointsCalled,
          httpStatus: acc.lastStatus,
        }
      );
    }

    // Reclassify any extracted URLs that didn't get normalized into the target kind.
    const normalizedExtra = [...rawUrls].filter((u) => {
      const c = classifyProfileUrl(u, seed.kind);
      return c !== null && !c.kindMismatch;
    });
    const finalMerged = mergePlatformUrls(
      seed.kind,
      profiles,
      extractProfilesAndUrls(null, seed.kind, normalizedExtra).profiles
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
        `Treg calls failed: ${failures.join("; ")}.`,
        {
          durationMs: Date.now() - startedAt,
          costUsd: Number(acc.costUsd.toFixed(6)),
          servedBy: [...acc.servedByList].join(", ") || null,
          endpointsCalled: acc.endpointsCalled,
          httpStatus: acc.lastStatus,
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
      costUsd: Number(acc.costUsd.toFixed(6)),
      servedBy: [...acc.servedByList].join(", ") || null,
      endpointsCalled: acc.endpointsCalled,
      httpStatus: acc.lastStatus,
      errorMessage: null,
    };
  },
};
