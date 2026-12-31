# ReacherX Configuration

This guide explains where ReacherX environment variables belong, which features need them, and which operational controls can be tuned without changing application code.

Start from [`.env.example`](../.env.example). Never commit `.env.local`, API keys, webhook secrets, encryption keys, or deployment credentials.

The values below are code defaults, not a snapshot of any hosted deployment. Explicit environment overrides can change them independently in each deployment.

## Runtime Requirements

Use Node.js 22+ and pnpm 11.x for development, as described in the [README](../README.md#contribute-in-minutes). The repository pins its pnpm version in `package.json`.

[`convex.json`](../convex.json) selects Node.js 22 for hosted Convex actions that use the Node runtime. It does not change the default Convex runtime used by queries and mutations or select the Node version for Next.js. The setting takes effect when the backend is deployed; old Node workers can remain active briefly during rollout. Self-hosted Convex does not honor this setting; its backend distribution determines the Node runtime. See the official [Convex runtime documentation](https://docs.convex.dev/functions/runtimes#nodejs-version-configuration).

## Environment Locations

ReacherX has separate environments for the main site, isolated demo app, and Convex backend:

| Location                                   | Used by                                                                          | Examples                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `.env.local` and hosting-provider settings | Next.js browser/server runtime and Convex CLI deployment selection               | `NEXT_PUBLIC_CONVEX_URL`, WorkOS AuthKit values, `NEXT_PUBLIC_SITE_URL`, PostHog    |
| Convex deployment environment              | Convex queries, mutations, actions, workflows, agents, and provider integrations | AI/provider keys, model roles, prospecting controls, rate limits, workpool controls |

The isolated demo app reads `demos/app/.env.local` locally and its **own** hosting project's variables after deployment. It does not inherit the main site's `.env.local` or hosting settings. See [Interactive Demos](#interactive-demos).

Convex functions do **not** load backend values from `.env.local`. Variables must be configured separately for each Convex deployment. See the official [Convex environment-variable guide](https://docs.convex.dev/production/environment-variables) and [`npx convex env` reference](https://docs.convex.dev/cli/reference/env).

Do not pass the complete `.env.local` or `.env.example` file to `npx convex env set --from-file`. Those files intentionally mix frontend, local-only, public, and backend variables.

## Initial Local Setup

Create the local Next.js environment file:

```bash
cp .env.example .env.local
```

Configure or select a Convex development deployment and validate the backend:

```bash
npx convex dev --once
```

The command writes `CONVEX_DEPLOYMENT` and `NEXT_PUBLIC_CONVEX_URL` to `.env.local`. If the first push reports a missing provider variable, the deployment has still been selected; set the missing value and run the command again.

Set sensitive Convex values interactively so they do not appear in shell history:

```bash
npx convex env set WORKOS_CLIENT_ID
npx convex env set OPENROUTER_API_KEY
```

By default, `npx convex env` targets the selected development deployment. Use `--prod` only when intentionally changing production:

```bash
npx convex env set --prod VARIABLE_NAME
```

Use the Convex dashboard to confirm variable presence without printing values. The installed CLI can also list variables, but its output includes secret values, so run it only in a private terminal:

```bash
npx convex env list
npx convex env list --prod
```

After setup, keep the backend and frontend running in separate terminals:

```bash
# Terminal 1
npx convex dev
```

```bash
# Terminal 2
pnpm dev
```

## Convex Deployment Credentials

For the main site's hosted build command (`npx convex deploy --cmd 'npm run build'`), set `CONVEX_DEPLOY_KEY` as a secret in the main hosting project or CI environment. Generate it in the Convex dashboard; never put a real key in this repository, a `NEXT_PUBLIC_` variable, the demo project, or the Convex function environment.

| Hosting environment | Key to use                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production          | A deploy key for the intended production deployment, with permission to deploy functions. Scope it to Production only.                                                                            |
| Preview             | A project preview deploy key for branch-specific Convex backends. Configure the backend's required auth/provider variables through Convex project defaults or on the selected preview deployment. |
| Local development   | Use `npx convex dev` and the generated `CONVEX_DEPLOYMENT` selection. A deploy key is normally unnecessary.                                                                                       |

A Vercel Preview environment does not itself isolate Convex. A key for a shared development deployment makes previews update that shared backend; use that only intentionally. Check the target printed by the Convex CLI before deployment. The CLI supplies `NEXT_PUBLIC_CONVEX_URL` to the Next.js build for its selected backend; the demo-origin settings below select a separate frontend app.

See [Convex deploy keys](https://docs.convex.dev/cli/deploy-key-types) and [Convex on Vercel](https://docs.convex.dev/production/hosting/vercel).

## Interactive Demos

The marketing pages and blog embed a separate Next.js app from `demos/app`. It reuses product components with fictional local data. It needs neither a Convex deployment nor real authentication or provider credentials. The main site and demo must use different origins.

| Variable                         | Set it in                                        | Local value             | Hosted value                                            |
| -------------------------------- | ------------------------------------------------ | ----------------------- | ------------------------------------------------------- |
| `NEXT_PUBLIC_BLOG_DEMO_ORIGIN`   | Main site's `.env.local` and Vercel project      | `http://localhost:3001` | HTTPS origin of the deployed demo app                   |
| `NEXT_PUBLIC_DEMO_PARENT_ORIGIN` | `demos/app/.env.local` and demo's Vercel project | `http://localhost:3000` | Exact HTTPS origin of the main site embedding that demo |

Both values are public and baked into the build. Use a scheme and host (plus port locally), without a path, query, credentials, fragment, or trailing slash. Do **not** set these in Convex. `NEXT_PUBLIC_SITE_URL` and the Convex URL do not replace either variable.

### Local Development And Builds

From the repository root:

```bash
cp .env.example .env.local # Fresh clones only; preserve an existing local file.
cp demos/app/.env.example demos/app/.env.local
```

Run `pnpm dev` and `pnpm dev:demo` in separate terminals, alongside `npx convex dev` when using the real app. The site runs on port 3000 and the demo on port 3001. If you change either port, update the corresponding origin in the other app's environment file.

To check production builds locally:

```bash
pnpm build:demo
pnpm build
```

Then run `pnpm start:demo` and `pnpm start` in separate terminals. Next.js reads each app's own environment file. Never upload local env files or copy the main site's secrets into the demo app.

### Vercel Setup

Create **two Vercel projects** linked to the same repository:

| Setting                                     | Main site                                                     | Isolated demo                                                             |
| ------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Framework                                   | Next.js                                                       | Next.js                                                                   |
| Root directory                              | Repository root                                               | `demos/app`                                                               |
| Include source files outside root directory | Not needed                                                    | Enabled; the demo imports shared product components                       |
| Install dependencies                        | `corepack install && corepack pnpm install --frozen-lockfile` | `cd ../.. && corepack install && corepack pnpm install --frozen-lockfile` |
| Build command                               | `npx convex deploy --cmd 'npm run build'`                     | `cd ../.. && corepack pnpm build:demo`                                    |
| Output directory                            | Framework default                                             | Framework default (`.next` under `demos/app`)                             |
| Environment                                 | Main-site auth/config plus `NEXT_PUBLIC_BLOG_DEMO_ORIGIN`     | Only `NEXT_PUBLIC_DEMO_PARENT_ORIGIN` is required                         |

The demo project uses [`demos/app/vercel.json`](../demos/app/vercel.json) for its install/build commands. Keep its Vercel Root Directory set to `demos/app`.

Deploy the demo first, confirm its origin, then set the main site's `NEXT_PUBLIC_BLOG_DEMO_ORIGIN`. Configure Production, Preview, and Development separately; a Production variable does not automatically apply to a Preview build. The public demo must be accessible to visitors without a Vercel login. Keep the main site's existing deployment protection in place.

The demo's parent setting controls both its `frame-ancestors` policy and its playback message validation. For production, use the canonical main-site origin after redirects (for example, `https://www.example.com`). For a preview, use a separate demo preview built for that branch's **stable main-site preview origin**, and point the main-site branch's `NEXT_PUBLIC_BLOG_DEMO_ORIGIN` at that demo preview. Use Vercel's reported branch aliases rather than guessing their names; long names can be shortened. Scope Preview variables to the matching Git branch. Visit that configured main-site alias when reviewing: a different deployment URL is a different origin and cannot control the demo. Configure a new matching pair for another branch.

Environment changes affect **new builds**, not existing deployments. Rebuild the demo when its parent origin changes and rebuild the main site when its demo origin changes. See [Vercel environment variables](https://vercel.com/docs/environment-variables), [monorepo setup](https://vercel.com/docs/monorepos), and [Convex on Vercel](https://docs.convex.dev/production/hosting/vercel).

### Missing-Origin Build Failures

`Set NEXT_PUBLIC_BLOG_DEMO_ORIGIN to the isolated demo app URL before building the blog` means the **main site's build environment** is missing the demo origin. Compilation and TypeScript can succeed before prerendering fails on a blog or `/home/demo/...` route. Add the value to the correct Vercel environment, then redeploy. Removing the check or substituting the main site's own origin would hide the configuration error and break the iframe.

If the demo reports a missing `NEXT_PUBLIC_DEMO_PARENT_ORIGIN`, set it in the **demo project** and rebuild. If a build passes but playback is blank or unresponsive, check that the demo is reachable without a login and that the browser's main-site origin exactly matches the demo's configured parent.

The main project's `CONVEX_DEPLOY_KEY` selects its backend independently. These demo variables do not change that selection; see [Convex Deployment Credentials](#convex-deployment-credentials).

## Minimum Configuration By Feature

### Authentication And Core AI

Configure these for an authenticated, AI-enabled application:

| Variable                          | Location                          | Purpose                                                                                                                                 |
| --------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_CONVEX_URL`          | `.env.local`                      | Convex client URL; normally generated by `npx convex dev`                                                                               |
| `WORKOS_CLIENT_ID`                | Both                              | AuthKit client ID and Convex JWT audience/JWKS configuration                                                                            |
| `WORKOS_API_KEY`                  | `.env.local` (optional in Convex) | AuthKit server credential; optional in Convex to verify pre-signup complimentary grant emails when JWTs omit `email` / `email_verified` |
| `WORKOS_COOKIE_PASSWORD`          | `.env.local`                      | AuthKit session-cookie encryption; must be at least 32 characters                                                                       |
| `NEXT_PUBLIC_WORKOS_REDIRECT_URI` | `.env.local`                      | AuthKit callback; locally `http://localhost:3000/callback`                                                                              |
| `NEXT_PUBLIC_SITE_URL`            | Both                              | Public web origin used when constructing auth and provider callbacks                                                                    |
| `OPENROUTER_API_KEY`              | Convex                            | Primary model provider for agents and AI workflows                                                                                      |

The WorkOS redirect URI must also be allowed in the WorkOS dashboard. See the official [AuthKit Next.js SDK guide](https://workos.com/docs/sdks/authkit-nextjs).

### X/Twitter

| Variable                 | Purpose                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `X_API_CLIENT_ID`        | X OAuth 2 client ID                                           |
| `X_API_CLIENT_SECRET`    | X OAuth 2 client secret                                       |
| `X_API_BEARER_TOKEN`     | App bearer token for public X reads                           |
| `X_CONSUMER_SECRET`      | OAuth 1.0 consumer secret for webhook CRC and signed requests |
| `X_TOKEN_ENCRYPTION_KEY` | Encrypts stored X access and refresh tokens                   |
| `SOCIALAPI_API_KEY`      | X search, hydration, style analysis, and monitoring           |

These are Convex deployment variables.

### LinkedIn

| Variable                                    | Purpose                                                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `TREG_API_KEY`                              | `treg.to` team/agent API key for LinkedIn discovery, profile, company, post, and comment reads              |
| `LINKEDIN_DATA_PROVIDER`                    | Optional override: `treg` or `linkdapi` (defaults to `treg` when `TREG_API_KEY` is set)                     |
| `LINKDAPI_API_KEY`                          | Legacy/fallback LinkdAPI key for LinkedIn discovery, profile, company, post, and comment reads              |
| `LINKEDIN_EVIDENCE_FRESHNESS_HOURS`         | Optional hours to reuse stored LinkedIn qualification/enrichment evidence before live reads (default: `24`) |
| `LINKEDIN_FINANCE_KEYWORD_SEARCH_MAX_CALLS` | Optional per-prospect cap on enrichment finance keyword post-search calls (`0` disables; default: `3`)      |
| `UNIPILE_API_KEY`                           | Connected-account messaging and LinkedIn actions                                                            |
| `UNIPILE_BASE_URL`                          | Unipile API base URL/DSN                                                                                    |
| `UNIPILE_WEBHOOK_SECRET`                    | Validates Unipile webhook requests                                                                          |

These are Convex deployment variables. `treg.to` (or LinkdAPI when selected) is the LinkedIn read plane; Unipile is the connected-account auth/write plane.

Prefer `UNIPILE_BASE_URL`. The client also accepts `UNIPILE_API_URL` and `UNIPILE_DSN` as fallback names, in that order, when earlier values are empty. Set only one; the client normalizes a DSN or API URL to its base URL.

### Optional Product Services

| Variable                   | Location                  | Purpose                                                                                                          |
| -------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`           | Convex                    | Preferred native provider when `AI_TEXT_EMBEDDING_MODEL` is an OpenAI model; embeddings otherwise use OpenRouter |
| `EXA_API_KEY`              | Runtime using the feature | URL extraction and research helpers                                                                              |
| `BISHOPI_API_KEY`          | Convex                    | Keyword discovery                                                                                                |
| `GITHUB_TOKEN`             | `.env.local`/hosting      | Higher-rate GitHub metadata requests                                                                             |
| `NEXT_PUBLIC_POSTHOG_KEY`  | `.env.local`/hosting      | PostHog project key                                                                                              |
| `NEXT_PUBLIC_POSTHOG_HOST` | `.env.local`/hosting      | PostHog host; defaults to the US endpoint                                                                        |
| `RESEND_API_KEY`           | Convex                    | Waitlist welcome email only; general application email is not implemented yet                                    |
| `POLAR_ORGANIZATION_TOKEN` | Convex                    | Polar billing API access                                                                                         |
| `POLAR_WEBHOOK_SECRET`     | Convex                    | Verifies Polar subscription webhooks at `/polar/events`                                                          |
| `POLAR_PRODUCT_*`          | Convex                    | Hobby, Base, and Pro monthly/yearly product IDs                                                                  |
| `POLAR_SERVER`             | Convex                    | `sandbox` by default; use `production` for live billing                                                          |
| `AVAILABLE_PLAN_OFFERS`    | Convex                    | Enabled plan and billing-period combinations for new purchases; see [Plan Availability](#plan-availability)      |

`CONVEX_SITE_URL` is automatically available inside Convex functions and is used for webhook URLs. Override it only when intentionally configuring custom deployment domains.

For billing, register `https://<your-deployment>.convex.site/polar/events` (or the corresponding custom Convex HTTP-action origin) as the Polar webhook endpoint. Set its signing secret as `POLAR_WEBHOOK_SECRET` on that Convex deployment. The organization token, product IDs, and webhook secret must all belong to the environment selected by `POLAR_SERVER`. Subscription events update the application's plan state; checkout alone is not a substitute for working webhooks.

## Plan Availability

Set `AVAILABLE_PLAN_OFFERS` in each Convex deployment's **Settings → Environment Variables**, or use the CLI below. This is a backend runtime setting. Copying it into `.env.local`, a Next.js hosting environment, or the isolated demo app does not configure Convex. Do not add a `NEXT_PUBLIC_` version.

The value is a comma-separated list of `tier:billingPeriod` pairs. Supported tiers are `hobby`, `base`, and `pro`; supported billing periods are `monthly` and `yearly`. You can enable each pair independently.

| Selection                          | `AVAILABLE_PLAN_OFFERS`                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| Base + Pro, both periods (default) | `base:monthly,base:yearly,pro:monthly,pro:yearly`                            |
| Pro only, both periods             | `pro:monthly,pro:yearly`                                                     |
| Base + Pro, yearly only            | `base:yearly,pro:yearly`                                                     |
| Pro yearly only                    | `pro:yearly`                                                                 |
| All plans, including Hobby         | `hobby:monthly,hobby:yearly,base:monthly,base:yearly,pro:monthly,pro:yearly` |
| Base monthly + Pro yearly          | `base:monthly,pro:yearly`                                                    |

For the development deployment selected by this checkout:

```bash
npx convex env set AVAILABLE_PLAN_OFFERS 'base:monthly,base:yearly,pro:monthly,pro:yearly'
npx convex env get AVAILABLE_PLAN_OFFERS
```

For the same project's production deployment, explicitly use `--prod`:

```bash
npx convex env set --prod AVAILABLE_PLAN_OFFERS 'base:monthly,base:yearly,pro:monthly,pro:yearly'
npx convex env get --prod AVAILABLE_PLAN_OFFERS
```

Development, preview, and production values are independent. Confirm the deployment shown by the CLI or dashboard before changing it. This variable contains public plan selections, so reading it individually is safe; avoid printing all environment variables because other values contain secrets.

### Defaults and invalid values

- An unset variable uses Base + Pro with monthly and yearly billing. Removing the variable restores that default; it does **not** disable all plans.
- An empty or whitespace-only value disables all new offers. To do this intentionally, use `npx convex env set AVAILABLE_PLAN_OFFERS ''` (add `--prod` for production).
- Any invalid pair disables the entire selection, including valid pairs beside it. For example, `pro:annual` and `base:monthly,typo` are invalid. A trailing comma is also invalid.
- Whitespace around pairs and letter case are normalized; repeated pairs are ignored.

### What users see

After the initial deployment of the backend and frontend, changing this Convex value needs no code change or redeploy. Connected pricing, onboarding, and upgrade screens update from the public availability query. Markdown pricing reads the same selection without caching it. Only enabled offers are shown; the billing toggle is omitted when only one billing period is available. Upgrade screens also account for the user's existing plan.

While availability is loading, pricing shows a loading state. If the query fails or there are no enabled offers, it shows “Plans are temporarily unavailable. Please try again shortly.” The backend rejects disabled offers even when a caller uses an old page or calls a checkout/subscription-change action directly.

This controls what is for sale. Existing subscriptions, grants, limits, billing history, and plan labels remain intact, including Hobby customers. Keep the `POLAR_PRODUCT_*` mappings for hidden plans so existing subscriptions can still be recognized.

### Usage cycles

Paid subscriptions run their qualified-prospect quota on the Polar billing
period, so usage resets on renewal. Complimentary plan grants run one quota
window for the whole grant term (grant creation to expiry); the window resets
only when the grant is replaced with a new term, never on calendar month
boundaries. When a workspace reaches its qualified-prospect limit, discovery
pauses until a new cycle window begins (renewal or grant replacement) or the
user resumes manually from the agent status dialog.

### Keep Polar in sync

Convex availability and the Polar catalog are separate controls. The application does not archive or unarchive Polar products automatically.

To hide an offer completely, remove its pair from `AVAILABLE_PLAN_OFFERS` and archive the corresponding Polar product in the matching sandbox or production organization. Convex cannot invalidate a Polar checkout session that has already been created or control purchases made through direct Polar links or the customer portal. Archiving is therefore still required for those purchase paths.

To restore an offer, unarchive its Polar product, check its price and checkout description, confirm the corresponding `POLAR_PRODUCT_*` mapping, and add the pair back to `AVAILABLE_PLAN_OFFERS`. Recheck the pricing page and a checkout link. Polar product names, descriptions, prices, and benefits are maintained separately; keep their copy consistent with the app when editing them.

Polar documents that archiving stops new purchases while existing subscriptions continue. See [Polar product archival](https://polar.sh/docs/features/products#archive-a-product), [Convex environment variables](https://docs.convex.dev/production/environment-variables), and the [Convex env CLI reference](https://docs.convex.dev/cli/reference/env).

## AI Model Configuration

Model variable names represent stable workloads, not permanent model families. Change their values when models evolve; application code should continue referring to the workload role.

Values are OpenRouter model IDs unless otherwise noted.

| Variable                                          | Code default                      | Workload                                                                                                                                                                                                                    |
| ------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_FAST_MODEL`                                   | Routing-preset `fast` model       | Fast general generation path                                                                                                                                                                                                |
| `AI_REASONING_MODEL`                              | Routing-preset `reasoning` model  | Higher-judgment general reasoning path                                                                                                                                                                                      |
| `AI_AUTOCOMPLETE_MODEL`                           | `google/gemma-4-26b-a4b-it`       | Inline composer autocomplete (latency-sorted, reasoning disabled)                                                                                                                                                           |
| `AI_ONBOARDING_MODEL`                             | `openai/gpt-6-luna-pro`           | Shared strong route for onboarding, targeting criteria, synthetic examples, revisions, prospecting keyword/query planning, and prospect qualification                                                                       |
| `INLINE_AUTOCOMPLETE_ENABLED`                     | Production: `1`; development: `0` | Inline composer autocomplete. Accepts `1/0`, `true/false`, `yes/no`, or `on/off`.                                                                                                                                           |
| `AI_SETUP_AGENT_MODEL`                            | `openai/gpt-6-luna`               | Interactive workspace setup chat agent                                                                                                                                                                                      |
| `AI_MAIN_AGENT_MODEL`                             | `openai/gpt-6-luna`               | Fixed model for interactive workspace main chat and interactive prospect chat                                                                                                                                               |
| `AI_OUTREACH_AGENT_MODEL`                         | `openai/gpt-6-luna-pro`           | Fixed model for autonomous background outreach generation (auto-plans for >= 90 fit prospects, batch plans, and adaptive outreach)                                                                                          |
| `AI_VISION_MODEL`                                 | `moonshotai/kimi-k2.6`            | Image/GIF understanding for multimodal turns                                                                                                                                                                                |
| `AI_TEXT_EMBEDDING_MODEL`                         | `openai/text-embedding-3-small`   | Agent-memory and RAG embeddings                                                                                                                                                                                             |
| `AI_JEV_MODEL`                                    | `typesafe/jev-1.16`               | TypeSafe Jev System One decision model used by the replay evaluation tooling and the qualification pre-filter                                                                                                               |
| `JEV_PREFILTER_MODE`                              | `off`                             | Qualification pre-filter mode. `off` skips it; `shadow` logs decisions only; `enforce` disqualifies high-confidence hard fails before paid qualification                                                                    |
| `DISCOVERY_FAST_QUERY_GEN_ENABLED`                | `false`                           | Enables flagged 1-shot fast query generation (`AI_MAIN_AGENT_MODEL` candidate pool ranked by `AI_JEV_MODEL`). Accepts `true` or `1`; falls back to the two-step flow on error                                               |
| `QUALIFICATION_CHECKS_PER_CYCLE`                  | Unset (uncapped)                  | Optional cap on non-preview qualification checks started per workspace per prospecting cycle. Excess prospects stay pending and carry over best-first to the next cycle                                                     |
| `QUALIFICATION_EARLY_STOP_MIN_CHECKS`             | `30` when capped, else disabled   | Minimum finished non-preview checks in a cycle before low-yield early stop can trigger. Set to `0` to disable early stop                                                                                                    |
| `QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT` | `5`                               | Minimum cycle match rate percent (`1`-`100`, or `0` to disable early stop) required once `QUALIFICATION_EARLY_STOP_MIN_CHECKS` finish; below this, new checks pause while the cycle match rate remains below this threshold |

`OPENROUTER_ROUTING_PRESET` is the fallback for `AI_FAST_MODEL` and `AI_REASONING_MODEL` when those role variables are unset:

- `current`: preserves the current fast/reasoning provider strategy.
- `cost_optimized`: uses the cost-optimized fast/reasoning strategy and is the code default.

Role-specific model variables take precedence over the preset. A newly selected model uses generic OpenRouter provider fallback unless the code has a model-specific optimized route.

**Upgrading existing deployments:** `AI_MAIN_AGENT_MODEL` previously drove both interactive chat and background outreach, `AI_SETUP_AGENT_MODEL` previously inherited `AI_ONBOARDING_MODEL`, and `AI_AUTOCOMPLETE_MODEL` previously defaulted to `openai/gpt-oss-120b`. If your deployment explicitly pins `AI_MAIN_AGENT_MODEL` or `AI_SETUP_AGENT_MODEL` to `openai/gpt-6-luna-pro`, those overrides stay active after upgrading, so update them to `openai/gpt-6-luna` (or unset them) to use the faster chat defaults. If your deployment explicitly pins `AI_AUTOCOMPLETE_MODEL` to `openai/gpt-oss-120b`, unset it (or update it to `google/gemma-4-26b-a4b-it`) to use the faster, lower-cost non-reasoning autocomplete default. If your deployment overrides `AI_MAIN_AGENT_MODEL` to control autonomous background outreach (auto-plans, batch plans, adaptive outreach), set `AI_OUTREACH_AGENT_MODEL` to keep that model and choose `AI_MAIN_AGENT_MODEL` independently for interactive chat. If your deployment overrides `AI_ONBOARDING_MODEL` and you want setup chat to match it instead of defaulting to `openai/gpt-6-luna`, set `AI_SETUP_AGENT_MODEL` explicitly.

### Low-Cost Models For Local Development And Contributors

Unlocking the workspace dashboard requires generating and approving setup examples with plan access; once approved, the workspace opens immediately and schedules the background discovery, qualification, and enrichment workflows. Because `AI_ONBOARDING_MODEL` and `AI_OUTREACH_AGENT_MODEL` default to `openai/gpt-6-luna-pro` (and `AI_MAIN_AGENT_MODEL` / `AI_SETUP_AGENT_MODEL` default to `openai/gpt-6-luna`), running setup and its background workflows on default settings is the #1 cost blocker for contributors and coding agents.

When developing locally or contributing a fix, match quality does not matter; setup and the background workflows only need to run cleanly. Override the model roles in your dev Convex deployment with an ultra-cheap model that still handles tool calling and structured outputs reliably, such as a budget Gemini model (`google/gemini-2.5-flash-lite` or `google/gemini-3.1-flash-lite`) or a GLM model (`z-ai/glm-5.3-flash` or `z-ai/glm-4.7-flash`):

```bash
npx convex env set AI_ONBOARDING_MODEL google/gemini-2.5-flash-lite
npx convex env set AI_SETUP_AGENT_MODEL google/gemini-2.5-flash-lite
npx convex env set AI_MAIN_AGENT_MODEL google/gemini-2.5-flash-lite
npx convex env set AI_OUTREACH_AGENT_MODEL google/gemini-2.5-flash-lite
npx convex env set AI_FAST_MODEL google/gemini-2.5-flash-lite
npx convex env set AI_REASONING_MODEL google/gemini-2.5-flash-lite
```

Do **not** use free OpenRouter models (such as Nvidia Nemotron `:free` variants). Free models fail to call tools and generate structured outputs reliably, which breaks the setup, discovery, qualification, and enrichment workflows.

### Jev Decision Model And Qualification Pre-Filter

`AI_JEV_MODEL` selects the TypeSafe Jev System One decision model, reached through the OpenRouter Decisions API (`/api/v1/decisions`) with the shared `OPENROUTER_API_KEY`. Unlike the generative roles above, Jev returns typed answers with probabilities instead of generated text, and output tokens are not billed. It is used by the read-only replay evaluation (`npx convex run jevEvalActions:runJevReplayEval`) and by the qualification pre-filter.

`JEV_PREFILTER_MODE` controls the pre-filter step in the qualification workflow. `off` (the code default) skips the step entirely. `shadow` asks Jev for hard-fail signals (a matched exclusion criterion, a missed required criterion, or a near-certain bot account) before paid qualification runs, and records what it would have decided in `jevPrefilterShadowEvents` without changing qualification behavior. `enforce` uses the same high-confidence hard-fail check to disqualify obvious misses before paid qualification runs, skipping tenure/experience criteria and falling through to normal qualification on any error. When a prospect has no posts yet, the pre-filter evaluates substantive profile data against non-activity criteria instead of skipping. For newly fetched LinkedIn people-search profiles in `enforce` mode with no usable stored posts yet, Jev screens the full profile before fetching `user.posts` using two paths: (1) standard 90% hard fails (`exclusion >= 0.90`, `not_matched >= 0.90`, `bot >= 0.90`), which can still disqualify eligible non-activity criteria (including `evidence="either"`) even when a workspace requires `intent` or `activity`, and (2) the 95% profile-absence rule (`P(matched) + P(partial) <= 0.05` on a rich profile with a complete normalized probability map), which applies to required `evidence="profile"` criteria on all workspaces and to required `evidence="either"` `profile_fit` criteria only on workspaces without required `intent`, `activity`, or `timing` criteria.

`DISCOVERY_FAST_QUERY_GEN_ENABLED` defaults to `false` (off). When set to `true` or `1`, prospecting cycles generate up to 8 candidate queries per active surface in one `AI_MAIN_AGENT_MODEL` call and rank them with one parallel `AI_JEV_MODEL` Decisions call while preserving a clean standalone named-entity anchor from `targetingSpec.searchHints.entities`. If Jev fails, it keeps the top 5 un-filtered pool candidates; if the fast action fails, the workflow falls back automatically to the existing two-step keyword and query conversion actions. Because changing this flag alters the workflow step sequence, toggle it when no prospecting cycles are mid-step.

### Qualification Cycle Cap, Early Stop, And Carryover

When `QUALIFICATION_CHECKS_PER_CYCLE` is set, each prospecting cycle starts at most that many non-preview qualification checks. Excess pending prospects carry over to the next cycle ranked best-first using discovery-time signals (query discovery stage `strict > balanced > broad`, multi-query corroboration, stored evidence posts, conversation-reply provenance, rich profile/snippet context, and a penalty for prior transient failures). Low-yield early stop defaults to pausing non-preview checks after `30` finished checks while the cycle match rate remains below `5%` (configurable via `QUALIFICATION_EARLY_STOP_MIN_CHECKS` and `QUALIFICATION_EARLY_STOP_MIN_MATCH_RATE_PERCENT`; set `QUALIFICATION_EARLY_STOP_MIN_CHECKS=0` to disable), enforced at both admission and execution-time gates so burst-admitted pending checks also stop before paid evaluation. Setup previews remain exempt from both the cap and early stop, and retries of already-counted prospects in the same cycle do not double-count against the cap.

### OpenRouter Batch API (Lifecycle-Aware Background Lane)

Steady-state background memory distillation (`qualification_completed` batches and `enrichment_completed`) and offline qualification replay evaluations can run on the OpenRouter Batch API (`POST /api/v1/batches`) for models with verified batch discounts (`openai/gpt-6-luna-pro` 50% off, `openai/gpt-6-luna` 50% off, `openai/gpt-oss-120b` ~62-67% off). Interactive flows, live qualification, style repairs, outreach outcomes, benchmark live workspaces, and workspaces still in initial bootstrap or warmup always stay synchronous.

| Variable                            | Default                                                           | Purpose                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENROUTER_BATCH_ENABLED`          | `true`                                                            | Set to `false` to keep every background workload synchronous                                                                             |
| `OPENROUTER_BATCH_WARMUP_HOURS`     | `24`                                                              | Hours after setup completion before a workspace may use the async batch lane                                                             |
| `OPENROUTER_BATCH_MAX_ESTIMATE_USD` | `2.0`                                                             | Maximum estimated spend per submitted OpenRouter batch chunk                                                                             |
| `OPENROUTER_BATCH_WEBHOOK_SECRET`   | unset                                                             | Signing secret used to verify `X-OpenRouter-Signature` at `/openrouter/batch-webhook` (cron polling still runs every 5 minutes if unset) |
| `OPENROUTER_BATCH_CALLBACK_URL`     | `<CONVEX_SITE_URL>/openrouter/batch-webhook` (when secret is set) | Explicit HTTPS callback URL passed to OpenRouter when submitting batches                                                                 |

### Stateful Agent Model Continuity

Setup chat threads use `AI_SETUP_AGENT_MODEL`, interactive workspace main chat
and prospect chat turns use `AI_MAIN_AGENT_MODEL`, and autonomous background
outreach generation (auto-plans, batch plans, and adaptive outreach) uses
`AI_OUTREACH_AGENT_MODEL`. Do not introduce per-turn dynamic model routing
inside interactive threads: provider reasoning metadata can be bound to the
model or endpoint that created it. Cheaper models remain appropriate for
isolated stateless workloads such as autocomplete, extraction, and
classification when their outputs are not saved as assistant reasoning in the
conversation.

Completed historical turns are normalized before generation so portable text
and tool history remains available without replaying encrypted provider
reasoning. Reasoning produced during an active tool sequence remains intact
until that sequence finishes. `AI_VISION_MODEL` is an explicit capability
exception for image and GIF inputs, rather than semantic per-turn routing.

### Embedding Compatibility

The RAG component is configured for exactly 1536 dimensions. Any value assigned to `AI_TEXT_EMBEDDING_MODEL` must return 1536-dimensional vectors. Changing to a model with a different dimension requires a coordinated code/index migration and re-embedding existing content.

## Onboarding And Workflow Startup

Onboarding generates targeting criteria, ideal profiles, and fictional example people with AI. These examples let the user review the intended audience without waiting for real prospect searches. They are not discovered people or evidence of real activity.

The visible flow is audience input and example review, followed by plan selection when needed. Account connections are not an onboarding step; users can connect accounts later in Settings. A confirmed paid subscription or active complimentary plan grant satisfies the plan requirement. Real discovery starts in the background when setup finishes with approved examples and plan access. Unpaid users can generate and review examples before selecting a plan. For local development and contributor testing, see [Low-Cost Models For Local Development And Contributors](#low-cost-models-for-local-development-and-contributors) so completing setup and its discovery, qualification, and enrichment workflows does not use expensive production models.

Example generation is scheduled directly through Convex, outside the shared 36-slot tenant background queue. The setup workflow still coordinates progress. Session state and generated profiles are persisted: leaving and returning reuses saved examples or pending work. Revision and attempt checks reject duplicate execution and late results. This removes contention with background admission, but Convex capacity and AI provider latency/rate limits still apply.

Generation controls are code constants in [`setupGenerationExecutionHelpers.ts`](../convex/lib/setupGenerationExecutionHelpers.ts), not environment variables:

| Control                                            | Current value                                              |
| -------------------------------------------------- | ---------------------------------------------------------- |
| Maximum scheduled attempts per generation revision | 3 total, including the first attempt                       |
| Retry delay                                        | 1 second before attempt 2; 2 seconds before attempt 3      |
| Per-user attempt allowance                         | Token bucket with capacity 20, refilling at 20 tokens/hour |

Retries consume the same per-user allowance. Other users have independent allowances. These controls count scheduled attempts, not individual provider requests; an attempt can include URL analysis and model-helper retries. They limit repeated work but do not impose a hard dollar spending cap. Exhausted attempts or allowance leave a failed session that the user can retry when eligible.

For an additional workspace, existing plan access is reused; each workspace still needs its own description and approved examples, subject to plan capacity. Existing sessions at the retired connections step advance to plans on resume. No migration or backfill is required for the optional execution metadata, and existing people are not rewritten. Updating an existing workspace's targeting uses workspace settings. This onboarding change adds no required environment variables.

## Real Prospecting Scheduling

These settings affect real workflows only; they do not control synthetic example generation. `PROSPECTING_AUTO_RESCHEDULE=0` disables continuous rescheduling, not the initial discovery run scheduled when paid setup completes. Keep real provider credentials and usage in mind when testing the complete setup flow locally.

| Variable                                                    |                     Code fallback | Meaning                                                                                    |
| ----------------------------------------------------------- | --------------------------------: | ------------------------------------------------------------------------------------------ |
| `PROSPECTING_AUTO_RESCHEDULE`                               | Production: `1`; development: `0` | Enables continuous scheduling. Set explicitly to `0` in development and `1` in production. |
| `PROSPECTING_RESCHEDULE_INTERVAL_MINUTES`                   |                              `60` | Normal interval after bootstrap finishes                                                   |
| `PROSPECTING_BOOTSTRAP_READY_TARGET`                        |                              `12` | Ready-prospect count that ends accelerated scheduling                                      |
| `PROSPECTING_BOOTSTRAP_INTERVAL_MINUTES`                    |                               `2` | Delay between bootstrap scheduling decisions                                               |
| `PROSPECTING_BOOTSTRAP_MAX_CYCLES`                          |                               `8` | Maximum accelerated discovery cycles                                                       |
| `PROSPECTING_BOOTSTRAP_NO_PROGRESS_TIMEOUT_MINUTES`         |                              `20` | Ends acceleration only after this much time without meaningful progress                    |
| `PROSPECTING_BOOTSTRAP_PENDING_QUALIFICATION_YIELD_PERCENT` |                              `30` | Estimated percentage of pending qualification work used in the projected-ready count       |

The 20-minute timeout is **not** a total bootstrap-duration limit. Its timer resets when a cycle completes or ready, qualification, enrichment, or in-flight counts make meaningful progress. Provider waits are also bounded by the remaining no-progress window.

Before another discovery cycle starts, the scheduler projects whether ready prospects plus viable qualification/enrichment work can reach the target. If so, it waits for in-flight work instead of spending more provider capacity.

## Discovery Volume

| Variable                                     | Code fallback | Meaning                                                       |
| -------------------------------------------- | ------------: | ------------------------------------------------------------- |
| `PROSPECTING_SEED_KEYWORDS_PER_CYCLE`        |          `10` | Seed keywords generated per cycle                             |
| `PROSPECTING_SOCIAL_QUERIES_PER_CYCLE`       |          `15` | Social search queries generated per cycle                     |
| `PROSPECTING_TWITTER_SEARCH_BATCH`           |           `9` | Primary X queries selected per real prospecting cycle         |
| `PROSPECTING_TWITTER_SEARCH_PAGES_PER_QUERY` |           `3` | Maximum SocialAPI pages per X query, including the first page |
| `PROSPECTING_TWITTER_SEARCH_LOOKBACK_DAYS`   |          `90` | Initial X search window when a query has no saved checkpoint  |
| `PROSPECTING_LINKEDIN_POST_SEARCH_BATCH`     |           `5` | LinkedIn post-search queries selected per cycle               |
| `PROSPECTING_LINKEDIN_PEOPLE_SEARCH_BATCH`   |           `4` | LinkedIn people-search queries selected per cycle             |

Higher values can improve discovery volume but increase provider usage, cost, workflow duration, and downstream qualification/enrichment load.

### X Search Behavior

Real X discovery uses SocialAPI's `GET /twitter/search` endpoint with `type=Latest`. The initial request counts as page 1; the workflow follows `next_cursor` until the total reaches `PROSPECTING_TWITTER_SEARCH_PAGES_PER_QUERY`. A query without a checkpoint receives a `since_time` operator based on `PROSPECTING_TWITTER_SEARCH_LOOKBACK_DAYS`; later cycles use `since_id` with the newest previously observed post so old results are not fetched and saved repeatedly. When an exact-phrase query returns no posts, the workflow retries that query without the exact-phrase wrapper.

After direct post discovery, the workflow expands up to three promising authors through SocialAPI's `GET /twitter/user/{user_id}/similar` endpoint, considering up to five profiles per author. A similar profile is persisted only when its profile text or recent-post evidence matches the workspace targeting signals.

`PROSPECTING_TWITTER_SEARCH_BATCH` is a query-selection limit, not a total HTTP-request limit. Cursor pages, exact-query fallbacks, graph-seed searches, similar-profile evidence checks, and retries can add requests. All of them reserve capacity through the shared SocialAPI budget described below. Search telemetry records each workspace, query, page count, HTTP outcome, raw-result count, unique new-user count, and checkpoint state.

Without deployment overrides, discovery uses `9` primary queries, up to `3` total pages per query, and a `90`-day initial lookback. Check the intended deployment's settings before assuming these defaults are its active values.

See the bundled [SocialAPI search reference](./socialapi/search.md), [search operators](./socialapi/monitor-and-operators.md#twitter-search-operators), and [similar-profile reference](./socialapi/similar-profiles.md) for provider behavior.

## Prospecting Recovery And Retries

| Variable                                         | Code fallback | Meaning                                      |
| ------------------------------------------------ | ------------: | -------------------------------------------- |
| `PROSPECTING_RECOVERY_BASE_DELAY_MINUTES`        |          `60` | Initial delay after a failed prospecting run |
| `PROSPECTING_RECOVERY_MAX_DELAY_MINUTES`         |         `240` | Maximum recovery delay                       |
| `PROSPECTING_RECOVERY_JITTER_MINUTES`            |          `10` | Random recovery-delay jitter window          |
| `PROSPECTING_AI_RETRY_MAX_ATTEMPTS`              |           `3` | AI step attempts                             |
| `PROSPECTING_AI_RETRY_INITIAL_BACKOFF_MS`        |        `1000` | Initial AI retry delay                       |
| `PROSPECTING_PROVIDER_RETRY_MAX_ATTEMPTS`        |           `2` | Social provider step attempts                |
| `PROSPECTING_PROVIDER_RETRY_INITIAL_BACKOFF_MS`  |        `2000` | Initial social provider retry delay          |
| `PROSPECTING_AUXILIARY_RETRY_MAX_ATTEMPTS`       |           `2` | Auxiliary step attempts                      |
| `PROSPECTING_AUXILIARY_RETRY_INITIAL_BACKOFF_MS` |        `1000` | Initial auxiliary retry delay                |
| `PROSPECTING_RETRY_BACKOFF_BASE`                 |           `2` | Exponential backoff multiplier               |

### Provider Action Compute Guards

Provider-backed actions (LinkedIn/Twitter evidence searches, enrichment,
monitors) are retried by the action retrier and paginate internally. Two
guards bound how much Convex action compute and provider spend one failing or
slow provider call can burn:

| Variable                                   | Code fallback | Meaning                                                                                |
| ------------------------------------------ | ------------: | -------------------------------------------------------------------------------------- |
| `PROVIDER_ACTION_RETRY_MAX_FAILURES`       |           `3` | Retries per provider-backed action (floor `0`, integers only)                          |
| `PROVIDER_ACTION_RETRY_INITIAL_BACKOFF_MS` |        `1000` | First retry backoff delay                                                              |
| `PROVIDER_ACTION_RETRY_BASE`               |           `2` | Exponential backoff multiplier (minimum `1`)                                           |
| `PROVIDER_SEARCH_MAX_RUNTIME_MS`           |       `75000` | Per-attempt cap on a search action's pagination loop before it returns partial results |

These apply to provider actions only — the shared retrier keeps its library
defaults for unrelated retried actions, and explicit per-call options always
win. Unset, the deployment behaves exactly as before. To bound provider spend
during an outage without a redeploy:

```bash
npx convex env set PROVIDER_ACTION_RETRY_MAX_FAILURES 1 --prod
npx convex env set PROVIDER_SEARCH_MAX_RUNTIME_MS 30000 --prod
```

### Emergency Brake: `PAUSE_AUTONOMOUS_JOBS`

Background automation spends paid provider credits around the clock: recovery
crons retry failed work, the tenant scheduler dispatches queued jobs, and
scheduled retries re-run failed qualifications. `PAUSE_AUTONOMOUS_JOBS=true`
(also accepts `1`) turns the brake into a complete stop for background work:

- Recovery and retry crons claim nothing (automatic plans, qualifications,
  workspace memory embeddings, stale setup workflows, X DM subscriptions).
- The tenant scheduler dispatches nothing, and scheduled qualification
  retries start nothing. The prospecting workflow auto-recovery also re-checks
  the flag on a 15 minute poll and resumes automatically after the brake is
  lifted.
- Maintenance crons skip their runs: usage cycle rollover, tenant lane and
  pool reconciliation, expired lease reaping, job history cleanup, discovery
  monitor retirement, SocialAPI monitor cost reconciliation, expired outreach
  response monitor cleanup, SocialAPI receipt cleanup, legacy prospect RAG
  cleanup, and complimentary grant recovery.

This halts a credit or budget leak without a redeploy. Unset the variable or
set it to `false` to resume; gated crons pick work back up within one cron
interval.

Two related guards are always on and do not depend on this flag: memory
evaluation skips paused, stopped, plan-limited, and deleting workspaces, and
enrichment only starts while the workspace's discovery pipeline is running.
Automatic prospecting recovery is also capped at three attempts per failure
episode, after which the workspace waits for a user retry.

```bash
npx convex env set PAUSE_AUTONOMOUS_JOBS true          # dev deployment
npx convex env set PAUSE_AUTONOMOUS_JOBS true --prod   # production
npx convex env set PAUSE_AUTONOMOUS_JOBS false         # resume
```

The flag is read inside each gated function before any database read, so a
paused deployment costs no database operations. It is a Convex-only variable:
set it on the Convex deployment, not in the hosting project. Jobs that were
already running finish, user-facing flows and manual chat-initiated plan work
are unaffected, and nothing is queued or cancelled. Leave the variable unset
or `false` for normal operation.

### Qualification failure fail-safes

Two guards bound qualification spend without any configuration:

- Automatic qualification retries stop after five failed workflow runs per
  prospect. The prospect keeps its failure state, and a manual resume from the
  agent status dialog starts a fresh bounded retry budget.
- When the AI provider reports an out-of-credit error (HTTP 402), the
  workspace's automation pauses with an "AI credits ran out" status instead of
  retrying billable failures. Resuming from the agent status dialog works once
  credits are added.

Every structured-generation model attempt — including failed ones — is
recorded in `agentUsageEvents` with workspace attribution and cost, so
per-workspace spend is visible in the database.

## SocialAPI And LinkdAPI Budgets

Budgets are shared at the provider level across users and workspaces. This prevents aggregate platform traffic from exceeding the configured account limits when multiple workspaces run concurrently.

| Variable                                    | Code fallback | Meaning                                                         |
| ------------------------------------------- | ------------: | --------------------------------------------------------------- |
| `SOCIALAPI_REQUESTS_PER_MINUTE`             |         `500` | Hard SocialAPI request budget                                   |
| `SOCIALAPI_TARGET_REQUESTS_PER_MINUTE`      |         `300` | Paced SocialAPI operating target; cannot exceed the hard budget |
| `SOCIALAPI_BUDGET_RESERVATION_MAX_ATTEMPTS` |          `12` | Attempts to reserve provider capacity                           |
| `SOCIALAPI_OCC_RETRY_BASE_MS`               |          `25` | Base retry delay after budget-record contention                 |
| `SOCIALAPI_OCC_RETRY_JITTER_MS`             |          `40` | Contention retry jitter                                         |
| `LINKDAPI_REQUESTS_PER_MINUTE`              |          `30` | Hard LinkdAPI request budget                                    |
| `LINKDAPI_TARGET_REQUESTS_PER_MINUTE`       |          `24` | Paced LinkdAPI operating target; cannot exceed the hard budget  |
| `LINKDAPI_BUDGET_RESERVATION_MAX_ATTEMPTS`  |          `12` | Attempts to reserve provider capacity                           |
| `LINKDAPI_OCC_RETRY_BASE_MS`                |          `25` | Base retry delay after budget-record contention                 |
| `LINKDAPI_OCC_RETRY_JITTER_MS`              |          `40` | Contention retry jitter                                         |

Set hard limits to the real provider-account allowance. Set target limits at or below the hard limits; lower targets leave headroom for latency, retries, provider enforcement differences, and traffic bursts.

### SocialAPI Monitor Billing Discipline

SocialAPI bills a monitor for as long as it exists on their side, independent
of app activity. Three mechanisms keep that spend bounded:

- Dormant workspaces: the hourly `reconcile socialapi monitor costs` cron
  deletes seed monitors of paused, stopped, plan-limited, and deleting
  workspaces on SocialAPI's side and marks their rows deleted. Resuming a
  workspace re-creates monitors for its conversation seeds.
- Deletion: the workspace deletion workflow deletes remote monitors before
  local rows are swept, so deleting a workspace can no longer leak monitors.
- Drift and orphans: the same cron lists remote monitors and deletes ones
  with no tracked row (orphans), and marks tracked rows deleted when their
  remote monitor is gone. Outreach response monitors additionally expire
  after 7 days via the hourly `delete expired outreach response monitors`
  cron.

The cron-driven mechanisms (dormant drain, drift and orphans, expired
outreach response monitors) run behind the `PAUSE_AUTONOMOUS_JOBS` brake;
completing a cron cleanup requires lifting the brake temporarily. Workspace
deletion releases its monitors regardless of the brake.

## Workpools

| Variable                                 | Code fallback | Meaning                                        |
| ---------------------------------------- | ------------: | ---------------------------------------------- |
| `QUALIFICATION_MAX_PARALLELISM`          |          `10` | Concurrent qualification work                  |
| `QUALIFICATION_RETRY_MAX_ATTEMPTS`       |           `3` | Qualification attempts                         |
| `QUALIFICATION_RETRY_INITIAL_BACKOFF_MS` |        `1000` | Initial qualification retry delay              |
| `ENRICHMENT_MAX_PARALLELISM`             |          `10` | Concurrent enrichment work                     |
| `ENRICHMENT_RETRY_MAX_ATTEMPTS`          |           `3` | Enrichment attempts                            |
| `ENRICHMENT_RETRY_INITIAL_BACKOFF_MS`    |        `1000` | Initial enrichment retry delay                 |
| `OUTREACH_PLAN_MAX_PARALLELISM`          |           `5` | Concurrent outreach-plan work                  |
| `OUTREACH_PLAN_RETRY_MAX_ATTEMPTS`       |           `3` | Outreach-plan attempts                         |
| `OUTREACH_PLAN_RETRY_INITIAL_BACKOFF_MS` |        `2000` | Initial outreach-plan retry delay              |
| `WORKPOOL_RETRY_BACKOFF_BASE`            |           `2` | Shared workpool exponential backoff multiplier |

Increasing workpool parallelism without increasing provider capacity can increase queueing, contention, and rate-limit responses rather than improve throughput.

## Provider Circuit Breakers

| Variable                                  | Code fallback | Meaning                                                          |
| ----------------------------------------- | ------------: | ---------------------------------------------------------------- |
| `PROVIDER_CIRCUIT_PROBE_INTERVAL_SECONDS` |         `120` | Delay between recovery probes                                    |
| `PROVIDER_CIRCUIT_PROBE_LEASE_SECONDS`    |          `30` | Exclusive probe lease duration                                   |
| `PROVIDER_TRANSIENT_FAILURES_BEFORE_OPEN` |           `3` | Consecutive transient failures before opening a provider circuit |
| `PROVIDER_RATE_LIMIT_RETRY_SECONDS`       |          `60` | Default retry delay for rate limits without provider guidance    |
| `PROVIDER_TRANSIENT_RETRY_SECONDS`        |          `60` | Default retry delay for transient provider failures              |

## Optional Overrides

These settings are not required for a normal installation. Leave them unset unless the default behavior needs to change.

| Variable                         | Location                        | Behavior when set / fallback when unset                                                                                                                                                                                       |
| -------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LANDING_USE_MOCK_TESTIMONIALS`  | Main Next.js server environment | Set to `1` to allow fictional testimonial fallback when no live testimonials are returned. Development already allows this fallback; leave unset on public production sites. It does not replace available live testimonials. |
| `TWITTER_LINK_RESOLVER_BASE_URL` | Convex                          | Public main-app origin used by the X/Twitter profile-link resolution fallback. Defaults to `NEXT_PUBLIC_SITE_URL`. The destination must serve the app's link-resolution endpoint; use your own deployment's origin.           |
| `LOG_ENVIRONMENT`                | Runtime emitting logs           | Overrides the log `environment` label. Otherwise uses the resolved deployment environment.                                                                                                                                    |
| `LOG_DEPLOYMENT_ENVIRONMENT`     | Runtime emitting logs           | Overrides the log `deploymentEnvironment` label. Otherwise derives it from `CONVEX_DEPLOYMENT`, then `VERCEL_ENV` / `NODE_ENV`, then `development`.                                                                           |
| `SERVICE_VERSION`                | Runtime emitting logs           | Overrides the version attached to logs; defaults to `package.json` version.                                                                                                                                                   |
| `COMMIT_SHA`                     | Runtime emitting logs           | Supplies commit metadata when `VERCEL_GIT_COMMIT_SHA` is unavailable; otherwise omitted.                                                                                                                                      |

Logging overrides affect metadata, not deployment selection or feature flags. For Next.js server logs, set them in the main hosting project or `.env.local`; for Convex logs, set them on that Convex deployment. Host/runtime metadata such as `NODE_ENV`, `NEXT_RUNTIME`, `VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA`, `VERCEL_REGION`, `VERCEL_DEPLOYMENT_ID`, `AWS_REGION`, and `HOSTNAME` is normally supplied by the platform, not copied into the env template.

## Feature Flags And Reserved Variables

| Variable                                    | Status                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_BACKEND_STATUS_BANNER`         | Show a fixed site-wide downtime banner on landing and app (`true` / `1` / `yes` / `on`)                                         |
| `NEXT_PUBLIC_BACKEND_STATUS_BANNER_MESSAGE` | Optional banner copy override; defaults to a clear backend-unavailable notice                                                   |
| `SETUP_PREVIEW_FAST_PATH`                   | Legacy real-preview enrichment compatibility only; leave unset for new installations. New synthetic onboarding does not use it. |
| `XAI_API_KEY`                               | Reserved/currently unused; setting it has no effect                                                                             |
| `XAI_BASE_URL`                              | Reserved/currently unused; setting it has no effect                                                                             |
| `NEXT_PUBLIC_DISABLE_LLM_FILTER`            | Reserved/currently unused; setting it has no effect                                                                             |

Reserved variables remain in `.env.example` so intended future integration points are explicit without implying that they currently change application behavior.

## Development-Only Benchmark Variables

These Convex variables are managed automatically by the benchmark CLI against a development deployment. Leave all of them unset in production; when unset, production behavior is unchanged.

| Variable                               | Purpose                                                                                                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BENCHMARK_LEARNING_OFF_WORKSPACE_IDS` | Comma-separated workspace IDs for the benchmark's learning-off control group                                                                                                              |
| `BENCHMARK_POOL_LIMITS`                | JSON overriding workflow and worker pool concurrency for a Convex Starter dev deployment                                                                                                  |
| `BENCHMARK_KEYWORD_POST_SEARCH_LIMIT`  | Caps LinkdAPI keyword post-search calls per benchmark workspace cycle during enrichment                                                                                                   |
| `BENCHMARK_HALTED_WORKSPACE_ID`        | Kill switch while stopping a benchmark workspace; refuses new LinkdAPI reservations during teardown (calls that already hold a reservation still complete)                                |
| `BENCHMARK_MATCH_LIMIT_PER_CYCLE`      | Match threshold per benchmark workspace cycle; once reached, parks subsequent qualification work (in-flight qualifications that already passed the gate may still finish above the limit) |
| `BENCHMARK_MATCH_LIMIT_PER_QUERY`      | Match threshold across all cycles for a benchmark prompt; once reached, stops further cycles (in-flight qualifications that already passed the gate may still finish above the limit)     |

Local CLI inputs for running benchmarks live in `.env.benchmark.local` (copied from `.env.benchmark.example`). See [benchmarks/README.md](../benchmarks/README.md) for setup and usage.

## Deployment Checklist

Before enabling a feature in development or production:

1. Set backend variables on the intended Convex deployment and frontend variables in the correct hosting project and environment. Local files do not configure either hosted store.
2. Confirm the selected deployment in the Convex dashboard. If you use `npx convex env list`, remember that it prints secret values.
3. Keep `PROSPECTING_AUTO_RESCHEDULE=0` in development unless continuous provider usage is intentional.
4. Keep `INLINE_AUTOCOMPLETE_ENABLED=0` in development unless you intentionally want composer autocomplete AI calls. Set `1` in production when autocomplete should be available.
5. Confirm provider hard limits match the actual API account plan.
6. Configure provider callback and webhook URLs for the correct Convex site URL.
7. Test with development credentials before applying production values.
8. Never copy production secrets into development or commit them to the repository.
9. For billing, confirm [plan availability](#plan-availability) on the intended Convex deployment and align the matching Polar catalog. Deploy the availability backend before the frontend that queries it.
10. For marketing/blog pages, deploy the isolated demo and configure both build-time origins using the [interactive demo setup](#interactive-demos). Verify playback from the configured site origin before merging.
