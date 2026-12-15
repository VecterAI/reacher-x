import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { writeCrossPlatformVendorPreviews } from "../analysis/preview";
import {
  summarizeCrossPlatform,
  type CrossPlatformSummary,
} from "../analysis/metrics";
import { loadFrozenDataset, type FreezeStep } from "../setup/freeze";
import {
  PROVIDER_IDS,
  type CrossPlatformEntity,
  type LookupOutcome,
  type ProviderId,
} from "../setup/schema";
import {
  gradeEntityOutcome,
  type GradedEntityResult,
} from "../validation/grade";
import { loadSavedCheckpoints, makeUnitId } from "./live";

export type CrossPlatformEvaluation = Readonly<{
  step: FreezeStep;
  runId: string;
  datasetDigest: string;
  evaluatedAt: string;
  gradedResults: readonly GradedEntityResult[];
  summary: CrossPlatformSummary;
  vendorPreviewPaths: readonly string[];
}>;

export async function evaluateCrossPlatformStep(
  repositoryRoot: string,
  options: Readonly<{
    step: FreezeStep;
    providers?: readonly ProviderId[];
    evaluatedAt?: string;
  }>
): Promise<CrossPlatformEvaluation> {
  const dataset = await loadFrozenDataset(repositoryRoot, options.step);
  const providers =
    options.providers && options.providers.length > 0
      ? options.providers
      : PROVIDER_IDS;
  const checkpoints = await loadSavedCheckpoints(
    repositoryRoot,
    options.step,
    dataset.entities,
    providers
  );

  const runId = `run-${options.step}`;
  const evaluatedAt = options.evaluatedAt ?? new Date().toISOString();
  const gradedResults: GradedEntityResult[] = [];
  const previewEntries: Array<{
    contenderId: ProviderId;
    entity: CrossPlatformEntity;
    outcome: LookupOutcome | null;
    grade: GradedEntityResult;
  }> = [];

  for (const entity of dataset.entities) {
    for (const providerId of providers) {
      const unitId = makeUnitId(options.step, providerId, entity.id);
      const cp = checkpoints.get(unitId);
      if (!cp || cp.status === "not_sent") {
        const grade = gradeEntityOutcome(entity, providerId, null, {
          notSent: true,
        });
        gradedResults.push(grade);
        previewEntries.push({
          contenderId: providerId,
          entity,
          outcome: null,
          grade,
        });
        continue;
      }

      const outcome = cp.outcome;
      const grade = gradeEntityOutcome(entity, providerId, outcome, {
        notSent: outcome === null && cp.status !== "completed",
      });
      gradedResults.push(grade);
      previewEntries.push({
        contenderId: providerId,
        entity,
        outcome,
        grade,
      });
    }
  }

  const summary = summarizeCrossPlatform(gradedResults);
  const vendorPreviewPaths = await writeCrossPlatformVendorPreviews(
    repositoryRoot,
    runId,
    previewEntries,
    evaluatedAt
  );

  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  await store.withLock(() =>
    store.writePrivate(
      `benchmarks/.local/cross-platform/evaluated/${options.step}.json`,
      JSON.stringify(
        {
          step: options.step,
          runId,
          datasetDigest: dataset.digest,
          evaluatedAt,
          summary,
        },
        null,
        2
      )
    )
  );

  return {
    step: options.step,
    runId,
    datasetDigest: dataset.digest,
    evaluatedAt,
    gradedResults,
    summary,
    vendorPreviewPaths,
  };
}
