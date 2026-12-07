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
  withKinds,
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
import { NotSent } from "../providers/outcome";
import type { EmailVerdict } from "../validation/email";
import type { Verifiers } from "../validation/grade";
import { VerifierFailure, VerifierUnsent } from "../validation/live";
import type { PhoneVerdict } from "../validation/phone";
import { evaluate } from "./evaluate";

/**
 * Issue #171, the live stages. Every lookup and every paid verification is
 * one checkpointed unit, run one at a time (no batching). A completed unit is
 * reused by every later stage. A unit that started but never finished is held
 * for review and never repeated, since it may have been billed. Spend is
 * checked before each paid call against the stage's approval file; providers
 * billed in credits (Renidly, Context.dev, Clay) are metered from the credits
 * their own answers report, never a balance: Renidly's key is shared, so its
 * balance moves with other use.
 */

// Providers whose credits are counted from their answers, not a balance.
export const METERED_PROVIDERS = ["renidly", "context", "clay"] as const;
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
    .min(1)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "A provider is listed twice."
    ),
  // The only kinds to run for a provider whose account cannot do the others;
  // a provider not named here runs every kind it supports.
  kinds: z.record(z.string(), z.array(z.enum(CONTACT_KINDS)).min(1)).optional(),
  // USD per cash account (Treg), credits per balance account (none today).
  spend: stepSpendApprovalSchema,
  credits: z.array(
    z.strictObject({
      accountId: z.string().min(1),
      maxCredits: z.number().finite().nonnegative(),
    })
  ),
  // Credits for this stage, counted from the provider's own answers.
  // `perCall` is the most one lookup of either kind can use. Before each call
  // room is kept for the most a lookup of that kind can use (its frozen price,
  // never above `perCall`), and a lookup whose credits are unknown is charged
  // that figure.
  metered: z.array(
    z.strictObject({
      providerId: z.enum(METERED_PROVIDERS),
      maxCredits: z.number().finite().nonnegative(),
      perCall: z.number().finite().positive(),
    })
  ),
});
export type ContactApproval = z.infer<typeof contactApprovalSchema>;

const amountOrNull = z.number().nonnegative().nullable();
const pricingSchema = z.object({
  foundUsd: amountOrNull,
  missUsd: amountOrNull,
  foundCredits: amountOrNull,
  missCredits: amountOrNull,
});
const frozenPricingSchema = z.object({
  email: pricingSchema,
  phone: pricingSchema,
});

/** A provider's prices as they stood at the freeze, never today's catalog. */
export function frozenPricing(frozen: FrozenDataset, id: string) {
  const frozenPrice = frozen.prices.find((item) => item.providerId === id);
  if (!frozenPrice) throw new Error(`The freeze has no prices for ${id}.`);
  return frozenPricingSchema.parse(frozenPrice.pricing);
}

/** The most credits one lookup of this kind can use, at the frozen prices. */
export function frozenCreditsPerKind(
  frozen: FrozenDataset,
  id: string,
  kind: ContactKind
) {
  const price = frozenPricing(frozen, id)[kind];
  return Math.max(price.foundCredits ?? 0, price.missCredits ?? 0);
}

// Context.dev's fast mode uses 10 credits a call; the frozen price is ultra's.
// https://docs.context.dev/api-reference/web-extraction/answers
export const CONTEXT_FAST_CREDITS = 10;

/**
 * The most credits one lookup of this kind can use as it is asked: its frozen
 * price, or Context.dev's fast price in fast mode; 0 when the freeze has none.
 */
export function creditsPerLookup(
  frozen: FrozenDataset,
  id: string,
  kind: ContactKind,
  contextMode: "ultra" | "fast"
) {
  return id === "context" && contextMode === "fast"
    ? CONTEXT_FAST_CREDITS
    : frozenCreditsPerKind(frozen, id, kind);
}

// Ledger sums of fractional credits pick up float noise (44.500000000000014).
const CREDIT_EPSILON = 1e-9;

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

/**
 * Unit IDs carry no personal value: a person ID is opaque, a contact is
 * hashed. `variant` names how the provider was asked (Context.dev's mode,
 * Clay's routines), so an answer is reused only for the same question.
 */
export const lookupUnitId = (
  providerId: string,
  kind: ContactKind,
  personId: string,
  variant = ""
) =>
  `l-${digest(`${providerId}|${kind}|${personId}${variant ? `|${variant}` : ""}`).slice(0, 32)}`;
export const verifyUnitId = (kind: ContactKind, value: string) =>
  `v-${digest(`${kind}|${value}`).slice(0, 32)}`;

// Treg-served verifiers, per check (catalog, 27 Nov): MillionVerifier per
// email; TrestleIQ per phone plus an HLR lookup for mobiles (US worst case).
export const EMAIL_CHECK_USD = 0.00178;
export const PHONE_CHECK_USD = 0.015 + 0.013216;

/**
 * Checked before each paid call; throws BudgetStop when an account is spent
 * or has less left than `nextUsd`, the most that call can charge it.
 */
export type StageBudget = Readonly<{
  check(accountIds: readonly string[], nextUsd: number): Promise<void>;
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
    async check(accountIds, nextUsd) {
      if (!opened) {
        const next = new StepBudget(approval.spend, approval.credits, accounts);
        const saved = await store.readPrivate(path);
        await next.open(
          saved === null ? null : budgetBaselineSchema.parse(JSON.parse(saved))
        );
        opened = next;
      }
      await opened.check(accountIds, nextUsd);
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
  // How Context.dev answers; sets the most one of its lookups can use.
  contextMode: "ultra" | "fast";
  // How each provider is asked for a kind; part of its lookups' identity.
  variantOf: (providerId: string, kind: ContactKind) => string;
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
  // `resumingUnsent`: the last attempt was proven unsent by its receipt.
  beforeCall: (resumingUnsent: boolean) => Promise<void>;
  // Runs once the answer is in, before the unit is marked completed, so what
  // it records (credits used) survives a crash between the two.
  afterCall?: (value: z.infer<T>) => Promise<void>;
  // Runs once the provider's refusal is recorded as unsent (nothing billed).
  onUnsent?: () => Promise<void>;
}>;

const unsentSchema = z.strictObject({
  notSent: z.literal(true),
  // Null for a check whose verifier answered 2xx with an unbilled error.
  httpStatus: z.number().int().nullable(),
  at: z.string(),
});

/**
 * One unit of paid work: checked against the budget, then pending, started,
 * the call, its saved result, completed. A unit found started (a crash
 * mid-call) is held for review and never run again, since it may have been
 * billed. A call the provider refused unsent (NotSent), or a check whose every
 * attempt failed unbilled (VerifierUnsent), is held with a receipt saying so
 * and runs again on the next attempt; the stage stops meanwhile.
 */
/**
 * The receipt of a call refused unsent, which runs again on the next attempt;
 * null for any other checkpoint (a held one stays held).
 */
export async function unsentReceipt(
  store: FileCheckpointStore,
  existing: Awaited<ReturnType<FileCheckpointStore["read"]>>
) {
  return existing?.status === "needs-review" &&
    existing.receipt !== null &&
    unsentSchema.safeParse(await store.readArtifact(existing.receipt)).success
    ? existing.receipt
    : null;
}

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
  const now = () => new Date().toISOString();
  const unsent = await unsentReceipt(store, existing);
  if (existing?.status === "needs-review" && !unsent) return { held: true };
  if (existing?.status === "started") {
    await store.write({
      unit: existing.unit,
      status: "needs-review",
      receipt: null,
      updatedAt: now(),
    });
    return { held: true };
  }
  const unit = existing?.unit ?? {
    id: args.unitId,
    runId: store.runId,
    taskId: args.taskId,
    toolId: args.toolId,
    input: args.input,
    learning: null,
    cycle: null,
  };
  await args.beforeCall(unsent !== null);
  if (!existing)
    await store.write({ unit, status: "pending", updatedAt: now() });
  await store.write({
    unit,
    status: "started",
    startedAt: now(),
    updatedAt: now(),
    ...(unsent ? { resumedFrom: unsent } : {}),
  });
  let value: z.infer<T>;
  try {
    value = args.schema.parse(await args.call());
  } catch (error) {
    if (error instanceof NotSent || error instanceof VerifierUnsent) {
      const at = now();
      const receipt = await store.saveResult(`${args.unitId}-unsent`, {
        notSent: true,
        httpStatus: error.httpStatus,
        at,
      });
      await store.write({
        unit,
        status: "needs-review",
        receipt,
        updatedAt: at,
      });
      await args.onUnsent?.();
      throw new BudgetStop(
        `${error.message} Nothing was billed; run the same command later to continue.`
      );
    }
    // Held: a request may have gone out before the failure.
    await store.write({
      unit,
      status: "needs-review",
      receipt: null,
      updatedAt: now(),
    });
    throw error;
  }
  await args.afterCall?.(value);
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
    let outcome: Awaited<ReturnType<typeof runUnit<typeof verdictSchema>>>;
    try {
      outcome = await runUnit(deps.store, {
        unitId: verifyUnitId(kind, value),
        taskId: "verify",
        toolId: kind === "email" ? "verify-email" : "verify-phone",
        input,
        schema: verdictSchema,
        call: async () => ({ verdict: await call() }),
        beforeCall: async () => {
          if (deps.signal?.aborted) throw new BudgetStop("Stopped on request.");
          await deps.budget.check(
            deps.verifierAccounts,
            kind === "email" ? EMAIL_CHECK_USD : PHONE_CHECK_USD
          );
          // A stop asked for while the balance was read wins.
          if (deps.signal?.aborted) throw new BudgetStop("Stopped on request.");
        },
      });
    } catch (error) {
      if (error instanceof VerifierFailure)
        throw new BudgetStop(
          `An ${kind} check failed and is held for review: ${error.message}`
        );
      throw error;
    }
    // The first held check stops the stage: no more checks are paid for a
    // report that cannot be written.
    if ("held" in outcome) {
      held.count += 1;
      throw new BudgetStop(
        `An ${kind} check is held for review; no report until it is resolved.`
      );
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

const ledgerSchema = z.record(
  z.string(),
  z.strictObject({
    providerId: z.string(),
    credits: z.number().nonnegative(),
    // Held before the call; replaced by its credits once it finishes, and
    // kept for a call that never finished, since it may have been billed.
    reserved: z.literal(true).optional(),
  })
);

/**
 * A stage's metered credits by unit: reserved before each call and settled
 * before the unit completes, so a resumed stage counts them, a call cut off
 * mid-way stays counted, and a lookup reused from an earlier stage is never
 * charged to this one.
 */
export async function readStageLedger(
  store: FileCheckpointStore,
  stage: ContactStage
) {
  const path = store.runFile(`metered-${stage}.json`);
  const saved = await store.readPrivate(path);
  const ledger = saved === null ? {} : ledgerSchema.parse(JSON.parse(saved));
  const used = (providerId: string) =>
    Object.values(ledger)
      .filter((entry) => entry.providerId === providerId)
      .reduce((sum, entry) => sum + entry.credits, 0);
  return { path, ledger, used };
}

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
  for (const id of Object.keys(approval.kinds ?? {}))
    if (!approval.providers.includes(id))
      throw new BudgetStop(
        `The approval limits the kinds of ${id}, which it does not run.`
      );
  const providers = approval.providers.map((id) =>
    withKinds(providerById(id), approval.kinds?.[id])
  );
  const input = await store.saveFrozenJson(store.runFile("input.json"), {
    datasetSha256: frozen.datasetSha256,
  });
  const metered = new Map(
    approval.metered.map((item) => [item.providerId as string, item] as const)
  );
  // The most cash a Treg lookup can charge, by provider and kind, at its
  // frozen price. Only Treg lookups charge the cash account.
  const tregCash = new Map<string, number>();
  for (const spec of providers) {
    // Checked before each lookup goes out, so a lookup is never taken as
    // free: both outcomes need a price, or its most is unknown.
    if (spec.transport === "treg")
      for (const kind of spec.kinds) {
        const { foundUsd, missUsd } = frozenPricing(frozen, spec.id)[kind];
        if (foundUsd === null || missUsd === null)
          throw new BudgetStop(
            `The freeze has no full cash price for ${spec.id} ${kind} lookups.`
          );
        tregCash.set(`${spec.id}:${kind}`, Math.max(foundUsd, missUsd));
      }
    if (!isMetered(spec.id)) continue;
    const meter = metered.get(spec.id);
    if (!meter)
      throw new BudgetStop(
        `The approval runs ${spec.id} but gives it no metered credit limit.`
      );
    // Room is kept for a lookup's full price, so a perCall below it would
    // admit a call that can pass the limit.
    for (const kind of spec.kinds) {
      const most = creditsPerLookup(frozen, spec.id, kind, deps.contextMode);
      if (meter.perCall + CREDIT_EPSILON < most)
        throw new BudgetStop(
          `The approval lets ${spec.id} use ${meter.perCall} credits a call, less than the ${most} a ${kind} lookup can use.`
        );
    }
  }
  const {
    path: ledgerPath,
    ledger,
    used,
  } = await readStageLedger(store, deps.stage);

  const stop = (message: string, held = 0): LiveStepResult => ({
    report: null,
    markdown: null,
    held,
    stopped: message,
  });
  const outcomes: LookupOutcome[] = [];
  try {
    for (const person of people)
      for (const spec of providers)
        for (const kind of spec.kinds) {
          if (!applies(spec, person, kind)) {
            outcomes.push(notApplicable(spec, person, kind));
            continue;
          }
          const unitId = lookupUnitId(
            spec.id,
            kind,
            person.id,
            deps.variantOf(spec.id, kind)
          );
          const meter = metered.get(spec.id);
          // The most this lookup can use (perCall when the freeze has no
          // price), which the approval's perCall was checked to cover.
          const room = meter
            ? creditsPerLookup(frozen, spec.id, kind, deps.contextMode) ||
              meter.perCall
            : 0;
          // A Treg charge shows only in a later balance read, so its most
          // must fit first. Other lookups charge no account checked here.
          const cash = tregCash.get(`${spec.id}:${kind}`) ?? 0;
          const result = await runUnit(store, {
            unitId,
            taskId: person.id,
            toolId: spec.id,
            input,
            schema: lookupOutcomeSchema,
            call: () => deps.lookup(spec, person, kind),
            beforeCall: async (resumingUnsent) => {
              if (deps.signal?.aborted)
                throw new BudgetStop("Stopped on request.");
              // A stop between an unsent receipt and its release left the
              // reservation behind: the receipt proves nothing was billed.
              if (resumingUnsent && ledger[unitId]) {
                delete ledger[unitId];
                await store.writePrivate(ledgerPath, JSON.stringify(ledger));
              }
              // Room for the most this call can use, on top of everything
              // counted, an earlier held attempt of this unit included (an
              // unsent one's was cleared above).
              if (
                meter &&
                used(spec.id) + room > meter.maxCredits + CREDIT_EPSILON
              )
                throw new BudgetStop(
                  `${spec.id} reached its approved credits for this stage.`
                );
              await deps.budget.check(deps.accountsOf(spec.id), cash);
              // A stop asked for while the balance was read wins.
              if (deps.signal?.aborted)
                throw new BudgetStop("Stopped on request.");
              if (!meter) return;
              // A held attempt run again may have been billed: it stays
              // counted under its own key, which no later attempt reuses.
              const earlier = ledger[unitId];
              if (earlier) {
                let attempt = 1;
                while (ledger[`${unitId}#held-${attempt}`]) attempt += 1;
                ledger[`${unitId}#held-${attempt}`] = earlier;
              }
              // Reserved before the call goes out: a call cut off mid-way
              // (a stop, a crash) is held with its room still counted.
              ledger[unitId] = {
                providerId: spec.id,
                credits: room,
                reserved: true,
              };
              await store.writePrivate(ledgerPath, JSON.stringify(ledger));
            },
            afterCall: async (outcome) => {
              if (!meter) return;
              // Unknown credits are charged the most this call can use.
              ledger[unitId] = {
                providerId: spec.id,
                credits: outcome.credits ?? room,
              };
              await store.writePrivate(ledgerPath, JSON.stringify(ledger));
            },
            onUnsent: async () => {
              if (!meter) return;
              // Refused unsent: nothing was billed, so nothing stays reserved.
              delete ledger[unitId];
              await store.writePrivate(ledgerPath, JSON.stringify(ledger));
            },
          });
          // The first held lookup stops the stage: nothing more is paid for
          // a report that cannot be written until it is resolved.
          if ("held" in result)
            return stop(
              "A lookup is held for review; no report until it is resolved.",
              1
            );
          outcomes.push(result.value);
          // A call that used more than its room means the price is not the
          // one approved. Its credits are recorded as reported; the stage
          // stops rather than run on reservations that are too small.
          const charged = result.value.credits ?? 0;
          if (meter && result.ran && charged > room + CREDIT_EPSILON)
            return stop(
              `${spec.id} used ${charged} credits on one call, more than the ${room} reserved for it. Check its price and the approval before continuing.`
            );
        }
  } catch (error) {
    if (error instanceof BudgetStop) return stop(error.message);
    // A stop that ended a lookup's poll wait: runUnit held that unit.
    if (deps.signal?.aborted)
      return stop(
        "Stopped on request while a lookup waited; it is held for review.",
        1
      );
    throw error;
  }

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
  const markdown = renderContactReport(report);
  // One report per stage, so a later stage never overwrites an earlier one.
  await store.writePrivate(
    store.runFile(`report-${deps.stage}.json`),
    JSON.stringify(report, null, 2)
  );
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
