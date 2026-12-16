import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildPublicCrossPlatformReport,
  renderCrossPlatformMarkdown,
  type PublicCrossPlatformReport,
} from "../analysis/report";
import { type FreezeStep } from "../setup/freeze";
import {
  evaluateCrossPlatformStep,
  type CrossPlatformEvaluation,
} from "./evaluate";

export const DEFAULT_PUBLIC_RESULTS_REL = "benchmarks/cross-platform/results";

function assertSafePublicDir(
  repositoryRoot: string,
  outputDirRel: string
): string {
  const normalized = outputDirRel.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (
    !normalized.startsWith(DEFAULT_PUBLIC_RESULTS_REL) ||
    normalized.includes(".local") ||
    normalized.includes("..")
  ) {
    throw new Error(
      `Public results must be written to ${DEFAULT_PUBLIC_RESULTS_REL} (refused: ${outputDirRel}).`
    );
  }
  const resolved = path.resolve(repositoryRoot, normalized);
  const rootResolved = path.resolve(repositoryRoot);
  if (!resolved.startsWith(`${rootResolved}${path.sep}`)) {
    throw new Error(
      "Resolved public output directory escapes repository root."
    );
  }
  return resolved;
}

export type PublishCrossPlatformResult = Readonly<{
  runId: string;
  jsonPath: string;
  markdownPath: string;
  report: PublicCrossPlatformReport;
  markdown: string;
}>;

export async function publishCrossPlatformResults(
  repositoryRoot: string,
  options: Readonly<{
    step: FreezeStep;
    runId?: string;
    outputDir?: string;
    generatedAt?: string;
    evaluation?: CrossPlatformEvaluation;
  }>
): Promise<PublishCrossPlatformResult> {
  const evaluation =
    options.evaluation ??
    (await evaluateCrossPlatformStep(repositoryRoot, {
      step: options.step,
      evaluatedAt: options.generatedAt,
    }));

  if (evaluation.step !== options.step) {
    throw new Error(
      `Evaluation is for step=${evaluation.step}, cannot publish step=${options.step}.`
    );
  }

  const runId = options.runId ?? evaluation.runId;
  const outputRel = options.outputDir ?? DEFAULT_PUBLIC_RESULTS_REL;
  const targetDir = assertSafePublicDir(repositoryRoot, outputRel);

  const report = buildPublicCrossPlatformReport({
    runId,
    step: options.step,
    isSynthetic: false,
    datasetDigest: evaluation.datasetDigest,
    generatedAt: options.generatedAt ?? evaluation.evaluatedAt,
    summary: evaluation.summary,
  });

  const markdown = renderCrossPlatformMarkdown(report);
  await mkdir(targetDir, { recursive: true });

  const jsonRel = `${outputRel.replace(/\/+$/, "")}/${runId}.json`;
  const mdRel = `${outputRel.replace(/\/+$/, "")}/${runId}.md`;
  await writeFile(
    path.join(targetDir, `${runId}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8"
  );
  await writeFile(path.join(targetDir, `${runId}.md`), `${markdown}\n`, "utf8");

  return {
    runId,
    jsonPath: jsonRel,
    markdownPath: mdRel,
    report,
    markdown,
  };
}
