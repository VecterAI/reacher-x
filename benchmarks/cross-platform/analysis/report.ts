import { z } from "zod";
import { bar, chartBlock, percent, wilsonText } from "../../core/analysis/bars";
import {
  PersonalDataError,
  personalDataFindings,
} from "../../core/analysis/publish";
import { sha256Schema } from "../../core/setup/manifest";
import { CONTENDER_CATALOG } from "../providers/catalog";
import {
  DIFFICULTY_TIERS,
  PROVIDER_CATEGORIES,
  PROVIDER_IDS,
  type ProviderCategory,
} from "../setup/schema";
import {
  COMPANY_SEED_TYPES,
  PERSON_SEED_TYPES,
  TARGET_PLATFORMS,
} from "../validation/normalize";
import type {
  CrossPlatformSummary,
  SliceMetrics,
  TrackSummary,
} from "./metrics";

const CATEGORY_LABELS: Readonly<Record<ProviderCategory, string>> = {
  purpose_built: "Purpose-Built Entity APIs",
  web_research: "AI Web Search / Research APIs",
  tool_router: "Tool Routers / Wrappers",
};

const proportionSchema = z.strictObject({
  successes: z.number().int().nonnegative(),
  trials: z.number().int().nonnegative(),
  interval: z
    .strictObject({
      method: z.literal("wilson"),
      confidence: z.literal(0.95),
      lower: z.number().finite().min(0).max(1),
      upper: z.number().finite().min(0).max(1),
    })
    .nullable(),
});

const sliceMetricsSchema = z.strictObject({
  applicableEntities: z.number().int().nonnegative(),
  executedCalls: z.number().int().nonnegative(),
  completedCalls: z.number().int().nonnegative(),
  notSentCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  timeoutCount: z.number().int().nonnegative(),
  ambiguousCount: z.number().int().nonnegative(),
  expectedTargets: z.number().int().nonnegative(),
  matchedTargets: z.number().int().nonnegative(),
  recall: proportionSchema.nullable(),
  scoredPredictions: z.number().int().nonnegative(),
  wrongEntities: z.number().int().nonnegative(),
  wrongEntityRate: proportionSchema.nullable(),
  absentTested: z.number().int().nonnegative(),
  absentFabrications: z.number().int().nonnegative(),
  absentFabricationRate: proportionSchema.nullable(),
  unverifiedExtras: z.number().int().nonnegative(),
  exactAllFoundEntities: z.number().int().nonnegative(),
  exactAllFoundRate: proportionSchema.nullable(),
  depthMatchedEntities: z.number().int().nonnegative(),
  meanDepthScore: z.number().finite().min(0).max(1).nullable(),
  latencyP50Ms: z.number().finite().nonnegative().nullable(),
  latencyP95Ms: z.number().finite().nonnegative().nullable(),
  pricedCalls: z.number().int().nonnegative(),
  unpricedCalls: z.number().int().nonnegative(),
  totalCostUsd: z.number().finite().nonnegative().nullable(),
  costPerCorrectProfileUsd: z.number().finite().nonnegative().nullable(),
  uncreditedCalls: z.number().int().nonnegative(),
  totalCredits: z.number().finite().nonnegative().nullable(),
  creditsPerCorrectProfile: z.number().finite().nonnegative().nullable(),
});

const seedSliceSchema = z.strictObject({
  seedType: z.enum(PERSON_SEED_TYPES),
  metrics: sliceMetricsSchema,
});

const platformSliceSchema = z.strictObject({
  platform: z.enum(TARGET_PLATFORMS),
  metrics: sliceMetricsSchema,
});

const contenderTrackSummarySchema = z.strictObject({
  contenderId: z.enum(PROVIDER_IDS),
  contenderLabel: z.string().min(1),
  category: z.enum(PROVIDER_CATEGORIES),
  kind: z.enum(["person", "company"]),
  supported: z.boolean(),
  overall: sliceMetricsSchema,
  seedSlices: z.array(seedSliceSchema),
  byTier: z.strictObject({
    easy: sliceMetricsSchema,
    medium: sliceMetricsSchema,
    hard: sliceMetricsSchema,
  }),
  platformSlices: z.array(platformSliceSchema),
});

const categoryTrackSummarySchema = z.strictObject({
  category: z.enum(PROVIDER_CATEGORIES),
  kind: z.enum(["person", "company"]),
  metrics: sliceMetricsSchema,
});

const trackSummarySchema = z.strictObject({
  kind: z.enum(["person", "company"]),
  entityCount: z.number().int().nonnegative(),
  contenders: z.array(contenderTrackSummarySchema),
  categories: z.array(categoryTrackSummarySchema),
});

export const publicCrossPlatformReportSchema = z.strictObject({
  runId: z.string().regex(/^(?:run-(?:smoke|main)|dry-run)$/),
  step: z.enum(["smoke", "main"]),
  isSynthetic: z.boolean(),
  datasetDigest: sha256Schema,
  generatedAt: z.iso.datetime({ offset: true }),
  peopleTrack: trackSummarySchema,
  companyTrack: trackSummarySchema,
});

export type PublicCrossPlatformReport = Readonly<{
  runId: string;
  step: "smoke" | "main";
  isSynthetic: boolean;
  datasetDigest: string;
  generatedAt: string;
  peopleTrack: TrackSummary;
  companyTrack: TrackSummary;
}>;

const APPROVED_PROVIDER_SET = new Set<string>(PROVIDER_IDS);
const APPROVED_DISPLAY_SET = new Set<string>(
  PROVIDER_IDS.map((id) => CONTENDER_CATALOG[id].displayName)
);

/** A live report is run-<step> and never synthetic; dry-run is always synthetic. */
function assertReportIdentityConsistent(
  report: PublicCrossPlatformReport
): void {
  if (report.runId === "dry-run") {
    if (!report.isSynthetic) {
      throw new Error("Report runId=dry-run must be marked synthetic.");
    }
    return;
  }
  if (report.isSynthetic) {
    throw new Error(`Live report ${report.runId} cannot be marked synthetic.`);
  }
  if (report.runId !== `run-${report.step}`) {
    throw new Error(
      `Report runId=${report.runId} does not match step=${report.step}.`
    );
  }
}

/** Ensures the aggregate report holds strictly aggregate numbers and approved labels only. */
export function assertCrossPlatformReportSafe(
  report: PublicCrossPlatformReport
): void {
  publicCrossPlatformReportSchema.parse(report);
  assertReportIdentityConsistent(report);
  const findings = personalDataFindings(report);
  const textViolations: string[] = [];

  for (const track of [report.peopleTrack, report.companyTrack]) {
    for (const contender of track.contenders) {
      if (!APPROVED_PROVIDER_SET.has(contender.contenderId)) {
        textViolations.push(`unapproved contenderId: ${contender.contenderId}`);
      }
      if (!APPROVED_DISPLAY_SET.has(contender.contenderLabel)) {
        textViolations.push(
          `unapproved contenderLabel: ${contender.contenderLabel}`
        );
      }
    }
  }

  const allFindings = [...findings, ...textViolations];
  if (allFindings.length > 0) {
    throw new PersonalDataError(
      `Refusing to write cross-platform report: unexpected or personal fields detected (${allFindings.join("; ")}).`
    );
  }
}

function formatMs(ms: number | null): string {
  if (ms === null) return "n/a";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCostRate(slice: SliceMetrics): string {
  if (slice.costPerCorrectProfileUsd !== null) {
    return `$${slice.costPerCorrectProfileUsd.toFixed(4)}/hit`;
  }
  if (slice.creditsPerCorrectProfile !== null) {
    return `${slice.creditsPerCorrectProfile.toFixed(2)} cr/hit`;
  }
  if (slice.totalCredits !== null && slice.unpricedCalls > 0) {
    return `${slice.totalCredits} cr (${slice.uncreditedCalls > 0 ? "partial, " : ""}unpriced)`;
  }
  return "n/a";
}

function formatShareRate(num: number, den: number): string {
  if (den <= 0) return "n/a";
  return percent(num / den);
}

function renderTrackOverviewChart(
  track: TrackSummary,
  title: string
): string[] {
  const headers = [
    "Contender",
    "Target recall",
    "Recall",
    "Hits",
    "Units run",
    "95% CI",
    "Wrong",
    "Depth",
    "p50",
    "Unit cost",
  ];
  const rows = track.contenders.map((contender) => {
    const s = contender.overall;
    if (!contender.supported) {
      return {
        label: contender.contenderId,
        value: null,
        shown: "n/a",
        details: ["0/0", "people-only"],
      };
    }
    const share =
      s.expectedTargets > 0 ? s.matchedTargets / s.expectedTargets : null;
    const wrongText =
      s.scoredPredictions > 0
        ? `${formatShareRate(s.wrongEntities, s.scoredPredictions)} (${s.wrongEntities}/${s.scoredPredictions})`
        : "n/a";
    const depthText =
      s.meanDepthScore !== null ? percent(s.meanDepthScore) : "n/a";
    const ciText = s.recall?.interval ? wilsonText(s.recall.interval) : "n/a";
    // Recall covers executed units only, so show how much of the track ran.
    const eligibleUnits = s.executedCalls + s.notSentCount;
    const unitsText = `${s.executedCalls}/${eligibleUnits}${s.executedCalls < eligibleUnits ? " (partial)" : ""}`;

    return {
      label: contender.contenderId,
      value: share,
      shown: share !== null ? percent(share) : "n/a",
      details: [
        `${s.matchedTargets}/${s.expectedTargets}`,
        unitsText,
        ciText,
        wrongText,
        depthText,
        formatMs(s.latencyP50Ms),
        formatCostRate(s),
      ],
    };
  });

  return chartBlock(title, headers, rows);
}

function renderMatrixTable(
  title: string,
  track: TrackSummary,
  columnKeys: readonly string[],
  pickSlice: (
    contender: TrackSummary["contenders"][number],
    key: string
  ) => SliceMetrics
): string[] {
  const lines: string[] = [
    `### ${title}`,
    "",
    `| Contender | ${columnKeys.join(" | ")} |`,
    `| :--- | ${columnKeys.map(() => ":---").join(" | ")} |`,
  ];

  for (const contender of track.contenders) {
    const cells = columnKeys.map((key) => {
      if (!contender.supported) return "n/a";
      const s = pickSlice(contender, key);
      if (s.expectedTargets === 0) return "n/a";
      return `${percent(s.matchedTargets / s.expectedTargets)} (${s.matchedTargets}/${s.expectedTargets})`;
    });
    lines.push(`| ${contender.contenderId} | ${cells.join(" | ")} |`);
  }
  lines.push("");
  return lines;
}

function renderNegativesAndLatencyTable(track: TrackSummary): string[] {
  const lines: string[] = [
    `### ${track.kind === "person" ? "People" : "Companies"}: Negatives, Errors, and Latency`,
    "",
    "| Contender | Category | Exact All-Found | Absent-Platform Fabrications | Unverified Extras | Errors / Timeouts / Ambiguous | Latency p50 / p95 | Total USD | Total Credits |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const contender of track.contenders) {
    if (!contender.supported) {
      lines.push(
        `| ${contender.contenderId} | ${CATEGORY_LABELS[contender.category]} | n/a | n/a | n/a | n/a | n/a | n/a | n/a |`
      );
      continue;
    }
    const s = contender.overall;
    const exactTrials = s.exactAllFoundRate?.trials ?? 0;
    const exactText =
      exactTrials > 0
        ? `${formatShareRate(s.exactAllFoundEntities, exactTrials)} (${s.exactAllFoundEntities}/${exactTrials})`
        : "n/a";
    const absentText =
      s.absentTested > 0
        ? `${formatShareRate(s.absentFabrications, s.absentTested)} (${s.absentFabrications}/${s.absentTested})`
        : "n/a";
    const usdText =
      s.totalCostUsd !== null
        ? `$${s.totalCostUsd.toFixed(4)}${s.unpricedCalls > 0 ? " (partial)" : ""}`
        : "n/a";
    const crText =
      s.totalCredits !== null
        ? `${s.totalCredits}${s.uncreditedCalls > 0 ? " (partial)" : ""}`
        : "n/a";
    lines.push(
      `| ${contender.contenderId} | ${CATEGORY_LABELS[contender.category]} | ${exactText} | ${absentText} | ${s.unverifiedExtras} | ${s.errorCount} / ${s.timeoutCount} / ${s.ambiguousCount} | ${formatMs(s.latencyP50Ms)} / ${formatMs(s.latencyP95Ms)} | ${usdText} | ${crText} |`
    );
  }
  lines.push("");
  return lines;
}

function renderCategoryTable(track: TrackSummary): string[] {
  const lines: string[] = [
    `### ${track.kind === "person" ? "People" : "Companies"}: Category Rollup`,
    "",
    "| Category | Recall | Hits | Wrong-Entity Rate | Mean Depth |",
    "| :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const cat of track.categories) {
    const s = cat.metrics;
    const recallText =
      s.expectedTargets > 0
        ? `${percent(s.matchedTargets / s.expectedTargets)} (${bar(s.matchedTargets / s.expectedTargets)})`
        : "n/a";
    const wrongText =
      s.scoredPredictions > 0
        ? formatShareRate(s.wrongEntities, s.scoredPredictions)
        : "n/a";
    const depthText =
      s.meanDepthScore !== null ? percent(s.meanDepthScore) : "n/a";
    lines.push(
      `| ${CATEGORY_LABELS[cat.category]} | ${recallText} | ${s.matchedTargets}/${s.expectedTargets} | ${wrongText} | ${depthText} |`
    );
  }
  lines.push("");
  return lines;
}

export function renderCrossPlatformMarkdown(
  report: PublicCrossPlatformReport
): string {
  assertCrossPlatformReportSafe(report);

  const syntheticNotice = report.isSynthetic
    ? [
        "> NOTE: Generated from synthetic --dry-run fixtures. Zero paid API calls or real benchmark findings.",
        "",
      ]
    : [];

  const personSeeds: readonly string[] = PERSON_SEED_TYPES;
  const companySeeds: readonly string[] = COMPANY_SEED_TYPES;
  const targetCols: readonly string[] = TARGET_PLATFORMS;

  const sections: string[] = [
    `# Cross-Platform Profile Discovery Benchmark (${report.step})`,
    "",
    ...syntheticNotice,
    `- Run ID: \`${report.runId}\``,
    `- Dataset SHA-256: \`${report.datasetDigest}\``,
    `- Generated: \`${report.generatedAt}\``,
    `- Counts: ${report.peopleTrack.entityCount} People + ${report.companyTrack.entityCount} Companies`,
    "",
    `## Track 1: People (${report.peopleTrack.entityCount} entities)`,
    "",
    ...renderTrackOverviewChart(
      report.peopleTrack,
      `People Track · Cross-Platform Target Recall (${report.peopleTrack.entityCount} entities)`
    ),
    "",
    ...renderCategoryTable(report.peopleTrack),
    ...renderMatrixTable(
      "People: Recall by Single-Seed Type",
      report.peopleTrack,
      personSeeds,
      (c, key) =>
        c.seedSlices.find((s) => s.seedType === key)?.metrics ?? c.overall
    ),
    ...renderMatrixTable(
      "People: Recall by Difficulty Tier",
      report.peopleTrack,
      DIFFICULTY_TIERS,
      (c, key) => c.byTier[key as (typeof DIFFICULTY_TIERS)[number]]
    ),
    ...renderMatrixTable(
      "People: Recall by Target Platform",
      report.peopleTrack,
      targetCols,
      (c, key) =>
        c.platformSlices.find((p) => p.platform === key)?.metrics ?? c.overall
    ),
    ...renderNegativesAndLatencyTable(report.peopleTrack),
    `## Track 2: Companies (${report.companyTrack.entityCount} entities)`,
    "",
    ...renderTrackOverviewChart(
      report.companyTrack,
      `Company Track · Cross-Platform Target Recall (${report.companyTrack.entityCount} entities)`
    ),
    "",
    ...renderCategoryTable(report.companyTrack),
    ...renderMatrixTable(
      "Companies: Recall by Single-Seed Type",
      report.companyTrack,
      companySeeds,
      (c, key) =>
        c.seedSlices.find((s) => s.seedType === key)?.metrics ?? c.overall
    ),
    ...renderMatrixTable(
      "Companies: Recall by Difficulty Tier",
      report.companyTrack,
      DIFFICULTY_TIERS,
      (c, key) => c.byTier[key as (typeof DIFFICULTY_TIERS)[number]]
    ),
    ...renderMatrixTable(
      "Companies: Recall by Target Platform",
      report.companyTrack,
      targetCols,
      (c, key) =>
        c.platformSlices.find((p) => p.platform === key)?.metrics ?? c.overall
    ),
    ...renderNegativesAndLatencyTable(report.companyTrack),
  ];

  return sections.join("\n");
}

export function buildPublicCrossPlatformReport(
  params: Readonly<{
    runId: string;
    step: "smoke" | "main";
    isSynthetic: boolean;
    datasetDigest: string;
    generatedAt?: string;
    summary: CrossPlatformSummary;
  }>
): PublicCrossPlatformReport {
  const report: PublicCrossPlatformReport = {
    runId: params.runId,
    step: params.step,
    isSynthetic: params.isSynthetic,
    datasetDigest: params.datasetDigest,
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    peopleTrack: params.summary.person,
    companyTrack: params.summary.company,
  };
  assertCrossPlatformReportSafe(report);
  return report;
}
