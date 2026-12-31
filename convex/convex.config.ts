// convex/convex.config.ts
import { v } from "convex/values";
import { defineApp } from "convex/server";
import workflow from "@convex-dev/workflow/convex.config";
import agent from "@convex-dev/agent/convex.config";
import actionRetrier from "@convex-dev/action-retrier/convex.config";
import workpool from "@convex-dev/workpool/convex.config";
import rag from "@convex-dev/rag/convex.config";
import polar from "@convex-dev/polar/convex.config";
import migrations from "@convex-dev/migrations/convex.config";
import batchWorker from "@convex-dev/batch-worker/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config";
import aggregate from "@convex-dev/aggregate/convex.config";

const app = defineApp({
  env: {
    AVAILABLE_PLAN_OFFERS: v.optional(v.string()),
    AI_FAST_MODEL: v.optional(v.string()),
    AI_REASONING_MODEL: v.optional(v.string()),
    AI_AUTOCOMPLETE_MODEL: v.optional(v.string()),
    AI_ONBOARDING_MODEL: v.optional(v.string()),
    INLINE_AUTOCOMPLETE_ENABLED: v.optional(v.string()),
    AI_SETUP_AGENT_MODEL: v.optional(v.string()),
    AI_MAIN_AGENT_MODEL: v.optional(v.string()),
    AI_OUTREACH_AGENT_MODEL: v.optional(v.string()),
    AI_VISION_MODEL: v.optional(v.string()),
    AI_TEXT_EMBEDDING_MODEL: v.optional(v.string()),
    AI_JEV_MODEL: v.optional(v.string()),
    JEV_PREFILTER_MODE: v.optional(
      v.union(v.literal("off"), v.literal("shadow"), v.literal("enforce"))
    ),
    // Off by default: replaces the two-step prospecting keyword/query planning
    // calls with a single fast 1-shot candidate pool filtered by Jev.
    DISCOVERY_FAST_QUERY_GEN_ENABLED: v.optional(v.string()),
    // Emergency brake: stops recovery/retry crons and the tenant dispatcher
    // from starting autonomous background work without a redeploy.
    PAUSE_AUTONOMOUS_JOBS: v.optional(v.string()),
    // Development benchmark only: comma-separated workspace IDs whose learned
    // context is withheld (see lib/benchmarkLearningControl.ts).
    BENCHMARK_LEARNING_OFF_WORKSPACE_IDS: v.optional(v.string()),
    // Development benchmark only: JSON workflow and worker pool limits for the
    // Starter plan (see lib/benchmarkConcurrency.ts).
    BENCHMARK_POOL_LIMITS: v.optional(v.string()),
    // Development benchmark only: most LinkdAPI calls enrichment's keyword
    // post search may make per benchmark workspace cycle (see
    // lib/benchmarkLinkdApiCap.ts).
    BENCHMARK_KEYWORD_POST_SEARCH_LIMIT: v.optional(v.string()),
    // Development benchmark only: the workspace a benchmark step is stopping;
    // while set, every LinkdAPI reservation is refused (see
    // lib/benchmarkLinkdApiCap.ts).
    BENCHMARK_HALTED_WORKSPACE_ID: v.optional(v.string()),
    // Development benchmark only: most matches a benchmark workspace's cycle
    // qualifies before further qualification is parked at the plan-limit gate
    // (see lib/benchmarkMatchLimit.ts).
    BENCHMARK_MATCH_LIMIT_PER_CYCLE: v.optional(v.string()),
    // Development benchmark only: most matches a benchmark workspace qualifies
    // across all its cycles; once reached, no further cycle runs (see
    // lib/benchmarkMatchLimit.ts).
    BENCHMARK_MATCH_LIMIT_PER_QUERY: v.optional(v.string()),
    OPENROUTER_ROUTING_PRESET: v.optional(
      v.union(v.literal("current"), v.literal("cost_optimized"))
    ),
    PROSPECTING_AUTO_RESCHEDULE: v.optional(v.string()),
    PROSPECTING_RESCHEDULE_INTERVAL_MINUTES: v.optional(v.string()),
    PROSPECTING_BOOTSTRAP_READY_TARGET: v.optional(v.string()),
    PROSPECTING_BOOTSTRAP_INTERVAL_MINUTES: v.optional(v.string()),
    PROSPECTING_BOOTSTRAP_MAX_CYCLES: v.optional(v.string()),
    PROSPECTING_BOOTSTRAP_NO_PROGRESS_TIMEOUT_MINUTES: v.optional(v.string()),
    PROSPECTING_BOOTSTRAP_PENDING_QUALIFICATION_YIELD_PERCENT: v.optional(
      v.string()
    ),
    PROSPECTING_SEED_KEYWORDS_PER_CYCLE: v.optional(v.string()),
    PROSPECTING_SOCIAL_QUERIES_PER_CYCLE: v.optional(v.string()),
    PROSPECTING_TWITTER_SEARCH_BATCH: v.optional(v.string()),
    PROSPECTING_TWITTER_SEARCH_PAGES_PER_QUERY: v.optional(v.string()),
    PROSPECTING_TWITTER_SEARCH_LOOKBACK_DAYS: v.optional(v.string()),
    PROSPECTING_LINKEDIN_POST_SEARCH_BATCH: v.optional(v.string()),
    PROSPECTING_LINKEDIN_PEOPLE_SEARCH_BATCH: v.optional(v.string()),
    PROSPECTING_RECOVERY_BASE_DELAY_MINUTES: v.optional(v.string()),
    PROSPECTING_RECOVERY_MAX_DELAY_MINUTES: v.optional(v.string()),
    PROSPECTING_RECOVERY_JITTER_MINUTES: v.optional(v.string()),
    PROSPECTING_AI_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    PROSPECTING_AI_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    PROSPECTING_PROVIDER_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    PROSPECTING_PROVIDER_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    PROSPECTING_AUXILIARY_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    PROSPECTING_AUXILIARY_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    PROSPECTING_RETRY_BACKOFF_BASE: v.optional(v.string()),
    SOCIALAPI_REQUESTS_PER_MINUTE: v.optional(v.string()),
    SOCIALAPI_TARGET_REQUESTS_PER_MINUTE: v.optional(v.string()),
    SOCIALAPI_BUDGET_RESERVATION_MAX_ATTEMPTS: v.optional(v.string()),
    SOCIALAPI_OCC_RETRY_BASE_MS: v.optional(v.string()),
    SOCIALAPI_OCC_RETRY_JITTER_MS: v.optional(v.string()),
    LINKDAPI_REQUESTS_PER_MINUTE: v.optional(v.string()),
    LINKDAPI_TARGET_REQUESTS_PER_MINUTE: v.optional(v.string()),
    LINKDAPI_BUDGET_RESERVATION_MAX_ATTEMPTS: v.optional(v.string()),
    LINKDAPI_OCC_RETRY_BASE_MS: v.optional(v.string()),
    LINKDAPI_OCC_RETRY_JITTER_MS: v.optional(v.string()),
    QUALIFICATION_MAX_PARALLELISM: v.optional(v.string()),
    QUALIFICATION_CHECKS_PER_CYCLE: v.optional(v.string()),
    QUALIFICATION_EARLY_STOP_MIN_CHECKS: v.optional(v.string()),
    QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT: v.optional(v.string()),
    QUALIFICATION_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    QUALIFICATION_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    ENRICHMENT_MAX_PARALLELISM: v.optional(v.string()),
    ENRICHMENT_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    ENRICHMENT_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    // Hours during which stored LinkedIn qualification/enrichment evidence
    // (profile + recent posts) is reused before falling back to live reads.
    LINKEDIN_EVIDENCE_FRESHNESS_HOURS: v.optional(v.string()),
    // Maximum LinkedIn finance keyword post-search provider calls per prospect
    // during enrichment (0 disables extra finance post searches; default 3).
    LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS: v.optional(v.string()),
    OUTREACH_PLAN_MAX_PARALLELISM: v.optional(v.string()),
    OUTREACH_PLAN_RETRY_MAX_ATTEMPTS: v.optional(v.string()),
    OUTREACH_PLAN_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    WORKPOOL_RETRY_BACKOFF_BASE: v.optional(v.string()),
    // Bounds for retried provider actions (LinkedIn/Twitter evidence search,
    // enrichment, monitors). The retrier retries a failed action up to
    // PROVIDER_ACTION_RETRY_MAX_FAILURES times with exponential backoff; the
    // inner search actions stop paginating after PROVIDER_SEARCH_MAX_RUNTIME_MS
    // so a slow provider can never pin an action (and its GB-hours) open.
    PROVIDER_ACTION_RETRY_MAX_FAILURES: v.optional(v.string()),
    PROVIDER_ACTION_RETRY_INITIAL_BACKOFF_MS: v.optional(v.string()),
    PROVIDER_ACTION_RETRY_BASE: v.optional(v.string()),
    PROVIDER_SEARCH_MAX_RUNTIME_MS: v.optional(v.string()),
    PROVIDER_CIRCUIT_PROBE_INTERVAL_SECONDS: v.optional(v.string()),
    PROVIDER_CIRCUIT_PROBE_LEASE_SECONDS: v.optional(v.string()),
    PROVIDER_TRANSIENT_FAILURES_BEFORE_OPEN: v.optional(v.string()),
    PROVIDER_RATE_LIMIT_RETRY_SECONDS: v.optional(v.string()),
    PROVIDER_TRANSIENT_RETRY_SECONDS: v.optional(v.string()),
  },
});

// Register Convex components
app.use(workflow);
app.use(agent);
app.use(actionRetrier);
app.use(migrations);
app.use(batchWorker, { env: { LOG_LEVEL: "REPORT" } });
app.use(rateLimiter);
app.use(aggregate, { name: "fitScoreHistogramAggregate" });
app.use(aggregate, { name: "workspaceReportingAggregate" });
// Workpools for throttling (prevents OCC errors on rate limit table)
app.use(workpool, { name: "qualificationPool" });
app.use(workpool, { name: "enrichmentPool" });
app.use(workpool, { name: "previewQualificationPool" });
app.use(workpool, { name: "previewEnrichmentPool" });
app.use(workpool, { name: "outreachPlanPool" });
app.use(workpool, { name: "memoryEvaluationPool" });
// Consolidated execution pool used when tenant-fair scheduling is enforced.
app.use(workpool, { name: "tenantExecutionPool" });
// RAG for semantic search in outreach
app.use(rag);
// Polar for subscription payments
app.use(polar);

export default app;
