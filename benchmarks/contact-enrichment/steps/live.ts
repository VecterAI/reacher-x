import { createHash } from "node:crypto";
import { z } from "zod";
import {
  RunnerStateError,
  type FileCheckpointStore,
} from "../../core/execution/checkpoints";
import {
  BudgetStop,
  stepSpendApprovalSchema,
} from "../../core/execution/spend";
import type { JsonValue } from "../../core/setup/manifest";
import {
  StepBudget,
  budgetBaselineSchema,
  type AccountReader,
} from "../../core/steps/balances";
import { timestampSchema, type ArtifactReference } from "../../core/types";
import { renderContactReport, type ContactReport } from "../analysis/report";
import {
  PROVIDERS,
  applies,
  notApplicable,
  providerById,
  type ContactLookup,
} from "../providers/catalog";
import {
  CONTACT_PRIVATE_DIR,
  stagePeople,
  type ContactStage,
  type FrozenDataset,
} from "../setup/freeze";
import {
  CONTACT_KINDS,
  lookupOutcomeSchema,
  type ContactKind,
  type LookupOutcome,
} from "../setup/schema";
import type { EmailVerdict } from "../validation/email";
import type { Verifiers } from "../validation/grade";
import type { PhoneVerdict } from "../validation/phone";
import { evaluate } from "./evaluate";

/**
 * Issue #171, the live stages. Every lookup and every paid verification is
 * one checkpointed unit, run one at a time (no batching). A completed unit is
 * reused by every later stage. A unit that started but never finished is held
 * for review and never repeated, since it may have been billed. Spend is
 * checked before each paid call against the stage's approval file; providers
 * billed in credits with no balance to read (Context.dev, Clay) are metered
 * from the credits their own answers report.
 */

// Providers whose credits are counted from their answers, not a balance.
export const METERED_PROVIDERS = ["context", "clay"] as const;
type MeteredProvider = (typeof METERED_PROVIDERS)[number];
const isMetered = (id: string): id is MeteredProvider =>
  (METERED_PROVIDERS as readonly string[]).includes(id);

export const contactApprovalSchema = z.strictObject({
  approvalReference: z.string().trim().min(1),
  approvedAt: timestampSchema,
  // Providers to run. One left out (for example Clay without a routine) is
  // left out of the report, never counted as a miss.
  providers: z
    .array(z.enum(PROVIDERS.map((spec) => spec.id) as [string, ...string[]]))
    .min(1),
  // USD per cash account (Treg), credits per balance account (Renidly).
  spend: stepSpendApprovalSchema,
  credits: z.array(
    z.strictObject({
      accountId: z.string().min(1),
      maxCredits: z.number().finite().nonnegative(),
    })
  ),
  // Credits for this stage, counted from the provider's own answers.
  metered: z.array(
    z.strictObject({
      providerId: z.enum(METERED_PROVIDERS),
      maxCredits: z.number().finite().nonnegative(),
    })
  ),
});
export type ContactApproval = z.infer<typeof contactApprovalSchema>;

export const approvalPath = (stage: ContactStage) =>
  `${CONTACT_PRIVATE_DIR}/approvals/${stage}.json`;

/** The store every stage shares, so a lookup runs once across stages. */
export const lookupRunId = (frozen: FrozenDataset) =>
  `ce-${frozen.datasetSha256.slice(0, 12)}-lookups`;
/** The run ID the stage's report carries. */
export const reportRunId = (frozen: FrozenDataset, stage: ContactStage) =>
  `ce-${frozen.datasetSha256.slice(0, 12)}-${stage}`;

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** Unit IDs carry no personal value: a person ID is opaque, a contact is hashed. */
export const lookupUnitId = (
  providerId: string,
  kind: ContactKind,
  personId: string
) => `l-${digest(`${providerId}|${kind}|${personId}`).slice(0, 32)}`;
export const verifyUnitId = (kind: ContactKind, value: string) =>
  `v-${digest(`${kind}|${value}`).slice(0, 32)}`;

/** Checked before each paid call; throws BudgetStop when an account is spent. */
export type StageBudget = Readonly<{
  check(accountIds: readonly string[]): Promise<void>;
}>;

/**
 * The stage's StepBudget, opened on its first check. Its baseline is saved
 * when opened and after every check, so a resumed stage counts from the same
 * point and a top-up never frees approved spend.
 */
export function stageBudget(
  store: FileCheckpointStore,
  stage: ContactStage,
  approval: ContactApproval,
  accounts: readonly AccountReader[]
): StageBudget {
  const path = store.runFile(`baseline-${stage}.json`);
  let opened: StepBudget | null = null;
  return {
    async check(accountIds) {
      if (!opened) {
        const next = new StepBudget(approval.spend, approval.credits, accounts);
        const saved = await store.readPrivate(path);
        await next.open(
          saved === null ? null : budgetBaselineSchema.parse(JSON.parse(saved))
        );
        opened = next;
      }
      await opened.check(accountIds);
      await store.writePrivate(path, JSON.stringify(opened.baseline()));
    },
  };
}

export type LiveStepDeps = Readonly<{
  store: FileCheckpointStore;
  frozen: FrozenDataset;
  stage: ContactStage;
  approval: ContactApproval;
  lookup: ContactLookup;
  verifiers: Verifiers;
  budget: StageBudget;
  // The accounts each provider spends on, and those the verifiers spend on.
  accountsOf: (providerId: string) => readonly string[];
  verifierAccounts: readonly string[];
  signal?: AbortSignal;
}>;

export type LiveStepResult = Readonly<{
  report: ContactReport | null;
  markdown: string | null;
  held: number;
  stopped: string | null;
}>;

type UnitArgs<T extends z.ZodType> = Readonly<{
  unitId: string;
  taskId: string;
  toolId: string;
  input: ArtifactReference;
  schema: T;
  call: () => Promise<z.infer<T>>;
  beforeCall: () => Promise<void>;
}>;

/**
 * One unit of paid work: checked against the budget, then pending, started,
 * the call, its saved result, completed. A unit found started (a crash
 * mid-call) or already held is held for review, never run again.
 */
async function runUnit<T extends z.ZodType>(
  store: FileCheckpointStore,
  args: UnitArgs<T>
): Promise<{ value: z.infer<T>; ran: boolean } | { held: true }> {
  const existing = await store.read(args.unitId);
  if (existing?.status === "completed")
    return {
      value: args.schema.parse(await store.readArtifact(existing.result)),
      ran: false,
    };
  if (existing?.status === "needs-review") return { held: true };
  const now = () => new Date().toISOString();
  if (existing?.status === "started") {
    await store.write({
      unit: existing.unit,
      status: "needs-review",
      receipt: null,
      updatedAt: now(),
    });
    return { held: true };
  }
  const unit = {
    id: args.unitId,
    runId: store.runId,
    taskId: args.taskId,
    toolId: args.toolId,
    input: args.input,
    learning: null,
    cycle: null,
  };
  await args.beforeCall();
  if (!existing)
    await store.write({ unit, status: "pending", updatedAt: now() });
  await store.write({
    unit,
    status: "started",
    startedAt: now(),
    updatedAt: now(),
  });
  let value: z.infer<T>;
  try {
    value = args.schema.parse(await args.call());
  } catch (error) {
    // Held: a request may have gone out before the failure.
    await store.write({
      unit,
      status: "needs-review",
      receipt: null,
      updatedAt: now(),
    });
    throw error;
  }
  const result = await store.saveResult(args.unitId, value as JsonValue);
  await store.write({ unit, status: "completed", result, updatedAt: now() });
  return { value, ran: true };
}

const verdictSchema = z.strictObject({ verdict: z.string() });

/** Verifiers whose paid checks are checkpointed units, each checked against the budget first. */
function checkpointedVerifiers(
  deps: LiveStepDeps,
  input: ArtifactReference,
  held: { count: number }
): Verifiers {
  const mx = new Map<string, Promise<boolean>>();
  const paid = async (
    kind: ContactKind,
    value: string,
    call: () => Promise<string>
  ) => {
    const outcome = await runUnit(deps.store, {
      unitId: verifyUnitId(kind, value),
      taskId: "verify",
      toolId: kind === "email" ? "verify-email" : "verify-phone",
      input,
      schema: verdictSchema,
      call: async () => ({ verdict: await call() }),
      beforeCall: async () => {
        if (deps.signal?.aborted) throw new BudgetStop("Stopped on request.");
        await deps.budget.check(deps.verifierAccounts);
      },
    });
    if ("held" in outcome) {
      held.count += 1;
      // Never a hit: a held check grades as unverified.
      return kind === "email" ? "risky_unknown" : "unverified";
    }
    return outcome.value.verdict;
  };
  return {
    parsePhone: deps.verifiers.parsePhone,
    hasMx: (domain) => {
      let known = mx.get(domain);
      if (!known) {
        known = deps.verifiers.hasMx(domain);
        mx.set(domain, known);
      }
      return known;
    },
    verifyEmail: async (email) =>
      (await paid("email", email, () =>
        deps.verifiers.verifyEmail(email)
      )) as EmailVerdict,
    lookupPhone: async (e164) =>
      (await paid("phone", e164, () =>
        deps.verifiers.lookupPhone(e164)
      )) as PhoneVerdict,
  };
}

const meterSchema = z.record(z.string(), z.number().nonnegative());

/**
 * One stage: the lookups of its people that have not run yet, then grading
 * and the aggregate report. Stops cleanly, with no report, when a budget is
 * reached, the run is interrupted, or a unit is held for review.
 */
export async function runLiveStage(
  deps: LiveStepDeps
): Promise<LiveStepResult> {
  const { store, frozen, approval } = deps;
  await assertSameDataset(store, frozen);
  const people = stagePeople(frozen, deps.stage);
  const providers = approval.providers.map(providerById);
  const input = await store.saveFrozenJson(store.runFile("input.json"), {
    datasetSha256: frozen.datasetSha256,
  });
  const limits = new Map(
    approval.metered.map((item) => [item.providerId, item.maxCredits] as const)
  );
  for (const spec of providers)
    if (isMetered(spec.id) && !limits.has(spec.id))
      throw new BudgetStop(
        `The approval runs ${spec.id} but gives it no metered credit limit.`
      );
  // This stage's metered credits, kept so a resumed stage counts them too.
  const meterPath = store.runFile(`metered-${deps.stage}.json`);
  const savedMeter = await store.readPrivate(meterPath);
  const meter = new Map(
    Object.entries(
      savedMeter === null ? {} : meterSchema.parse(JSON.parse(savedMeter))
    )
  );

  const stop = (message: string, held = 0): LiveStepResult => ({
    report: null,
    markdown: null,
    held,
    stopped: message,
  });
  const outcomes: LookupOutcome[] = [];
  let held = 0;
  try {
    for (const person of people)
      for (const spec of providers)
        for (const kind of CONTACT_KINDS) {
          if (!applies(spec, person, kind)) {
            outcomes.push(notApplicable(spec, person, kind));
            continue;
          }
          const result = await runUnit(store, {
            unitId: lookupUnitId(spec.id, kind, person.id),
            taskId: person.id,
            toolId: spec.id,
            input,
            schema: lookupOutcomeSchema,
            call: () => deps.lookup(spec, person, kind),
            beforeCall: async () => {
              if (deps.signal?.aborted)
                throw new BudgetStop("Stopped on request.");
              const limit = limits.get(spec.id as MeteredProvider);
              if (limit !== undefined && (meter.get(spec.id) ?? 0) >= limit)
                throw new BudgetStop(
                  `${spec.id} reached its approved credits for this stage.`
                );
              await deps.budget.check(deps.accountsOf(spec.id));
            },
          });
          if ("held" in result) {
            held += 1;
            continue;
          }
          if (result.ran && isMetered(spec.id)) {
            meter.set(
              spec.id,
              (meter.get(spec.id) ?? 0) + (result.value.credits ?? 0)
            );
            await store.writePrivate(
              meterPath,
              JSON.stringify(Object.fromEntries(meter))
            );
          }
          outcomes.push(result.value);
        }
  } catch (error) {
    if (error instanceof BudgetStop) return stop(error.message, held);
    throw error;
  }
  if (held)
    return stop(
      `${held} lookup(s) are held for review; no report until they are resolved.`,
      held
    );

  const verifierHeld = { count: 0 };
  const stageIds = new Set(people.map((person) => person.id));
  let report: ContactReport;
  try {
    report = await evaluate({
      runId: reportRunId(frozen, deps.stage),
      mode: "live",
      people,
      anchors: frozen.anchors.filter((anchor) => stageIds.has(anchor.personId)),
      outcomes,
      verifiers: checkpointedVerifiers(deps, input, verifierHeld),
      providers,
    });
  } catch (error) {
    if (error instanceof BudgetStop)
      return stop(error.message, verifierHeld.count);
    throw error;
  }
  if (verifierHeld.count)
    return stop(
      `${verifierHeld.count} verification(s) are held for review; no report until they are resolved.`,
      verifierHeld.count
    );
  const markdown = renderContactReport(report);
  await store.saveReport(report as unknown as JsonValue);
  await store.writePrivate(store.runFile(`report-${deps.stage}.md`), markdown);
  return { report, markdown, held: 0, stopped: null };
}

/** Refuses lookups that belong to a different frozen dataset. */
export async function assertSameDataset(
  store: FileCheckpointStore,
  frozen: FrozenDataset
) {
  const saved = await store.readPrivate(store.runFile("input.json"));
  if (saved !== null && !saved.includes(frozen.datasetSha256))
    throw new RunnerStateError(
      "These lookups belong to a different frozen dataset."
    );
}
