import { FileCheckpointStore } from "../../core/execution/checkpoints";
import type {
  CrossPlatformEntity,
  LookupOutcome,
  ProviderId,
} from "../setup/schema";
import { toSeedInput } from "../setup/dataset";
import type { GradedEntityResult } from "../validation/grade";

export type VendorPreviewRow = Readonly<{
  entityId: string;
  kind: CrossPlatformEntity["kind"];
  tier: CrossPlatformEntity["tier"];
  seedType: CrossPlatformEntity["seedType"];
  /** Null when the provider may never have received this seed. */
  seedValue: string | null;
  status: GradedEntityResult["status"];
  endpointsCalled: readonly string[];
  servedBy: string | null;
  discoveredProfiles: LookupOutcome["profiles"];
  matchedTargets: number;
  expectedTargets: number;
  wrongEntities: number;
  absentFabrications: number;
  unverifiedExtras: number;
  depthScore: number | null;
  durationMs: number | null;
  credits: number | null;
  costUsd: number | null;
  platformChecks: GradedEntityResult["platformChecks"];
  errorMessage: string | null;
}>;

export type VendorPreviewEntry = Readonly<{
  contenderId: ProviderId;
  entity: CrossPlatformEntity;
  outcome: LookupOutcome | null;
  grade: GradedEntityResult;
  reason?: string | null;
}>;

export type VendorPreviewFile = Readonly<{
  contenderId: ProviderId;
  runId: string;
  generatedAt: string;
  expiresAfterDays: 3;
  rows: readonly VendorPreviewRow[];
}>;

/**
 * Writes isolated per-contender diagnostics exclusively to git-ignored
 * benchmarks/.local/cross-platform/vendor-preview/ so each provider sees only its own calls.
 * Unsent units are left out. Failed or ambiguous units keep their status and
 * reason but drop the seed and ground truth, since dispatch is not confirmed.
 */
export async function writeCrossPlatformVendorPreviews(
  repositoryRoot: string,
  runId: string,
  entries: readonly VendorPreviewEntry[],
  generatedAt: string = new Date().toISOString()
): Promise<readonly string[]> {
  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const grouped = new Map<ProviderId, VendorPreviewRow[]>();
  const evaluated = new Set<ProviderId>();

  for (const item of entries) {
    evaluated.add(item.contenderId);
    if (item.grade.notSent) continue;
    const dispatched = item.outcome !== null;
    const seed = toSeedInput(item.entity);
    const list = grouped.get(item.contenderId) ?? [];
    list.push({
      entityId: item.entity.id,
      kind: item.entity.kind,
      tier: item.entity.tier,
      seedType: item.entity.seedType,
      seedValue: dispatched ? seed.seedValue : null,
      status: item.grade.status,
      endpointsCalled: item.outcome?.endpointsCalled ?? [],
      servedBy: item.outcome?.servedBy ?? null,
      discoveredProfiles: item.outcome?.profiles ?? {},
      matchedTargets: item.grade.matchedTargets,
      expectedTargets: item.grade.expectedTargets,
      wrongEntities: item.grade.wrongEntities,
      absentFabrications: item.grade.absentFabrications,
      unverifiedExtras: item.grade.unverifiedExtras,
      depthScore: item.grade.depthScore,
      durationMs: item.grade.durationMs,
      credits: item.grade.credits,
      costUsd: item.grade.costUsd,
      platformChecks: dispatched ? item.grade.platformChecks : [],
      errorMessage: item.outcome?.errorMessage ?? item.reason ?? null,
    });
    grouped.set(item.contenderId, list);
  }

  const paths: string[] = [];
  await store.withLock(async () => {
    for (const contenderId of evaluated) {
      const rows = grouped.get(contenderId) ?? [];
      const relPath = `benchmarks/.local/cross-platform/vendor-preview/${runId}-${contenderId}.json`;
      // A contender with nothing sent gets no preview. An older file at the
      // same path is emptied so it cannot be shared by mistake.
      if (rows.length === 0 && (await store.readPrivate(relPath)) === null) {
        continue;
      }
      const preview: VendorPreviewFile = {
        contenderId,
        runId,
        generatedAt,
        expiresAfterDays: 3,
        rows,
      };
      await store.writePrivate(relPath, JSON.stringify(preview, null, 2));
      if (rows.length > 0) paths.push(relPath);
    }
  });
  return paths;
}
