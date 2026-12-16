import { FileCheckpointStore } from "../../core/execution/checkpoints";
import {
  writeCrossPlatformVendorPreviews,
  type VendorPreviewEntry,
} from "../analysis/preview";
import {
  summarizeCrossPlatform,
  type CrossPlatformSummary,
} from "../analysis/metrics";
import { loadFrozenDataset, type FreezeStep } from "../setup/freeze";
import {
  PROVIDER_IDS,
  type LookupOutcome,
  type ProviderId,
} from "../setup/schema";
import {
  gradeEntityOutcome,
  type GradedEntityResult,
} from "../validation/grade";
import { loadSavedCheckpoints, makeUnitId, type UnitCheckpoint } from "./live";

export type CrossPlatformEvaluation = Readonly<{
  step: FreezeStep;
  runId: string;
  datasetDigest: string;
  evaluatedAt: string;
  gradedResults: readonly GradedEntityResult[];
  summary: CrossPlatformSummary;
  vendorPreviewPaths: readonly string[];
}>;

type CheckpointState = Readonly<
  | { kind: "graded"; outcome: LookupOutcome; reason: null }
  | { kind: "not_sent" | "failed" | "ambiguous"; reason: string | null }
>;

// The live runner writes this reason when Ctrl+C lands before any request left.
const INTERRUPTED_BEFORE_SEND = /^(Interrupted|Stopped) before sending/i;

/**
 * Maps a saved checkpoint to how it is graded. not_sent is kept for units that
 * were skipped or never started; recorded failures and unfinished sends stay
 * visible instead of looking unsent.
 */
export function resolveCheckpointState(
  cp: UnitCheckpoint | undefined
): CheckpointState {
  if (!cp) return { kind: "not_sent", reason: null };
  switch (cp.status) {
    case "not_sent":
      return { kind: "not_sent", reason: cp.reason ?? null };
    case "completed":
      return cp.outcome
        ? { kind: "graded", outcome: cp.outcome, reason: null }
        : {
            kind: "failed",
            reason: cp.reason ?? "Completed checkpoint has no saved outcome.",
          };
    case "failed":
      if (cp.reason && INTERRUPTED_BEFORE_SEND.test(cp.reason)) {
        return { kind: "not_sent", reason: cp.reason };
      }
      return { kind: "failed", reason: cp.reason ?? "Lookup failed." };
    case "started":
      return {
        kind: "ambiguous",
        reason:
          cp.reason ??
          "Unit stopped mid-flight; dispatch and spend are unknown.",
      };
  }
}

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
  const previewEntries: VendorPreviewEntry[] = [];

  for (const entity of dataset.entities) {
    for (const providerId of providers) {
      const unitId = makeUnitId(options.step, providerId, entity.id);
      const state = resolveCheckpointState(checkpoints.get(unitId));
      const grade =
        state.kind === "graded"
          ? gradeEntityOutcome(entity, providerId, state.outcome)
          : state.kind === "not_sent"
            ? gradeEntityOutcome(entity, providerId, null, { notSent: true })
            : gradeEntityOutcome(entity, providerId, null, {
                unresolved: state.kind,
              });
      gradedResults.push(grade);
      previewEntries.push({
        contenderId: providerId,
        entity,
        outcome: state.kind === "graded" ? state.outcome : null,
        grade,
        reason: state.reason,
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
