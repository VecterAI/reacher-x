import assert from "node:assert/strict";
import test from "node:test";
import {
  recordingTransport,
  type Exchange,
  type HttpRequest,
  type Transport,
} from "../../core/calls/http";
import {
  extractProfilesAndUrls,
  LookupStop,
  mergePlatformUrls,
  readCrossPlatformConfig,
  type LookupContext,
} from "../../cross-platform/providers/outcome";
import { contextAdapter } from "../../cross-platform/providers/direct/context";
import { exaAdapter } from "../../cross-platform/providers/direct/exa";
import {
  clearFirecrawlKeyState,
  firecrawlAdapter,
} from "../../cross-platform/providers/direct/firecrawl";
import {
  clearHappenstanceKeyState,
  happenstanceAdapter,
} from "../../cross-platform/providers/direct/happenstance";
import { parallelAdapter } from "../../cross-platform/providers/direct/parallel";
import {
  clearMonidPreflightCache,
  monidAdapter,
} from "../../cross-platform/providers/routers/monid";
import { sixtyfourAdapter } from "../../cross-platform/providers/routers/sixtyfour";
import { tregAdapter } from "../../cross-platform/providers/routers/treg";
import type { CrossPlatformSeed } from "../../cross-platform/setup/schema";

const FAKE_SECRETS = {
  HAPPENSTANCE_API_KEY: "syn-secret-hs-key",
  TREG_TOKEN: "syn-secret-treg-token",
  CONTEXT_DEV_API_KEY: "syn-secret-context-key",
  EXA_API_KEY: "syn-secret-exa-key",
  FIRECRAWL_API_KEY: "syn-secret-firecrawl-key",
  PARALLEL_API_KEY: "syn-secret-parallel-key",
  MONID_API_KEY: "syn-secret-monid-key",
};

const PERSON_X_SEED: CrossPlatformSeed = {
  entityId: "syn-alice",
  kind: "person",
  seedType: "x",
  seedPlatform: "x",
  tier: "medium",
  seedValue: "https://x.com/synalice",
};

const COMPANY_LI_SEED: CrossPlatformSeed = {
  entityId: "syn-acme",
  kind: "company",
  seedType: "linkedin",
  seedPlatform: "linkedin",
  tier: "easy",
  seedValue: "https://www.linkedin.com/company/syn-acme",
};

function buildQueuedContext(
  responder: (
    req: HttpRequest,
    index: number
  ) => { status: number; body: unknown; headers?: Record<string, string> },
  envOverrides: Record<string, string> = {}
): {
  context: LookupContext;
  requests: HttpRequest[];
  recorded: Exchange[];
} {
  const requests: HttpRequest[] = [];
  const recorded: Exchange[] = [];
  let idx = 0;

  const base: Transport = async (req) => {
    requests.push(req);
    const res = responder(req, idx++);
    // Record what the live transport records: non-secret headers are kept,
    // secretHeaders never are. A key moved into `headers` must show up here.
    return {
      step: req.step,
      request: {
        method: req.method,
        url: req.url,
        body: req.body,
        ...(req.headers ? { headers: { ...req.headers } } : {}),
      },
      response: {
        status: res.status,
        body: res.body,
        headers: res.headers ?? {},
      },
      latencyMs: 5,
    };
  };

  return {
    requests,
    recorded,
    context: {
      transport: recordingTransport(base, (ex) => {
        recorded.push(ex);
      }),
      secrets: FAKE_SECRETS,
      config: readCrossPlatformConfig(envOverrides),
      sleep: async () => {},
    },
  };
}

function assertNoSecretsLeaked(recorded: readonly Exchange[]) {
  const serialized = JSON.stringify(recorded);
  for (const val of Object.values(FAKE_SECRETS)) {
    assert.ok(
      !serialized.includes(val),
      `Recorded exchange leaked secret ${val}`
    );
  }
}

test("happenstance polls to COMPLETED, rejects company track, and handles FAILED_AMBIGUOUS", async () => {
  const { context, recorded } = buildQueuedContext((req) => {
    if (req.url === "https://api.happenstance.ai/v1/research") {
      return { status: 200, body: { id: "res-123" } };
    }
    if (req.url === "https://api.happenstance.ai/v1/research/res-123") {
      return {
        status: 200,
        body: {
          id: "res-123",
          status: "COMPLETED",
          profile: {
            person_metadata: {
              full_name: "Synthetic Alice",
              profile_urls: [
                "https://www.linkedin.com/in/syn-alice/",
                "https://github.com/synalice",
              ],
              current_locations: ["San Francisco, CA"],
              tagline: "Founder and distributed systems engineer.",
            },
            employment: [
              { title: "Founder", company: "SynLabs", is_current: true },
            ],
            education: [{ school: "State University", degree: "B.S." }],
          },
        },
      };
    }
    return { status: 404, body: null };
  });

  const outcome = await happenstanceAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(
    outcome.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );
  assert.equal(outcome.profiles.github, "https://github.com/synalice");
  assert.equal(outcome.credits, 1);
  assert.equal(outcome.costUsd, null);
  assert.equal(
    (outcome.depth as { currentRole?: string | null })?.currentRole,
    "Founder at SynLabs"
  );
  assertNoSecretsLeaked(recorded);

  await assert.rejects(
    () => happenstanceAdapter.lookup(COMPANY_LI_SEED, context),
    LookupStop
  );

  const ambig = buildQueuedContext((req) =>
    req.url.endsWith("/research")
      ? { status: 200, body: { id: "res-ambig" } }
      : { status: 200, body: { id: "res-ambig", status: "FAILED_AMBIGUOUS" } }
  );
  const ambigRes = await happenstanceAdapter.lookup(
    PERSON_X_SEED,
    ambig.context
  );
  assert.equal(ambigRes.status, "not_found");
  assert.equal(ambigRes.credits, 0);
});

test("sixtyfour polls Treg tasks by call id, including a 200 RUNNING start, and sums treg cost", async () => {
  let polls = 0;
  const { context, requests, recorded } = buildQueuedContext((req) => {
    if (req.url.endsWith("sixtyfour.people.intelligence.start")) {
      // Treg answers the start with 200, the job in capitals, and the call
      // id it polls by in a header.
      return {
        status: 200,
        headers: {
          "x-treg-call-id": "call-sf-1",
          "x-treg-cost-micro": "300000",
        },
        body: { task_id: "job-sf-1", status: "RUNNING" },
      };
    }
    if (req.url === "https://treg.to/tasks/call-sf-1") {
      polls += 1;
      if (polls === 1) {
        return { status: 200, body: { status: "RUNNING" } };
      }
      return {
        status: 200,
        body: {
          status: "completed",
          charge_credits: 1,
          result: {
            structured_data: {
              full_name: "Synthetic Alice",
              linkedin_url: "https://www.linkedin.com/in/syn-alice",
              website_url: "https://synalice.example.invalid",
              current_role: "CTO at SynCo",
              location: "Austin, TX",
              bio: "Systems architect working on streaming pipelines.",
              career_or_education: "Ex-Staff at CloudExample",
            },
          },
        },
      };
    }
    return { status: 404, body: null };
  });

  const outcome = await sixtyfourAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(outcome.costUsd, 0.3);
  assert.equal(outcome.credits, 1);
  assert.equal(
    outcome.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );
  assert.equal(outcome.profiles.website, "https://synalice.example.invalid");
  assert.ok(requests.some((r) => r.url === "https://treg.to/tasks/call-sf-1"));
  assertNoSecretsLeaked(recorded);
});

test("context uses social_urls on people/enrich and falls back to web/answers json_format on miss or free email", async () => {
  const enrichHit = buildQueuedContext((req) => {
    assert.equal(req.url, "https://api.context.dev/v1/people/enrich");
    const body = req.body as Record<string, unknown>;
    assert.deepEqual(body.social_urls, [PERSON_X_SEED.seedValue]);
    assert.equal("socials_urls" in body, false);
    return {
      status: 200,
      body: {
        match: {
          status: "candidate",
          score: 92,
          person: {
            name: { full: "Synthetic Alice" },
            social_urls: ["https://www.linkedin.com/in/syn-alice"],
            website_urls: ["https://synalice.example.invalid"],
            bio: "Building open source tools for founders.",
            location: { display: "New York, NY" },
            current_role: { title: "CEO", organization: { name: "SynCo" } },
          },
        },
      },
    };
  });
  const hitRes = await contextAdapter.lookup(PERSON_X_SEED, enrichHit.context);
  assert.equal(hitRes.status, "found");
  assert.equal(hitRes.credits, 20);
  assert.equal(hitRes.costUsd, 0.04);
  assert.equal(
    hitRes.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );

  const fallback = buildQueuedContext((req) => {
    if (req.url.endsWith("/people/enrich")) {
      return { status: 200, body: { match: { status: "not_found" } } };
    }
    assert.equal(req.url, "https://api.context.dev/v1/web/answers");
    const body = req.body as Record<string, unknown>;
    assert.equal(body.mode, "fast");
    const jf = body.json_format as Record<string, unknown>;
    assert.equal(typeof jf.linkedin_url, "string");
    return {
      status: 200,
      body: {
        json_content: {
          full_name: "Synthetic Alice",
          linkedin_url: "https://www.linkedin.com/in/syn-alice-fallback",
          github_url: "https://github.com/synalice",
        },
        key_metadata: { credits_consumed: 10 },
      },
    };
  });
  const fbRes = await contextAdapter.lookup(PERSON_X_SEED, fallback.context);
  assert.equal(fbRes.status, "found");
  assert.equal(fbRes.credits, 10);
  assert.equal(fbRes.costUsd, 0.02);
  assert.equal(
    fbRes.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice-fallback"
  );
  assertNoSecretsLeaked(fallback.recorded);

  // A billed answer with nothing usable still records the reported usage.
  const emptyAnswer = buildQueuedContext(
    () => ({
      status: 200,
      headers: { "x-credits-used": "10" },
      body: { json_content: null },
    }),
    { CROSS_CONTEXT_STRATEGY: "answers" }
  );
  const emptyRes = await contextAdapter.lookup(
    COMPANY_LI_SEED,
    emptyAnswer.context
  );
  assert.equal(emptyRes.status, "not_found");
  assert.equal(emptyRes.credits, 10);
  assert.equal(emptyRes.costUsd, 0.02);

  // Older saved shapes still parse, and an explicit zero charge is kept.
  const legacy = buildQueuedContext(
    () => ({
      status: 200,
      body: {
        credits_used: 0,
        answer: JSON.stringify({
          company_name: "Syn Acme",
          x_url: "https://x.com/synacme",
        }),
      },
    }),
    { CROSS_CONTEXT_STRATEGY: "answers" }
  );
  const legacyRes = await contextAdapter.lookup(
    COMPANY_LI_SEED,
    legacy.context
  );
  assert.equal(legacyRes.status, "found");
  assert.equal(legacyRes.profiles.x, "https://x.com/synacme");
  assert.equal(legacyRes.credits, 0);

  const answers500 = buildQueuedContext(
    () => ({ status: 500, body: { error: "MISS" } }),
    { CROSS_CONTEXT_STRATEGY: "answers" }
  );
  const failed500 = await contextAdapter.lookup(
    COMPANY_LI_SEED,
    answers500.context
  );
  assert.equal(failed500.status, "error");
  assert.equal(failed500.httpStatus, 500);
  assert.equal(failed500.credits, 0);
  assert.equal(failed500.costUsd, 0);
  assert.match(failed500.errorMessage ?? "", /HTTP 500: MISS/);
});

test("exa deep search enforces 10-property outputSchema and records costDollars", async () => {
  const { context, requests, recorded } = buildQueuedContext((req) => {
    const schema = (
      req.body as { outputSchema: { properties: Record<string, unknown> } }
    ).outputSchema;
    assert.ok(Object.keys(schema.properties).length <= 10);
    return {
      status: 200,
      body: {
        costDollars: { total: 0.0145 },
        output: {
          content: {
            full_name: "Synthetic Alice",
            linkedin_url: "https://www.linkedin.com/in/syn-alice",
            other_profile_urls: [
              "https://synalice.substack.com",
              "https://www.youtube.com/@synalice",
            ],
            current_role: "Founder",
            location: "Berlin",
            bio: "Independent systems builder and writer.",
            career_or_education: "Previously worked at SynCorp",
          },
        },
      },
    };
  });

  const outcome = await exaAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(outcome.costUsd, 0.0145);
  assert.equal(outcome.profiles.blog, "https://synalice.substack.com");
  assert.equal(outcome.profiles.youtube, "https://www.youtube.com/@synalice");
  assert.equal((requests[0].body as { type: string }).type, "deep");
  assertNoSecretsLeaked(recorded);
});

test("firecrawl agent respects maxCredits cap and handles partial schema completions", async () => {
  clearFirecrawlKeyState();
  const { context, requests, recorded } = buildQueuedContext(
    (req) => {
      if (req.url === "https://api.firecrawl.dev/v2/team/credit-usage") {
        return { status: 200, body: { data: { remainingCredits: 500 } } };
      }
      if (req.url === "https://api.firecrawl.dev/v2/agent") {
        assert.equal((req.body as { maxCredits: number }).maxCredits, 15);
        return { status: 200, body: { success: true, id: "fc-1" } };
      }
      return {
        status: 200,
        body: {
          success: true,
          status: "completed",
          creditsUsed: 11,
          data: {
            company_name: "Syn Acme",
            x_url: "https://x.com/synacme",
            website_url: "https://synacme.example.invalid",
            industry: "AI Infrastructure",
            description: "Cloud API routing platform for teams.",
          },
        },
      };
    },
    { CROSS_FIRECRAWL_MAX_CREDITS: "15" }
  );

  const outcome = await firecrawlAdapter.lookup(COMPANY_LI_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(outcome.credits, 11);
  assert.equal(outcome.costUsd, null);
  assert.equal(outcome.profiles.x, "https://x.com/synacme");
  // Balance read, agent create, 1 poll.
  assert.equal(requests.length, 3);
  assertNoSecretsLeaked(recorded);
  clearFirecrawlKeyState();
});

test("parallel runs task lifecycle and accounts failed runs as zero cost", async () => {
  const { context, recorded } = buildQueuedContext(
    (req) => {
      if (req.url === "https://api.parallel.ai/v1/tasks/runs") {
        assert.equal((req.body as { processor: string }).processor, "base");
        return { status: 200, body: { run_id: "pr-9", status: "queued" } };
      }
      if (req.url.endsWith("/pr-9")) {
        return {
          status: 200,
          body: { run_id: "pr-9", status: "completed", is_active: false },
        };
      }
      return {
        status: 200,
        body: {
          output: {
            type: "json",
            content: {
              full_name: "Synthetic Alice",
              linkedin_url: "https://www.linkedin.com/in/syn-alice",
              github_url: "https://github.com/synalice",
            },
          },
        },
      };
    },
    { CROSS_PARALLEL_PROCESSOR: "base" }
  );

  const outcome = await parallelAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(outcome.costUsd, 0.01);
  assert.equal(outcome.profiles.github, "https://github.com/synalice");
  assertNoSecretsLeaked(recorded);

  const failed = buildQueuedContext((req) =>
    req.url.endsWith("/runs")
      ? { status: 200, body: { run_id: "pr-fail" } }
      : {
          status: 200,
          body: { status: "failed", is_active: false, error: "upstream error" },
        }
  );
  const failedOutcome = await parallelAdapter.lookup(
    PERSON_X_SEED,
    failed.context
  );
  assert.equal(failedOutcome.status, "error");
  assert.equal(failedOutcome.costUsd, 0);
});

test("treg routes multi-step social/enrichment endpoints and tracks servedBy and costUsd", async () => {
  const { context, recorded } = buildQueuedContext((req) => {
    if (req.url.endsWith("treg.x.user.profile")) {
      return {
        status: 200,
        headers: {
          "x-treg-cost-micro": "2000",
          "x-treg-served-by": "crawl4ai.x.user.profile",
        },
        body: {
          output: {
            name: "Synthetic Alice",
            bio: "Building devtools at https://synalice.example.invalid",
            location: "Seattle, WA",
          },
        },
      };
    }
    if (req.url.endsWith("treg.web.search")) {
      return {
        status: 200,
        headers: {
          "x-treg-cost-micro": "1500",
          "x-treg-served-by": "exa.web.search",
        },
        body: {
          output: {
            results: [{ url: "https://www.linkedin.com/in/syn-alice" }],
          },
        },
      };
    }
    return {
      status: 200,
      headers: {
        "x-treg-cost-micro": "8000",
        "x-treg-served-by": "apollo.people.enrich",
      },
      body: {
        output: {
          full_name: "Synthetic Alice",
          linkedin_url: "https://www.linkedin.com/in/syn-alice",
          github_url: "https://github.com/synalice",
          job_title: "Founder",
          company: "SynTools",
        },
      },
    };
  });

  const outcome = await tregAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(
    outcome.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );
  assert.equal(outcome.profiles.github, "https://github.com/synalice");
  assert.equal(outcome.profiles.website, "https://synalice.example.invalid");
  assert.equal(outcome.costUsd, 0.0115);
  assert.ok(outcome.servedBy?.includes("crawl4ai.x.user.profile"));
  assertNoSecretsLeaked(recorded);
});

test("monid executes discover -> inspect -> run with flat input and handles async 202 polling", async () => {
  clearMonidPreflightCache();
  const seenEndpoints: string[] = [];

  const { context, recorded } = buildQueuedContext((req) => {
    if (req.url.endsWith("/discover") || req.url.endsWith("/inspect")) {
      return { status: 200, body: { ok: true } };
    }
    if (req.url.endsWith("/v1/run")) {
      const b = req.body as {
        provider: string;
        endpoint: string;
        input: Record<string, unknown>;
      };
      seenEndpoints.push(`${b.provider}${b.endpoint}`);
      assert.equal("body" in b.input, false, "Monid input must be flat");
      assert.equal("queryParams" in b.input, false, "Monid input must be flat");

      if (b.provider === "orbit") {
        return {
          status: 202,
          body: { runId: "monid-orbit-1", status: "READY" },
        };
      }
      return {
        status: 200,
        body: {
          status: "COMPLETED",
          billing: { reportedCost: { value: 1000, unit: "MICRO_DOLLAR" } },
          output: {
            results: [{ link: "https://github.com/synalice" }],
          },
        },
      };
    }
    if (req.url.endsWith("/runs/monid-orbit-1")) {
      return {
        status: 200,
        body: {
          status: "COMPLETED",
          billing: { reportedCost: { value: 70000, unit: "MICRO_DOLLAR" } },
          output: {
            results: [
              {
                full_name: "Synthetic Alice",
                linkedin_url: "https://www.linkedin.com/in/syn-alice",
              },
            ],
          },
        },
      };
    }
    return { status: 404, body: null };
  });

  const outcome = await monidAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(
    outcome.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );
  assert.equal(outcome.profiles.github, "https://github.com/synalice");
  assert.ok(seenEndpoints.includes("crawl4ai/x/profile"));
  assert.ok(seenEndpoints.includes("orbit/v3/search"));
  assert.ok(seenEndpoints.includes("search1api/search"));
  assert.ok((outcome.costUsd ?? 0) >= 0.07);
  assertNoSecretsLeaked(recorded);
});

test("claimed profile URLs that fail for the entity kind stay in their slot for grading", () => {
  const claimed = extractProfilesAndUrls(
    {
      github_url: "https://github.com/orgs/acme-labs",
      other_profile_urls: ["https://www.linkedin.com/company/acme-labs"],
    },
    "person"
  );
  assert.equal(
    claimed.profiles.linkedin,
    "https://www.linkedin.com/company/acme-labs"
  );
  assert.equal(claimed.profiles.github, "https://github.com/orgs/acme-labs");

  // A valid URL wins its slot over a rejected one, whatever the order.
  const validWins = extractProfilesAndUrls(
    {
      linkedin_url: "https://www.linkedin.com/company/acme-labs",
      other_profile_urls: ["https://www.linkedin.com/in/syn-alice"],
    },
    "person"
  );
  assert.equal(
    validWins.profiles.linkedin,
    "https://www.linkedin.com/in/syn-alice"
  );

  // Loose search hits are not claims: a wrong-kind hit is still dropped.
  const loose = extractProfilesAndUrls(null, "person", [
    "https://www.linkedin.com/company/acme-labs",
  ]);
  assert.equal(loose.profiles.linkedin, undefined);

  assert.deepEqual(
    mergePlatformUrls(
      "person",
      { linkedin: "https://www.linkedin.com/company/acme-labs" },
      { linkedin: "https://www.linkedin.com/in/syn-alice" }
    ),
    { linkedin: "https://www.linkedin.com/in/syn-alice" }
  );
});

test("cancellation stops follow-up paid requests and reaches the runner as LookupStop", async () => {
  const contextStop = new AbortController();
  const context = buildQueuedContext(() => {
    contextStop.abort();
    return { status: 200, body: { match: { status: "not_found" } } };
  });
  await assert.rejects(
    () =>
      contextAdapter.lookup(PERSON_X_SEED, {
        ...context.context,
        signal: contextStop.signal,
      }),
    LookupStop
  );
  assert.equal(context.requests.length, 1, "web/answers must not be sent");

  const tregStop = new AbortController();
  const treg = buildQueuedContext(() => {
    tregStop.abort();
    return { status: 200, body: { output: { name: "Synthetic Alice" } } };
  });
  await assert.rejects(
    () =>
      tregAdapter.lookup(PERSON_X_SEED, {
        ...treg.context,
        signal: tregStop.signal,
      }),
    LookupStop
  );
  assert.equal(treg.requests.length, 1, "web search must not be sent");

  // A stop during a 429 retry wait is rethrown, not saved as an error outcome.
  const tregRetry = buildQueuedContext(() => ({ status: 429, body: null }));
  await assert.rejects(
    () =>
      tregAdapter.lookup(PERSON_X_SEED, {
        ...tregRetry.context,
        sleep: async () => {
          throw new LookupStop("Lookup interrupted.");
        },
      }),
    LookupStop
  );

  clearMonidPreflightCache();
  const monidStop = new AbortController();
  const monid = buildQueuedContext((req) => {
    if (req.url.endsWith("/v1/run")) monidStop.abort();
    return {
      status: 200,
      body: { status: "COMPLETED", output: { name: "Synthetic Alice" } },
    };
  });
  await assert.rejects(
    () =>
      monidAdapter.lookup(PERSON_X_SEED, {
        ...monid.context,
        signal: monidStop.signal,
      }),
    LookupStop
  );
  assert.equal(
    monid.requests.filter((r) => r.url.endsWith("/v1/run")).length,
    1,
    "no further Monid runs after cancellation"
  );
});

test("monid preflight failures become lookup outcomes and are not cached", async () => {
  clearMonidPreflightCache();
  let discoverCalls = 0;
  let discoverStatus = 503;
  const flaky = buildQueuedContext((req) => {
    if (req.url.endsWith("/discover")) {
      discoverCalls += 1;
      return { status: discoverStatus, body: { error: "unavailable" } };
    }
    if (req.url.endsWith("/inspect")) return { status: 200, body: {} };
    return {
      status: 200,
      body: { status: "COMPLETED", output: { name: "Synthetic Alice" } },
    };
  });
  const failed = await monidAdapter.lookup(PERSON_X_SEED, flaky.context);
  assert.equal(failed.status, "error");
  assert.match(failed.errorMessage ?? "", /monid\.discover returned HTTP 503/);
  assert.equal(
    flaky.requests.filter((r) => r.url.endsWith("/v1/run")).length,
    0
  );

  discoverStatus = 200;
  const recovered = await monidAdapter.lookup(PERSON_X_SEED, flaky.context);
  assert.equal(recovered.status, "found");
  assert.equal(discoverCalls, 2, "a failed preflight must be retried");

  clearMonidPreflightCache();
  const timedOut = buildQueuedContext(() => {
    throw Object.assign(new Error("The operation timed out."), {
      name: "TimeoutError",
    });
  });
  const timeoutRes = await monidAdapter.lookup(PERSON_X_SEED, timedOut.context);
  assert.equal(timeoutRes.status, "timeout");
  clearMonidPreflightCache();
});

async function withFakeClock<T>(
  run: (sleep: (ms: number) => Promise<void>) => Promise<T>
): Promise<T> {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    return await run(async (ms) => {
      now += ms;
    });
  } finally {
    Date.now = realNow;
  }
}

test("monid checks HTTP status and reports unfinished runs as timeouts", async () => {
  clearMonidPreflightCache();
  const preflightOk = (req: HttpRequest) =>
    req.url.endsWith("/discover") || req.url.endsWith("/inspect");

  // An HTTP error is not a payload, even when it carries `output`.
  const errors = buildQueuedContext((req) =>
    preflightOk(req)
      ? { status: 200, body: {} }
      : {
          status: 503,
          body: { output: { name: "Synthetic Alice" } },
        }
  );
  const errored = await monidAdapter.lookup(PERSON_X_SEED, errors.context);
  assert.equal(errored.status, "error");
  assert.match(errored.errorMessage ?? "", /HTTP 503/);
  assert.equal(errored.discoveredName, null);

  // A poll 404 stops at once instead of polling to the deadline.
  const poll404 = buildQueuedContext((req) => {
    if (preflightOk(req)) return { status: 200, body: {} };
    if (req.url.includes("/runs/")) return { status: 404, body: {} };
    return { status: 202, body: { runId: "r-404", status: "READY" } };
  });
  const lost = await monidAdapter.lookup(PERSON_X_SEED, poll404.context);
  assert.equal(lost.status, "error");
  assert.equal(
    poll404.requests.filter((r) => r.url.includes("/runs/")).length,
    3,
    "one poll per endpoint"
  );

  // A run that never finishes is a timeout that keeps the cost already spent.
  const stuck = await withFakeClock((sleep) => {
    const ctx = buildQueuedContext((req) => {
      if (preflightOk(req)) return { status: 200, body: {} };
      if (req.url.includes("/runs/")) {
        return { status: 200, body: { status: "RUNNING" } };
      }
      const b = req.body as { provider: string };
      if (b.provider === "orbit") {
        return { status: 202, body: { runId: "r-stuck", status: "READY" } };
      }
      return {
        status: 200,
        body: {
          status: "COMPLETED",
          billing: { reportedCost: { value: 1000, unit: "MICRO_DOLLAR" } },
          output: {},
        },
      };
    });
    return monidAdapter.lookup(PERSON_X_SEED, { ...ctx.context, sleep });
  });
  assert.equal(stuck.status, "timeout");
  assert.equal(stuck.costUsd, 0.001);
  clearMonidPreflightCache();
});

test("treg reports failed calls as errors, not empty discoveries", async () => {
  const webSeed: CrossPlatformSeed = {
    entityId: "syn-web",
    kind: "person",
    seedType: "web",
    seedPlatform: "website",
    tier: "hard",
    seedValue: "https://synalice.example.invalid",
  };
  const outage = buildQueuedContext(() => ({ status: 503, body: null }));
  const res503 = await tregAdapter.lookup(webSeed, outage.context);
  assert.equal(res503.status, "error");
  assert.match(res503.errorMessage ?? "", /treg\.web\.search HTTP 503/);

  const reset = buildQueuedContext(() => {
    throw new Error("ECONNRESET");
  });
  const resReset = await tregAdapter.lookup(webSeed, reset.context);
  assert.equal(resReset.status, "error");
  assert.match(resReset.errorMessage ?? "", /ECONNRESET/);

  const empty = buildQueuedContext(() => ({
    status: 200,
    body: { output: { results: [] } },
  }));
  const resEmpty = await tregAdapter.lookup(webSeed, empty.context);
  assert.equal(resEmpty.status, "not_found");
  assert.equal(resEmpty.errorMessage, null);
});

test("treg takes snippet links only from the seed's own profile, not a handle prefix match", async () => {
  const { context, requests } = buildQueuedContext((req) => {
    if (req.url.endsWith("treg.web.search")) {
      return {
        status: 200,
        body: {
          output: {
            results: [
              {
                url: "https://x.com/synalice2",
                snippet: "Me: https://www.linkedin.com/in/someone-else",
              },
              {
                url: "https://x.com/synalice",
                snippet: "Code at https://github.com/synalice",
              },
            ],
          },
        },
      };
    }
    return { status: 200, body: { output: {} } };
  });
  const outcome = await tregAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.profiles.github, "https://github.com/synalice");
  assert.equal(outcome.profiles.linkedin, undefined);
  assert.ok(
    !requests.some((r) => r.url.endsWith("treg.people.enrich")),
    "another person's LinkedIn must not drive enrichment"
  );
});

test("treg reads catalog employees and LinkedIn about fields for depth", async () => {
  const company = buildQueuedContext((req) =>
    req.url.endsWith("treg.companies.enrich")
      ? {
          status: 200,
          body: { output: { name: "Syn Acme", employees: "11-50" } },
        }
      : { status: 200, body: { output: {} } }
  );
  const companyRes = await tregAdapter.lookup(COMPANY_LI_SEED, company.context);
  assert.equal(
    (companyRes.depth as { sizeOrStage?: string | null })?.sizeOrStage,
    "11-50"
  );

  const personLi: CrossPlatformSeed = {
    ...PERSON_X_SEED,
    seedType: "linkedin",
    seedPlatform: "linkedin",
    seedValue: "https://www.linkedin.com/in/syn-alice",
  };
  const person = buildQueuedContext((req) =>
    req.url.endsWith("treg.linkedin.user.profile")
      ? {
          status: 200,
          body: {
            output: {
              full_name: "Synthetic Alice",
              about: "Builds streaming data systems for small teams.",
              headline: "Founder",
            },
          },
        }
      : { status: 200, body: { output: {} } }
  );
  const personRes = await tregAdapter.lookup(personLi, person.context);
  assert.equal(
    (personRes.depth as { bio?: string | null })?.bio,
    "Builds streaming data systems for small teams."
  );
});

test("sixtyfour rejects a failed start even when its body looks pending", async () => {
  const { context, requests } = buildQueuedContext(() => ({
    status: 503,
    body: { status: "pending", task_id: "job-err" },
  }));
  const outcome = await sixtyfourAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.httpStatus, 503);
  assert.ok(!requests.some((r) => r.url.includes("job-status")));
});

test("sixtyfour keeps reported Treg charges, including zero and on timeouts", async () => {
  const free = buildQueuedContext(() => ({
    status: 200,
    headers: { "x-treg-cost-micro": "0" },
    body: {
      status: "completed",
      result: { structured_data: { full_name: "Synthetic Alice" } },
    },
  }));
  const freeRes = await sixtyfourAdapter.lookup(PERSON_X_SEED, free.context);
  assert.equal(freeRes.status, "found");
  assert.equal(
    freeRes.costUsd,
    0,
    "an explicit $0 charge is not the $0.30 estimate"
  );

  const pending = (poll: () => never | { status: number; body: unknown }) =>
    buildQueuedContext((req) =>
      req.url.includes("job-status")
        ? poll()
        : {
            status: 202,
            headers: { "x-treg-cost-micro": "300000" },
            body: { task_id: "job-cost", _treg: { outcome: "pending" } },
          }
    );

  const pollTimeout = pending(() => {
    throw Object.assign(new Error("The operation timed out."), {
      name: "TimeoutError",
    });
  });
  const timeoutRes = await sixtyfourAdapter.lookup(
    PERSON_X_SEED,
    pollTimeout.context
  );
  assert.equal(timeoutRes.status, "timeout");
  assert.equal(timeoutRes.costUsd, 0.3);

  const deadlineRes = await withFakeClock((sleep) => {
    const stuck = pending(() => ({ status: 200, body: { status: "running" } }));
    return sixtyfourAdapter.lookup(PERSON_X_SEED, { ...stuck.context, sleep });
  });
  assert.equal(deadlineRes.status, "timeout");
  assert.equal(deadlineRes.costUsd, 0.3);
});

test("parallel keeps the completed run's cost when the result fetch times out", async () => {
  const { context } = buildQueuedContext(
    (req) => {
      if (req.url.endsWith("/runs")) {
        return { status: 200, body: { run_id: "pr-late" } };
      }
      if (req.url.endsWith("/result")) {
        throw Object.assign(new Error("The operation timed out."), {
          name: "TimeoutError",
        });
      }
      return { status: 200, body: { status: "completed", is_active: false } };
    },
    { CROSS_PARALLEL_PROCESSOR: "base" }
  );
  const outcome = await parallelAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "timeout");
  assert.equal(outcome.costUsd, 0.01);
});

test("happenstance keeps an ended job in the career summary, not as current role", async () => {
  const { context } = buildQueuedContext((req) =>
    req.url.endsWith("/research")
      ? { status: 200, body: { id: "res-ended" } }
      : {
          status: 200,
          body: {
            status: "COMPLETED",
            profile: {
              person_metadata: { full_name: "Synthetic Alice" },
              employment: [
                {
                  title: "Engineer",
                  company: "OldCo",
                  is_current: false,
                  end_year: 2022,
                },
              ],
            },
          },
        }
  );
  const outcome = await happenstanceAdapter.lookup(PERSON_X_SEED, context);
  const depth = outcome.depth as {
    currentRole: string | null;
    careerOrEducation: string | null;
  } | null;
  assert.equal(depth?.currentRole, null);
  assert.match(depth?.careerOrEducation ?? "", /Engineer at OldCo/);
});

test("polling stays inside one deadline across waits and requests", async () => {
  const late: string[] = [];
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const deadline = now + 180_000; // Firecrawl's pollTimeoutMs
    clearFirecrawlKeyState();
    const { context } = buildQueuedContext((req) => {
      if (req.url.endsWith("/v2/team/credit-usage")) {
        return { status: 200, body: { data: { remainingCredits: 500 } } };
      }
      if (req.method === "POST") {
        return { status: 200, body: { success: true, id: "fc-slow" } };
      }
      if (now + (req.timeoutMs ?? 0) > deadline) {
        late.push(`poll at ${deadline - now}ms left, timeout ${req.timeoutMs}`);
      }
      now += 7_000; // simulated request latency
      return { status: 200, body: { status: "processing" } };
    });
    const outcome = await firecrawlAdapter.lookup(COMPANY_LI_SEED, {
      ...context,
      sleep: async (ms) => {
        now += ms;
      },
    });
    assert.equal(outcome.status, "timeout");
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(late, [], "no poll may start or run past the deadline");
});

test("the secret-leak check catches a key sent in recorded headers", async () => {
  const { context, recorded } = buildQueuedContext(() => ({
    status: 200,
    body: {},
  }));
  await context.transport({
    step: "leaky",
    method: "POST",
    url: "https://api.example.invalid/v1",
    headers: { authorization: `Bearer ${FAKE_SECRETS.EXA_API_KEY}` },
  });
  assert.throws(() => assertNoSecretsLeaked(recorded));
});

test("follow-up requests never send a rejected profile claim as their subject", async () => {
  const companyLinkedin = "https://www.linkedin.com/company/syn-acme";

  // Monid: Orbit claims a company LinkedIn for a person web seed. It stays in
  // the slot for grading, but DataLegion person enrichment is not called.
  clearMonidPreflightCache();
  const monidEndpoints: string[] = [];
  const monid = buildQueuedContext((req) => {
    if (req.url.endsWith("/discover") || req.url.endsWith("/inspect")) {
      return { status: 200, body: {} };
    }
    const b = req.body as { provider: string; endpoint: string };
    monidEndpoints.push(`${b.provider}${b.endpoint}`);
    return {
      status: 200,
      body: {
        status: "COMPLETED",
        billing: { reportedCost: { value: 1000, unit: "MICRO_DOLLAR" } },
        output:
          b.provider === "orbit"
            ? { results: [{ profile_urls: [companyLinkedin] }] }
            : {},
      },
    };
  });
  const webSeed: CrossPlatformSeed = {
    ...PERSON_X_SEED,
    seedType: "web",
    seedPlatform: "website",
    seedValue: "https://synalice.example.invalid",
  };
  const monidOutcome = await monidAdapter.lookup(webSeed, monid.context);
  assert.equal(monidOutcome.profiles.linkedin, companyLinkedin);
  assert.equal(
    monidEndpoints.some((e) => e.startsWith("datalegion/person/enrich")),
    false
  );
  clearMonidPreflightCache();

  // Treg: identity resolve claims a company LinkedIn for an email seed, so
  // people enrich keeps the email as its subject.
  const enrichBodies: unknown[] = [];
  const treg = buildQueuedContext((req) => {
    if (req.url.endsWith("treg.people.identity.resolve")) {
      return {
        status: 200,
        body: { output: { profile_urls: [companyLinkedin] } },
      };
    }
    if (req.url.endsWith("treg.people.enrich")) {
      enrichBodies.push(req.body);
      return { status: 200, body: { output: {} } };
    }
    return { status: 200, body: { output: { results: [] } } };
  });
  const emailSeed: CrossPlatformSeed = {
    ...PERSON_X_SEED,
    seedType: "email",
    seedPlatform: null,
    seedValue: "alice@synthetic.example.invalid",
  };
  await tregAdapter.lookup(emailSeed, treg.context);
  assert.equal(enrichBodies.length, 1);
  assert.deepEqual(enrichBodies[0], { email: emailSeed.seedValue });
});

test("monid reads crawl4ai X profiles from output.rows", async () => {
  clearMonidPreflightCache();
  const { context } = buildQueuedContext((req) => {
    if (req.url.endsWith("/discover") || req.url.endsWith("/inspect")) {
      return { status: 200, body: {} };
    }
    const b = req.body as { provider: string };
    return {
      status: 200,
      body: {
        status: "COMPLETED",
        billing: { reportedCost: { value: 1000, unit: "MICRO_DOLLAR" } },
        output:
          b.provider === "crawl4ai"
            ? {
                rows: [
                  {
                    name: "Syn Acme",
                    website: "https://synacme.example.invalid",
                  },
                ],
              }
            : {},
      },
    };
  });
  const companyXSeed: CrossPlatformSeed = {
    ...COMPANY_LI_SEED,
    seedType: "x",
    seedPlatform: "x",
    seedValue: "https://x.com/synacme",
  };
  const outcome = await monidAdapter.lookup(companyXSeed, context);
  assert.equal(outcome.profiles.website, "https://synacme.example.invalid");
  clearMonidPreflightCache();
});

test("happenstance spreads lookups over several keys by balance and skips a key on 402", async () => {
  clearHappenstanceKeyState();
  const balances: Record<string, number> = {
    "hs-a": 1,
    "hs-b": 0,
    "hs-c": 5,
    "hs-d": 5,
  };
  const startsByKey: Record<string, number> = {};
  const { context } = buildQueuedContext((req) => {
    const key = (req.secretHeaders?.authorization ?? "").replace("Bearer ", "");
    if (req.url === "https://api.happenstance.ai/v1/usage") {
      return { status: 200, body: { balance_credits: balances[key] } };
    }
    if (req.url === "https://api.happenstance.ai/v1/research") {
      startsByKey[key] = (startsByKey[key] ?? 0) + 1;
      // hs-c reports credit but its account refuses the run.
      if (key === "hs-c") return { status: 402, body: {} };
      return { status: 200, body: { id: `res-${key}` } };
    }
    if (req.url.startsWith("https://api.happenstance.ai/v1/research/")) {
      return {
        status: 200,
        body: {
          status: "COMPLETED",
          profile: { person_metadata: { full_name: "Synthetic Alice" } },
        },
      };
    }
    return { status: 404, body: null };
  });
  const pooled = {
    ...context,
    secrets: {
      HAPPENSTANCE_API_KEY: "hs-a",
      HAPPENSTANCE_API_KEY_2: "hs-b",
      HAPPENSTANCE_API_KEY_3: "hs-c",
      HAPPENSTANCE_API_KEY_4: "hs-d",
    },
  };

  await happenstanceAdapter.lookup(PERSON_X_SEED, pooled);
  await happenstanceAdapter.lookup(PERSON_X_SEED, pooled);
  await happenstanceAdapter.lookup(PERSON_X_SEED, pooled);
  // hs-a has 1 credit, hs-b none, hs-c refuses once, hs-d takes the rest.
  assert.deepEqual(startsByKey, { "hs-a": 1, "hs-c": 1, "hs-d": 2 });
  clearHappenstanceKeyState();
});

test("sixtyfour retries a 5xx poll instead of failing the paid lookup", async () => {
  let polls = 0;
  const { context } = buildQueuedContext((req) => {
    if (req.url.endsWith("sixtyfour.people.intelligence.start")) {
      return {
        status: 200,
        headers: {
          "x-treg-call-id": "call-520",
          "x-treg-cost-micro": "300000",
        },
        body: { task_id: "job-520", status: "RUNNING" },
      };
    }
    if (req.url === "https://treg.to/tasks/call-520") {
      polls += 1;
      if (polls === 1) return { status: 520, body: {} };
      return {
        status: 200,
        body: {
          status: "completed",
          result: {
            structured_data: {
              full_name: "Synthetic Alice",
              linkedin_url: "https://www.linkedin.com/in/syn-alice",
            },
          },
        },
      };
    }
    return { status: 404, body: null };
  });
  const outcome = await sixtyfourAdapter.lookup(PERSON_X_SEED, context);
  assert.equal(outcome.status, "found");
  assert.equal(polls, 2);
  assert.equal(outcome.costUsd, 0.3);
});

test("firecrawl moves to the next key when a balance can't cover the cap or a key answers 402", async () => {
  clearFirecrawlKeyState();
  const balances: Record<string, number> = {
    "fc-a": 40, // below the 50-credit cap: skipped
    "fc-b": 120, // refuses with 402 despite its balance
    "fc-c": 100, // covers 2 reservations, then the unused part comes back
  };
  const createsByKey: Record<string, number> = {};
  const { context } = buildQueuedContext(
    (req) => {
      const key = (req.secretHeaders?.authorization ?? "").replace(
        "Bearer ",
        ""
      );
      if (req.url === "https://api.firecrawl.dev/v2/team/credit-usage") {
        return {
          status: 200,
          body: { data: { remainingCredits: balances[key] } },
        };
      }
      if (req.url === "https://api.firecrawl.dev/v2/agent") {
        createsByKey[key] = (createsByKey[key] ?? 0) + 1;
        if (key === "fc-b") return { status: 402, body: {} };
        balances[key] -= 30; // the real account is charged what the job uses
        return { status: 200, body: { success: true, id: `job-${key}` } };
      }
      // Each job spends 30 of its 50 reserved credits.
      return {
        status: 200,
        body: {
          status: "completed",
          creditsUsed: 30,
          data: { company_name: "Syn Acme", x_url: "https://x.com/synacme" },
        },
      };
    },
    { CROSS_FIRECRAWL_MAX_CREDITS: "50" }
  );
  const pooled = {
    ...context,
    secrets: {
      FIRECRAWL_API_KEY: "fc-a",
      FIRECRAWL_API_KEY_2: "fc-b",
      FIRECRAWL_API_KEY_3: "fc-c",
    },
  };

  // Started together: fc-c holds 100, so both 50-credit reservations fit.
  await Promise.all([
    firecrawlAdapter.lookup(COMPANY_LI_SEED, pooled),
    firecrawlAdapter.lookup(COMPANY_LI_SEED, pooled),
  ]);
  // 100 - 30 - 30 leaves 40 on fc-c: a 3rd lookup no longer fits anywhere.
  const third = await firecrawlAdapter.lookup(COMPANY_LI_SEED, pooled);
  assert.equal(third.status, "error");
  assert.match(third.errorMessage ?? "", /exhausted on all 3 keys/);
  assert.equal(createsByKey["fc-a"], undefined);
  // Both concurrent lookups had claimed fc-b before its 402 came back.
  assert.equal(createsByKey["fc-b"], 2);
  assert.equal(createsByKey["fc-c"], 2);
  clearFirecrawlKeyState();
});

test("firecrawl claims on one key never double-spend under concurrency", async () => {
  clearFirecrawlKeyState();
  let creates = 0;
  const { context } = buildQueuedContext(
    (req) => {
      if (req.url === "https://api.firecrawl.dev/v2/team/credit-usage") {
        return { status: 200, body: { data: { remainingCredits: 100 } } };
      }
      if (req.url === "https://api.firecrawl.dev/v2/agent") {
        creates += 1;
        return { status: 200, body: { success: true, id: "job" } };
      }
      return {
        status: 200,
        body: { status: "completed", creditsUsed: 50, data: null },
      };
    },
    { CROSS_FIRECRAWL_MAX_CREDITS: "50" }
  );
  const outcomes = await Promise.all(
    [1, 2, 3].map(() => firecrawlAdapter.lookup(COMPANY_LI_SEED, context))
  );
  // 100 credits cover exactly 2 reservations of 50, never 3.
  assert.equal(creates, 2);
  assert.equal(outcomes.filter((o) => o.status === "error").length, 1);
  clearFirecrawlKeyState();
});

test("firecrawl reads real balances again before calling every key empty", async () => {
  clearFirecrawlKeyState();
  // The account really has 200 credits, and jobs never report creditsUsed,
  // so every finished job keeps its full 50-credit reservation.
  let realBalance = 200;
  let usageReads = 0;
  let creates = 0;
  const { context } = buildQueuedContext(
    (req) => {
      if (req.url === "https://api.firecrawl.dev/v2/team/credit-usage") {
        usageReads += 1;
        return {
          status: 200,
          body: { data: { remainingCredits: realBalance } },
        };
      }
      if (req.url === "https://api.firecrawl.dev/v2/agent") {
        creates += 1;
        realBalance -= 20; // what each job really costs
        return { status: 200, body: { success: true, id: "job" } };
      }
      return {
        status: 200,
        body: { status: "completed", data: { company_name: "Syn Acme" } },
      };
    },
    { CROSS_FIRECRAWL_MAX_CREDITS: "50" }
  );
  for (let i = 0; i < 6; i++) {
    await firecrawlAdapter.lookup(COMPANY_LI_SEED, context);
  }
  // Tracked: 200 covers 4 x 50. A re-read then shows 120 left, so 2 more run.
  assert.equal(creates, 6);
  assert.ok(usageReads >= 2);
  clearFirecrawlKeyState();
});
