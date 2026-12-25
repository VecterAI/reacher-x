import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  liveTransport,
  recordingTransport,
  type Exchange,
  type Transport,
} from "../../core/calls/http";
import { FileCheckpointStore } from "../../core/execution/checkpoints";
import { BudgetStop } from "../../core/execution/spend";
import { interruptOnSignals } from "../../core/steps/interrupt";
import {
  CONTENDER_CATALOG,
  contenderSupportsEntity,
} from "../providers/catalog";
import { runContenderForEntity } from "../providers/live";
import {
  loadBenchmarkSecrets,
  LookupStop,
  readCrossPlatformConfig,
  type CrossPlatformConfig,
  type LookupContext,
} from "../providers/outcome";
import { loadFrozenDataset, type FreezeStep } from "../setup/freeze";
import {
  lookupOutcomeSchema,
  PROVIDER_IDS,
  type CrossPlatformEntity,
  type ProviderId,
} from "../setup/schema";
import { unitCostBound } from "./plan";

export class SpendApprovalRequiredError extends Error {}
export class AmbiguousCheckpointError extends Error {}
export class CheckpointMismatchError extends Error {}

export const crossPlatformSpendApprovalSchema = z.strictObject({
  step: z.enum(["smoke", "main"]),
  approvedAt: z.iso.datetime({ offset: true }),
  maxTotalUsd: z.number().finite().positive(),
  maxUsdByProvider: z
    .partialRecord(z.enum(PROVIDER_IDS), z.number().finite().nonnegative())
    .optional(),
  maxCreditsByProvider: z
    .partialRecord(z.enum(PROVIDER_IDS), z.number().finite().nonnegative())
    .optional(),
});
export type CrossPlatformSpendApproval = z.infer<
  typeof crossPlatformSpendApprovalSchema
>;

export const unitCheckpointSchema = z.strictObject({
  unitId: z.string().min(1),
  step: z.enum(["smoke", "main"]),
  providerId: z.enum(PROVIDER_IDS),
  entityId: z.string().min(1),
  status: z.enum(["started", "completed", "not_sent", "failed"]),
  startedAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  reason: z.string().optional(),
  outcome: lookupOutcomeSchema.nullable(),
  /** Frozen dataset digest and lookup settings the unit ran with; absent in older checkpoints. */
  datasetDigest: z.string().optional(),
  lookupConfig: z.string().optional(),
});
export type UnitCheckpoint = z.infer<typeof unitCheckpointSchema>;

/** The settings that change what one contender's lookup sends or returns. */
export function lookupConfigKey(
  providerId: ProviderId,
  config: CrossPlatformConfig
): string {
  switch (providerId) {
    case "sixtyfour":
      return `tier=${config.sixtyfourTier}`;
    case "context":
      return `strategy=${config.contextStrategy};mode=${config.contextMode}`;
    case "firecrawl":
      return `mode=${config.firecrawlMode};maxCredits=${config.firecrawlMaxCredits}`;
    case "parallel":
      return `processor=${config.parallelProcessor}`;
    case "treg":
      return `routeMaxCostUsd=${config.tregRouteMaxCostUsd}`;
    default:
      return "default";
  }
}

export function makeUnitId(
  step: FreezeStep,
  providerId: ProviderId,
  entityId: string
): string {
  return `${step}__${providerId}__${entityId}`;
}

async function readOptionalPrivate(
  store: FileCheckpointStore,
  relPath: string
): Promise<string | null> {
  try {
    return await store.readPrivate(relPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function loadSpendApprovalFile(
  repositoryRoot: string,
  approvalFilePath: string,
  step: FreezeStep
): Promise<CrossPlatformSpendApproval> {
  const resolved = path.isAbsolute(approvalFilePath)
    ? approvalFilePath
    : path.resolve(repositoryRoot, approvalFilePath);
  const raw = await readFile(resolved, "utf8");
  const parsed = crossPlatformSpendApprovalSchema.parse(JSON.parse(raw));
  if (parsed.step !== step) {
    throw new SpendApprovalRequiredError(
      `Approval file is for step=${parsed.step}, cannot authorize step=${step}.`
    );
  }
  return parsed;
}

export type LiveRunOptions = Readonly<{
  step: FreezeStep;
  approval?: CrossPlatformSpendApproval;
  approvalFilePath?: string;
  providers?: readonly ProviderId[];
  secrets?: Readonly<Record<string, string>>;
  transport?: Transport;
  config?: CrossPlatformConfig;
  signal?: AbortSignal;
  allowResumeAmbiguous?: boolean;
}>;

export type LiveRunSummary = Readonly<{
  step: FreezeStep;
  executedCount: number;
  reusedCount: number;
  notSentCount: number;
  failedCount: number;
  totalUsdSpent: number;
  interrupted: boolean;
}>;

export async function loadSavedCheckpoints(
  repositoryRoot: string,
  step: FreezeStep,
  entities: readonly CrossPlatformEntity[],
  providers: readonly ProviderId[] = PROVIDER_IDS
): Promise<Map<string, UnitCheckpoint>> {
  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const map = new Map<string, UnitCheckpoint>();
  for (const providerId of providers) {
    for (const entity of entities) {
      const unitId = makeUnitId(step, providerId, entity.id);
      const raw = await readOptionalPrivate(
        store,
        `benchmarks/.local/cross-platform/checkpoints/${unitId}.json`
      );
      if (raw === null) continue;
      // An empty or corrupt file is an unknown state, never a missing unit.
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new AmbiguousCheckpointError(
          `Checkpoint ${unitId} is empty or unreadable. Review it before resuming.`
        );
      }
      map.set(unitId, unitCheckpointSchema.parse(parsed));
    }
  }
  return map;
}

/**
 * Executes a live cross-platform discovery step with crash-safe checkpoints,
 * per-provider spend ceilings, recorded redacted exchanges, and Ctrl+C handling.
 */
export async function runLiveCrossPlatformStep(
  repositoryRoot: string,
  options: LiveRunOptions
): Promise<LiveRunSummary> {
  const approval = options.approval
    ? crossPlatformSpendApprovalSchema.parse(options.approval)
    : options.approvalFilePath
      ? await loadSpendApprovalFile(
          repositoryRoot,
          options.approvalFilePath,
          options.step
        )
      : null;

  if (!approval) {
    throw new SpendApprovalRequiredError(
      "Explicit spend approval is required before calling paid APIs (--approve <approval.json>)."
    );
  }
  if (approval.step !== options.step) {
    throw new SpendApprovalRequiredError(
      `Approval step=${approval.step} does not match requested step=${options.step}.`
    );
  }

  // Undefined means every contender; an explicit empty list is a mistake, not "all".
  const selectedProviders =
    options.providers === undefined
      ? PROVIDER_IDS
      : [...new Set(options.providers)];
  if (selectedProviders.length === 0) {
    throw new Error("No contenders selected for the live run.");
  }

  const dataset = await loadFrozenDataset(repositoryRoot, options.step);
  const secrets =
    options.secrets ?? (await loadBenchmarkSecrets(repositoryRoot));
  const config = options.config ?? readCrossPlatformConfig(process.env);
  const baseTransport = options.transport ?? liveTransport();

  const store = new FileCheckpointStore(repositoryRoot, "cross-platform");
  const interrupt = options.signal ? null : interruptOnSignals();
  const signal = options.signal ?? interrupt?.signal;

  const checkpointQueue = Promise.resolve();
  let lockChain = checkpointQueue;
  const serializedWritePrivate = async (relPath: string, content: string) => {
    lockChain = lockChain.then(() =>
      store.withLock(() => store.writePrivate(relPath, content))
    );
    await lockChain;
  };
  const serializedCheckpointWrite = async (
    unitId: string,
    checkpoint: UnitCheckpoint
  ) => {
    const bound: UnitCheckpoint = {
      ...checkpoint,
      datasetDigest: dataset.digest,
      lookupConfig: lookupConfigKey(checkpoint.providerId, config),
    };
    await serializedWritePrivate(
      `benchmarks/.local/cross-platform/checkpoints/${unitId}.json`,
      JSON.stringify(bound, null, 2)
    );
  };

  try {
    const existing = await loadSavedCheckpoints(
      repositoryRoot,
      options.step,
      dataset.entities,
      selectedProviders
    );

    // Reused results must come from this dataset and these lookup settings.
    for (const cp of existing.values()) {
      if (cp.status !== "completed" && cp.status !== "not_sent") continue;
      const expectedConfig = lookupConfigKey(cp.providerId, config);
      if (
        (cp.datasetDigest !== undefined &&
          cp.datasetDigest !== dataset.digest) ||
        (cp.lookupConfig !== undefined && cp.lookupConfig !== expectedConfig)
      ) {
        throw new CheckpointMismatchError(
          `Checkpoint ${cp.unitId} was recorded with a different dataset or lookup settings (saved ${cp.lookupConfig ?? "unknown"}, now ${expectedConfig}). Restore the original settings or move the checkpoint aside before resuming.`
        );
      }
    }

    // Block immediately if any prior crashed unit left a 'started' state unresolved.
    for (const cp of existing.values()) {
      if (cp.status === "started" && !options.allowResumeAmbiguous) {
        throw new AmbiguousCheckpointError(
          `Unit ${cp.unitId} stopped mid-flight in a previous run. Review ${cp.unitId} before resuming.`
        );
      }
    }

    let totalUsdSpent = 0;
    let totalReservedUsd = 0;
    const usdByProvider = new Map<ProviderId, number>();
    const reservedByProvider = new Map<ProviderId, number>();
    const creditsByProvider = new Map<ProviderId, number>();
    let reusedCount = 0;
    let notSentCount = 0;
    let executedCount = 0;
    let failedCount = 0;

    for (const cp of existing.values()) {
      if (cp.status === "completed" || cp.status === "not_sent") {
        if (cp.status === "completed") reusedCount += 1;
        else notSentCount += 1;
        if (cp.outcome?.costUsd) {
          totalUsdSpent += cp.outcome.costUsd;
          usdByProvider.set(
            cp.providerId,
            (usdByProvider.get(cp.providerId) ?? 0) + cp.outcome.costUsd
          );
        }
        if (cp.outcome?.credits) {
          creditsByProvider.set(
            cp.providerId,
            (creditsByProvider.get(cp.providerId) ?? 0) + cp.outcome.credits
          );
        }
      }
    }

    type Reservation = Readonly<{ usd: number; credits: number }>;
    const reservedCreditsByProvider = new Map<ProviderId, number>();

    // Admits a unit only if settled spend + in-flight reservations + this
    // unit's configuration-aware bound stay inside every approved cap.
    const reserveForCall = (
      providerId: ProviderId,
      entity: CrossPlatformEntity
    ): Reservation => {
      const bound = unitCostBound(providerId, config, entity.kind);
      const est = bound.usd;
      if (
        totalUsdSpent + totalReservedUsd + est >
        approval.maxTotalUsd + 1e-9
      ) {
        throw new BudgetStop(
          `Approved total budget ($${approval.maxTotalUsd.toFixed(2)}) reached at $${(totalUsdSpent + totalReservedUsd).toFixed(2)}.`
        );
      }
      const pLimit = approval.maxUsdByProvider?.[providerId];
      if (pLimit !== undefined) {
        const pSpent =
          (usdByProvider.get(providerId) ?? 0) +
          (reservedByProvider.get(providerId) ?? 0);
        if (pSpent + est > pLimit + 1e-9) {
          throw new BudgetStop(
            `Approved USD budget for ${providerId} ($${pLimit.toFixed(2)}) reached at $${pSpent.toFixed(2)}.`
          );
        }
      }
      const cLimit = approval.maxCreditsByProvider?.[providerId];
      const credits = bound.credits ?? 0;
      if (cLimit !== undefined) {
        const cSpent =
          (creditsByProvider.get(providerId) ?? 0) +
          (reservedCreditsByProvider.get(providerId) ?? 0);
        const over =
          bound.credits === null
            ? cSpent >= cLimit
            : cSpent + credits > cLimit + 1e-9;
        if (over) {
          throw new BudgetStop(
            `Approved credit budget for ${providerId} (${cLimit}) reached at ${cSpent}.`
          );
        }
      }
      totalReservedUsd += est;
      reservedByProvider.set(
        providerId,
        (reservedByProvider.get(providerId) ?? 0) + est
      );
      reservedCreditsByProvider.set(
        providerId,
        (reservedCreditsByProvider.get(providerId) ?? 0) + credits
      );
      return { usd: est, credits };
    };

    const releaseReservation = (
      providerId: ProviderId,
      reserved: Reservation
    ) => {
      totalReservedUsd = Math.max(0, totalReservedUsd - reserved.usd);
      reservedByProvider.set(
        providerId,
        Math.max(0, (reservedByProvider.get(providerId) ?? 0) - reserved.usd)
      );
      reservedCreditsByProvider.set(
        providerId,
        Math.max(
          0,
          (reservedCreditsByProvider.get(providerId) ?? 0) - reserved.credits
        )
      );
    };

    let budgetStopError: BudgetStop | null = null;
    // The first unexpected failure stops every queue; units already sent drain.
    let fatalFailure: { error: unknown } | null = null;
    // Adapters get one stop signal for the operator's interrupt and for a
    // fatal failure in any queue, so a running lookup starts no further paid
    // request after either; requests already sent still drain.
    const runStop = new AbortController();
    const stopRun = () => runStop.abort();
    if (signal?.aborted) stopRun();
    else signal?.addEventListener("abort", stopRun, { once: true });
    const recordFatal = (error: unknown) => {
      fatalFailure ??= { error };
      stopRun();
    };
    const stopRequested = () =>
      Boolean(signal?.aborted || budgetStopError || fatalFailure);

    const runProviderQueue = async (providerId: ProviderId) => {
      const concurrency = CONTENDER_CATALOG[providerId].maxConcurrency;
      const entities = dataset.entities.filter((entity) => {
        const uid = makeUnitId(options.step, providerId, entity.id);
        const cp = existing.get(uid);
        return !cp || (cp.status !== "completed" && cp.status !== "not_sent");
      });

      let cursor = 0;
      const workUnits = async () => {
        while (cursor < entities.length) {
          if (stopRequested()) return;
          const entity = entities[cursor];
          cursor += 1;
          const unitId = makeUnitId(options.step, providerId, entity.id);

          // Unsupported units are never sent, so they must not touch the budget.
          if (!contenderSupportsEntity(providerId, entity)) {
            const now = new Date().toISOString();
            notSentCount += 1;
            await serializedCheckpointWrite(unitId, {
              unitId,
              step: options.step,
              providerId,
              entityId: entity.id,
              status: "not_sent",
              startedAt: now,
              updatedAt: now,
              reason: `Contender ${providerId} does not support ${entity.kind} entities.`,
              outcome: null,
            });
            continue;
          }

          let reservedEst: Reservation;
          try {
            reservedEst = reserveForCall(providerId, entity);
          } catch (error) {
            if (error instanceof BudgetStop) {
              budgetStopError = error;
              return;
            }
            throw error;
          }

          const startedAt = new Date().toISOString();
          await serializedCheckpointWrite(unitId, {
            unitId,
            step: options.step,
            providerId,
            entityId: entity.id,
            status: "started",
            startedAt,
            updatedAt: startedAt,
            outcome: null,
          });

          // A stop can arrive while the started checkpoint is being written.
          // Nothing has been sent yet, so free the reservation and leave a
          // state an ordinary resume retries. A budget stop only ends
          // admission; this unit was already admitted within budget.
          if (signal?.aborted || fatalFailure) {
            releaseReservation(providerId, reservedEst);
            await serializedCheckpointWrite(unitId, {
              unitId,
              step: options.step,
              providerId,
              entityId: entity.id,
              status: "failed",
              startedAt,
              updatedAt: new Date().toISOString(),
              reason: "Stopped before sending request.",
              outcome: null,
            });
            return;
          }

          // Dispatch is tracked apart from recorded exchanges: a request can
          // reach the provider and still fail before its exchange is recorded
          // (for example a body read error), so only an undispatched failure
          // is safe to retry.
          let dispatched = false;
          const recordedExchanges: Exchange[] = [];
          const transport = recordingTransport(
            (request) => {
              dispatched = true;
              return baseTransport(request);
            },
            (ex) => {
              recordedExchanges.push(ex);
            }
          );

          const context: LookupContext = {
            transport,
            secrets,
            config,
            signal: runStop.signal,
          };

          try {
            const res = await runContenderForEntity(
              providerId,
              entity,
              context
            );
            const now = new Date().toISOString();

            if (res.kind === "not_sent") {
              releaseReservation(providerId, reservedEst);
              notSentCount += 1;
              await serializedCheckpointWrite(unitId, {
                unitId,
                step: options.step,
                providerId,
                entityId: entity.id,
                status: "not_sent",
                startedAt,
                updatedAt: now,
                reason: res.reason,
                outcome: null,
              });
              continue;
            }

            if (recordedExchanges.length > 0) {
              await serializedWritePrivate(
                `benchmarks/.local/cross-platform/exchanges/${unitId}.json`,
                JSON.stringify(recordedExchanges, null, 2)
              );
            }

            const costUsd = res.outcome.costUsd ?? 0;
            const credits = res.outcome.credits ?? 0;
            releaseReservation(providerId, reservedEst);
            totalUsdSpent += costUsd;
            usdByProvider.set(
              providerId,
              (usdByProvider.get(providerId) ?? 0) + costUsd
            );
            creditsByProvider.set(
              providerId,
              (creditsByProvider.get(providerId) ?? 0) + credits
            );

            executedCount += 1;
            await serializedCheckpointWrite(unitId, {
              unitId,
              step: options.step,
              providerId,
              entityId: entity.id,
              status: "completed",
              startedAt,
              updatedAt: now,
              outcome: res.outcome,
            });
          } catch (error) {
            // Record a fatal failure before any cleanup await, so sibling
            // workers cannot start another paid request meanwhile.
            const stopped =
              error instanceof LookupStop &&
              Boolean(signal?.aborted || fatalFailure);
            if (!stopped) recordFatal(error);
            releaseReservation(providerId, reservedEst);
            // A dispatched unit keeps its started checkpoint, so the next run
            // asks for review instead of sending it again.
            if (recordedExchanges.length > 0) {
              await serializedWritePrivate(
                `benchmarks/.local/cross-platform/exchanges/${unitId}.json`,
                JSON.stringify(recordedExchanges, null, 2)
              );
            }
            if (stopped) {
              if (!dispatched) {
                await serializedCheckpointWrite(unitId, {
                  unitId,
                  step: options.step,
                  providerId,
                  entityId: entity.id,
                  status: "failed",
                  startedAt,
                  updatedAt: new Date().toISOString(),
                  reason: "Interrupted before sending request.",
                  outcome: null,
                });
              }
              return;
            }
            failedCount += 1;
            if (!dispatched) {
              await serializedCheckpointWrite(unitId, {
                unitId,
                step: options.step,
                providerId,
                entityId: entity.id,
                status: "failed",
                startedAt,
                updatedAt: new Date().toISOString(),
                reason:
                  error instanceof Error
                    ? error.message
                    : "Lookup threw error.",
                outcome: null,
              });
            }
            throw error;
          }
        }
      };
      const worker = async () => {
        try {
          await workUnits();
        } catch (error) {
          recordFatal(error);
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(concurrency, Math.max(1, entities.length)) },
          () => worker()
        )
      );
    };

    await Promise.all(selectedProviders.map((id) => runProviderQueue(id)));
    signal?.removeEventListener("abort", stopRun);
    if (fatalFailure) throw (fatalFailure as { error: unknown }).error;
    if (budgetStopError) throw budgetStopError;

    return {
      step: options.step,
      executedCount,
      reusedCount,
      notSentCount,
      failedCount,
      totalUsdSpent: Number(totalUsdSpent.toFixed(6)),
      interrupted: Boolean(signal?.aborted),
    };
  } finally {
    interrupt?.dispose();
  }
}
