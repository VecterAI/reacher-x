# Dogfooding Outreach Toolkit

How the ReacherX team uses ReacherX to market ReacherX with personalized, evidence-based outreach (sample prospect CSVs + short product clips) using existing product infrastructure.

## Current Product Boundaries (Honest Scope)

- **Instant discovery (`#264`) is not yet implemented.** Running real discovery for a buyer's audience currently uses standard workspace prospecting cycles (minutes depending on provider latency and qualification volume), not `< 15s` instant search.
- **CSV export (`#292`) and the media library are live.** This workflow reuses `shared/lib/csv/csv.ts`, `shared/lib/prospectExportColumns.ts`, `ProspectListExportPanel`, `convex/lib/mediaCapabilityCore.ts`, and `demos/app` directly without adding a second export pipeline or video platform.
- **Approval-first outreach stays enforced.** Never auto-send generated outreach drafts; attach assets in the media library and review before sending.

## Lean Operator Workflow (< 5 Minutes Once Matches Exist)

1. **Pick a target buyer** in your own ReacherX workspace (e.g., a SaaS founder hiring engineers or an agency owner seeking B2B clients).
2. **Obtain a qualified sample (10 to 25 matches)** for the buyer's desired audience:
   - **Real workspace data:** Run a workspace for their audience, wait for qualified matches, sort by **Fit score**, and open **Export**. Click **Sample pack** in the Columns section to select the crisp 8-column buyer format (`Name`, `Title`, `Location`, `Platform`, `Profile URL`, `Website`, `Fit score`, `Why they match`) without internal pipeline columns or personal contact info.
   - **Synthetic demo data (zero provider spend):** Use `demos/app` scenarios (`find-potential-customers`, `find-candidates`, `find-creators`, `find-investors`, `find-partners`, etc.) via `scripts/dogfooding-pack.ts`.
3. **Prepare and leak-check the outreach bundle** locally:
   ```bash
   pnpm exec tsx scripts/dogfooding-pack.ts \
     --buyer "Alex Rivera" \
     --audience "Series A SaaS founders hiring senior TypeScript engineers" \
     --use-case recruiting \
     --channel linkedin_dm \
     --out ./tmp/dogfooding-alex
   ```
   The script:
   - Builds the RFC 4180, UTF-8 BOM, formula-injection-protected CSV using `shared/lib/csv/csv.ts`.
   - Validates attachments against `assertOutreachMediaCapability` (`convex/lib/mediaCapabilityCore.ts`).
   - Scans the CSV, draft, and capture plan for accidental API keys, session cookies, Bearer tokens, or unintended emails/phones.
   - Writes `sample.csv`, `outreach-draft.md`, `demo-capture-plan.json`, and `timing-report.json` (separating local packaging time from upstream discovery latency).
4. **Capture a 10 to 20 second clip** reusing `demos/app`:
   - Start the isolated demo app (`pnpm --filter reacherx-demos dev`) and open the scenario path listed in `demo-capture-plan.json` (synthetic fixtures, zero risk of leaking real user accounts).
   - Or record your anonymized workspace tab showing only the filtered sample list.
5. **Upload to ReacherX's media library and send via approval-first outreach:**
   - **LinkedIn DM:** Attach both the `.csv` file (`text/csv`, up to 15 MB) and the `.mp4`/`.gif` clip (up to 15 MB each, 20 MB total across up to 4 files).
   - **X/Twitter DM or reply:** X does not accept `.csv` file attachments (enforced by `assertOutreachMediaCapability`). Attach the `.mp4`/`.gif`/`.png` clip and include the top 3 inline matches from `outreach-draft.md` plus a shareable sample link if desired.
   - **LinkedIn comment:** Attach at most one image or GIF (up to 5 MB); videos and CSVs are rejected.

## Timing Expectations

- **Local sample pack + leak scan + draft generation:** `< 1 second` (deterministic local script).
- **Short clip capture via `demos/app`:** `~1 to 2 minutes` of operator screen capture.
- **Upstream real discovery latency (when not using `demos/app`):** governed by active provider searches and qualification cycles (tracked separately; not `< 15s` until `#264` ships).
