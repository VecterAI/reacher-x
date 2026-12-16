import type {
  CrossPlatformEntity,
  ProviderCategory,
  ProviderId,
} from "../setup/schema";

export type ContenderTrackSupport = Readonly<{
  supported: boolean;
  reason?: string;
}>;

export type ContenderSpec = Readonly<{
  id: ProviderId;
  displayName: string;
  category: ProviderCategory;
  tracks: Readonly<{
    person: ContenderTrackSupport;
    company: ContenderTrackSupport;
  }>;
  envVar: string;
  docsUrl: string;
  maxConcurrency: number;
  pollTimeoutMs: number;
  defaultUnitLabel: string;
  estimatedUsdPerCall: number;
  notes: string;
}>;

export const CONTENDER_CATALOG: Readonly<Record<ProviderId, ContenderSpec>> = {
  happenstance: {
    id: "happenstance",
    displayName: "Happenstance",
    category: "purpose_built",
    tracks: {
      person: { supported: true },
      company: {
        supported: false,
        reason: "People-focused research API; company research unsupported.",
      },
    },
    envVar: "HAPPENSTANCE_API_KEY",
    docsUrl: "https://docs.happenstance.ai/api-reference/create-research",
    maxConcurrency: 4,
    pollTimeoutMs: 180_000,
    defaultUnitLabel: "research_credit",
    estimatedUsdPerCall: 0.1,
    notes:
      "POST /v1/research + GET /v1/research/{id} (1 credit per completed person run; balance checked via GET /v1/usage).",
  },
  sixtyfour: {
    id: "sixtyfour",
    displayName: "Sixtyfour (via Treg)",
    category: "purpose_built",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "TREG_TOKEN",
    docsUrl:
      "https://docs.sixtyfour.ai/api-reference/enrichment/lead-intelligence-async",
    maxConcurrency: 4,
    pollTimeoutMs: 180_000,
    defaultUnitLabel: "treg_sixtyfour_call",
    estimatedUsdPerCall: 0.3,
    notes:
      "Treg sixtyfour.people.intelligence.start / sixtyfour.companies.intelligence.start ($0.09 micro, $0.30 low; polled free via sixtyfour.jobs.get).",
  },
  context: {
    id: "context",
    displayName: "Context.dev",
    category: "purpose_built",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "CONTEXT_DEV_API_KEY",
    docsUrl: "https://docs.context.dev/people/enrich",
    maxConcurrency: 2,
    pollTimeoutMs: 120_000,
    defaultUnitLabel: "context_credit",
    estimatedUsdPerCall: 0.03,
    notes:
      "POST /v1/people/enrich (20 credits matched, 0 on not_found) + POST /v1/web/answers json_format (fast 10 credits = $0.02, ultra 100 credits = $0.20).",
  },
  exa: {
    id: "exa",
    displayName: "Exa Deep",
    category: "web_research",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "EXA_API_KEY",
    docsUrl: "https://exa.ai/docs/reference/search",
    maxConcurrency: 4,
    pollTimeoutMs: 90_000,
    defaultUnitLabel: "exa_deep_search",
    estimatedUsdPerCall: 0.015,
    notes:
      "POST /search with type=deep and 10-field outputSchema; costDollars.total reported directly.",
  },
  firecrawl: {
    id: "firecrawl",
    displayName: "Firecrawl Agent",
    category: "web_research",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "FIRECRAWL_API_KEY",
    docsUrl: "https://docs.firecrawl.dev/features/agent",
    maxConcurrency: 2,
    pollTimeoutMs: 180_000,
    defaultUnitLabel: "firecrawl_credit",
    estimatedUsdPerCall: 0.08,
    notes:
      "POST /v2/agent with maxCredits cap (default 15 credits/run) + GET /v2/agent/{id}, or /v2/search with CROSS_FIRECRAWL_MODE=search.",
  },
  parallel: {
    id: "parallel",
    displayName: "Parallel Task",
    category: "web_research",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "PARALLEL_API_KEY",
    docsUrl: "https://docs.parallel.ai/task-api/task-quickstart",
    maxConcurrency: 5,
    pollTimeoutMs: 600_000,
    defaultUnitLabel: "parallel_task",
    estimatedUsdPerCall: 0.025,
    notes:
      "POST /v1/tasks/runs + GET /v1/tasks/runs/{id}/result (base=$0.01/run, core=$0.025/run; failed runs free).",
  },
  treg: {
    id: "treg",
    displayName: "Treg Router",
    category: "tool_router",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "TREG_TOKEN",
    docsUrl: "https://treg.to/llms.txt",
    maxConcurrency: 4,
    pollTimeoutMs: 90_000,
    defaultUnitLabel: "treg_routed_usd",
    estimatedUsdPerCall: 0.03,
    notes:
      "Native treg.x.user.profile, treg.people.enrich, treg.people.identity.resolve, treg.companies.enrich, treg.linkedin.*, treg.web.search bounded by X-Treg-Route-Max-Cost.",
  },
  monid: {
    id: "monid",
    displayName: "Monid Router",
    category: "tool_router",
    tracks: {
      person: { supported: true },
      company: { supported: true },
    },
    envVar: "MONID_API_KEY",
    docsUrl: "https://api.monid.ai/v1/discover",
    maxConcurrency: 3,
    pollTimeoutMs: 600_000,
    defaultUnitLabel: "monid_routed_usd",
    estimatedUsdPerCall: 0.08,
    notes:
      "Live /v1/discover + /v1/inspect preflight followed by /v1/run across orbit/v3/search, datalegion, scrapecreators, litescrape, and search1api.",
  },
};

export function contenderSupportsEntity(
  providerId: ProviderId,
  entity: Pick<CrossPlatformEntity, "kind">
): boolean {
  const spec = CONTENDER_CATALOG[providerId];
  return entity.kind === "company"
    ? spec.tracks.company.supported
    : spec.tracks.person.supported;
}
