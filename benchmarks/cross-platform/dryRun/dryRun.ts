import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { summarizeCrossPlatform } from "../analysis/metrics";
import {
  buildPublicCrossPlatformReport,
  renderCrossPlatformMarkdown,
  type PublicCrossPlatformReport,
} from "../analysis/report";
import { datasetDigest } from "../setup/dataset";
import { PROVIDER_IDS } from "../setup/schema";
import {
  gradeEntityOutcome,
  type GradedEntityResult,
} from "../validation/grade";
import {
  buildSyntheticCrossPlatformEntities,
  synthesizeContenderOutcome,
} from "./synthetic";

export type CrossPlatformDryRunResult = Readonly<{
  report: PublicCrossPlatformReport;
  markdown: string;
  jsonPath: string;
  markdownPath: string;
}>;

/**
 * Executes the entire scoring, aggregation, PII-guard, and Markdown pipeline
 * offline against strictly synthetic fixtures ($0, zero live network calls).
 */
export async function runCrossPlatformDryRun(
  repositoryRoot: string,
  generatedAt = new Date().toISOString()
): Promise<CrossPlatformDryRunResult> {
  const entities = buildSyntheticCrossPlatformEntities();
  const digest = datasetDigest(entities);
  const graded: GradedEntityResult[] = [];

  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    for (const providerId of PROVIDER_IDS) {
      const outcome = synthesizeContenderOutcome(providerId, entity, i);
      graded.push(
        gradeEntityOutcome(entity, providerId, outcome, {
          notSent: outcome === null,
        })
      );
    }
  }

  const summary = summarizeCrossPlatform(graded);
  const report = buildPublicCrossPlatformReport({
    runId: "dry-run",
    step: "smoke",
    isSynthetic: true,
    datasetDigest: digest,
    generatedAt,
    summary,
  });
  const markdown = renderCrossPlatformMarkdown(report);

  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const jsonPath = "benchmarks/.local/cross-platform/dry-run/report.json";
  const markdownPath = "benchmarks/.local/cross-platform/dry-run/report.md";
  await store.withLock(async () => {
    await store.writePrivate(jsonPath, JSON.stringify(report, null, 2));
    await store.writePrivate(markdownPath, markdown);
  });

  return {
    report,
    markdown,
    jsonPath,
    markdownPath,
  };
}
