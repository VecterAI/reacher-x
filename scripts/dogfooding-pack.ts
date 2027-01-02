/**
 * Lean dogfooding outreach pack builder (#304).
 *
 * Reuses ReacherX's merged CSV export builder (`shared/lib/csv/csv.ts`),
 * canonical export columns (`shared/lib/prospectExportColumns.ts`), media
 * library capability rules (`convex/lib/mediaCapabilityCore.ts`), and
 * synthetic `demos/app` scenarios so operators can prepare a buyer sample CSV,
 * demo capture manifest, and approval-first outreach draft in seconds with
 * zero paid provider calls or unintended data leaks.
 *
 * Usage:
 *   pnpm exec tsx scripts/dogfooding-pack.ts \
 *     --buyer "Alex Rivera" \
 *     --audience "Series A SaaS founders hiring senior TypeScript engineers" \
 *     --use-case recruiting \
 *     --channel linkedin_dm \
 *     --out ./tmp/dogfooding-alex
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { Id } from "../convex/_generated/dataModel";
import { assertOutreachMediaCapability } from "../convex/lib/mediaCapabilityCore";
import {
  buildDogfoodingOutreachDraft,
  buildDogfoodingSampleCsv,
  mapChannelToMediaTarget,
  scanDogfoodingContentForLeaks,
  selectDemoScenarioForBuyerGoal,
  type DogfoodingOutreachChannel,
  type DogfoodingProspectSampleRow,
} from "../shared/lib/dogfoodingToolkitCore";
import type { WorkspaceUseCaseKey } from "../shared/lib/workspaceUseCases";

function parseArgs(argv: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      parsed[key] = next;
      i += 1;
    } else {
      parsed[key] = "true";
    }
  }
  return parsed;
}

function buildSyntheticDemoSampleRows(
  audience: string
): DogfoodingProspectSampleRow[] {
  return [
    {
      displayName: "Maya Chen",
      title: "VP of Engineering at Northstar Cloud",
      location: "San Francisco, CA",
      platform: "linkedin",
      profileUrl: "https://www.linkedin.com/in/maya-chen-example",
      website: "https://northstarcloud.example.test",
      fitScore: 94,
      whyTheyMatch: `Matches "${audience}": posted this week about scaling their core engineering team.`,
    },
    {
      displayName: "Devon Brooks",
      title: "Co-founder & CTO at Looma Data",
      location: "New York, NY",
      platform: "twitter",
      profileUrl: "https://x.com/devonbrooks_demo",
      website: "https://loomadata.example.test",
      fitScore: 91,
      whyTheyMatch: `Matches "${audience}": actively discussing technical hiring bottlenecks in public threads.`,
    },
    {
      displayName: "Priya Nair",
      title: "Head of Platform at Fieldwork Systems",
      location: "Austin, TX",
      platform: "linkedin",
      profileUrl: "https://www.linkedin.com/in/priya-nair-example",
      website: "https://fieldwork.example.test",
      fitScore: 88,
      whyTheyMatch: `Matches "${audience}": leading distributed TypeScript services after Series A.`,
    },
  ];
}

function main() {
  const startedMs = performance.now();
  const flags = parseArgs(process.argv.slice(2));
  const buyerName = flags.buyer?.trim() || "Target Buyer";
  const desiredAudience =
    flags.audience?.trim() ||
    "B2B SaaS founders looking for their first 10 design partners";
  const useCaseKey = (flags["use-case"]?.trim() ||
    "customer_prospecting") as WorkspaceUseCaseKey;
  const channel = (flags.channel?.trim() ||
    "linkedin_dm") as DogfoodingOutreachChannel;
  const outDir = path.resolve(flags.out || "tmp/dogfooding-pack");
  const sampleLimit = flags.limit ? Number(flags.limit) : 15;
  const clipPath = flags.clip?.trim();
  const inputJsonPath = flags.input?.trim();

  const discoveryLoadStartMs = performance.now();
  const prospects: DogfoodingProspectSampleRow[] = inputJsonPath
    ? (JSON.parse(
        readFileSync(path.resolve(inputJsonPath), "utf8")
      ) as DogfoodingProspectSampleRow[])
    : buildSyntheticDemoSampleRows(desiredAudience);
  const sampleLoadDurationMs = Number(
    (performance.now() - discoveryLoadStartMs).toFixed(2)
  );

  const csvStartMs = performance.now();
  const csvResult = buildDogfoodingSampleCsv({
    buyerName,
    prospects,
    sampleLimit,
  });
  const csvBuildDurationMs = Number(
    (performance.now() - csvStartMs).toFixed(2)
  );

  const target = mapChannelToMediaTarget(channel);
  const mediaAttachments = [];
  if (channel === "linkedin_dm") {
    mediaAttachments.push({
      uploadId: "dogfooding_csv" as Id<"mediaUploads">,
      url: `file://${csvResult.fileName}`,
      fileName: csvResult.fileName,
      mimeType: "text/csv",
      size: Buffer.byteLength(csvResult.csv, "utf8"),
      kind: "file" as const,
    });
  }
  if (clipPath) {
    const ext = path.extname(clipPath).toLowerCase();
    const isGif = ext === ".gif";
    mediaAttachments.push({
      uploadId: "dogfooding_clip" as Id<"mediaUploads">,
      url: `file://${path.basename(clipPath)}`,
      fileName: path.basename(clipPath),
      mimeType: isGif ? "image/gif" : "video/mp4",
      size: 2 * 1024 * 1024,
      kind: isGif ? ("gif" as const) : ("video" as const),
    });
  }
  assertOutreachMediaCapability({
    platform: target.platform,
    surface: target.surface,
    media: mediaAttachments,
  });

  const draft = buildDogfoodingOutreachDraft({
    buyer: { name: buyerName, channel },
    desiredAudience,
    sampleRows: prospects.slice(0, csvResult.rowCount),
    hasClipAttachment: Boolean(clipPath),
    csvFileName: csvResult.fileName,
  });

  const demoScenario = selectDemoScenarioForBuyerGoal(useCaseKey);
  const capturePlan = {
    mode: "demos_app_synthetic",
    scenario: demoScenario,
    demoCommand: `pnpm --filter reacherx-demos dev`,
    previewPath: `/home/demo/${demoScenario}`,
    recommendedClipDurationSeconds: "10-20s",
    instantDiscoveryAvailable: false,
    note: "Issue #264 (<15s instant discovery) is not yet implemented; run discovery in a workspace cycle first or capture synthetic data from demos/app.",
  };

  const leakScan = scanDogfoodingContentForLeaks({
    artifacts: [
      { source: csvResult.fileName, content: csvResult.csv },
      { source: "outreach-draft.md", content: draft },
      {
        source: "demo-capture-plan.json",
        content: JSON.stringify(capturePlan),
      },
    ],
  });
  if (!leakScan.clean) {
    console.error(
      "[dogfooding-pack] Blocked export due to potential secret or PII exposure:",
      leakScan.findings
    );
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, csvResult.fileName), csvResult.csv, "utf8");
  writeFileSync(path.join(outDir, "outreach-draft.md"), `${draft}\n`, "utf8");
  writeFileSync(
    path.join(outDir, "demo-capture-plan.json"),
    `${JSON.stringify(capturePlan, null, 2)}\n`,
    "utf8"
  );

  const totalLocalPackDurationMs = Number(
    (performance.now() - startedMs).toFixed(2)
  );
  const timingReport = {
    localPackPreparationMs: totalLocalPackDurationMs,
    sampleLoadMs: sampleLoadDurationMs,
    csvBuildMs: csvBuildDurationMs,
    upstreamDiscoveryLatencyMs: null,
    discoveryLatencyNote:
      "Local pack generation only. Upstream workspace discovery latency (provider searches + LLM qualification) is measured separately and currently requires standard workspace discovery cycles until #264 ships.",
    rowCount: csvResult.rowCount,
    channel,
    leakScanClean: leakScan.clean,
  };
  writeFileSync(
    path.join(outDir, "timing-report.json"),
    `${JSON.stringify(timingReport, null, 2)}\n`,
    "utf8"
  );

  console.log(
    JSON.stringify(
      {
        outDir,
        csvFile: csvResult.fileName,
        rowCount: csvResult.rowCount,
        channel,
        demoScenario,
        timingReport,
      },
      null,
      2
    )
  );
}

main();
