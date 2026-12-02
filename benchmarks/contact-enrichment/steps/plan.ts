import type { FileCheckpointStore } from "../../core/execution/checkpoints";
import { applies, providerById, withKinds } from "../providers/catalog";
import {
  stagePeople,
  type ContactStage,
  type FrozenDataset,
} from "../setup/freeze";
import {
  CONTACT_KINDS,
  lookupOutcomeSchema,
  type ContactKind,
} from "../setup/schema";
import { normalizeEmail } from "../validation/email";
import { GRADED_PER_LOOKUP } from "../validation/grade";
import {
  METERED_PROVIDERS,
  approvalPath,
  creditsPerLookup,
  frozenPricing,
  lookupUnitId,
  readStageLedger,
  unsentReceipt,
  verifyUnitId,
  type ContactApproval,
} from "./live";

/**
 * Issue #171, `--plan <stage>`: what a stage would still call and the most it
 * could cost at the frozen catalog prices, plus an approval template. Nothing
 * is called; work already done in an earlier stage is not counted again.
 */

// Treg-served verifiers, per check (catalog, 27 Nov): MillionVerifier per
// email; TrestleIQ per phone plus an HLR lookup for mobiles (US worst case).
const EMAIL_CHECK_USD = 0.00178;
const PHONE_CHECK_USD = 0.015 + 0.013216;
// Contacts of a lookup that are graded, each needing at most one check.
const CHECKS_PER_FOUND = GRADED_PER_LOOKUP;

export type PlanRow = Readonly<{
  providerId: string;
  pendingLookups: number;
  // Held for review: the stage stops at the first one until it is resolved.
  heldLookups: number;
  worstUsd: number;
  worstCredits: number;
  // Metered credits this stage already used; its approval limit counts them,
  // since a resumed stage does.
  usedCredits: number;
}>;

export type StagePlan = Readonly<{
  stage: ContactStage;
  people: number;
  rows: readonly PlanRow[];
  verifierWorstUsd: number;
  kinds?: ContactApproval["kinds"];
}>;

/** The most credits one lookup of a provider can use, of the kinds it runs, as it is asked. */
export function frozenCreditsPerLookup(
  frozen: FrozenDataset,
  id: string,
  kinds: readonly ContactKind[] = CONTACT_KINDS,
  contextMode: "ultra" | "fast" = "ultra"
) {
  return Math.max(
    ...kinds.map((kind) => creditsPerLookup(frozen, id, kind, contextMode))
  );
}

export async function planStage(args: {
  store: FileCheckpointStore;
  frozen: FrozenDataset;
  stage: ContactStage;
  providers: readonly string[];
  // The only kinds to run for some providers (the approval's `kinds`).
  kinds?: ContactApproval["kinds"];
  contextMode: "ultra" | "fast";
  variantOf: (providerId: string, kind: ContactKind) => string;
}): Promise<StagePlan> {
  const people = stagePeople(args.frozen, args.stage);
  // Checks still owed, counted as lookups' worth: up to CHECKS_PER_FOUND for
  // each lookup to run, and one for each contact a finished lookup returned
  // that has no finished check (a phone not yet in E.164 is counted too).
  let emails = 0;
  let phones = 0;
  const rows: PlanRow[] = [];
  const ledger = await readStageLedger(args.store, args.stage);
  for (const id of args.providers) {
    const spec = withKinds(providerById(id), args.kinds?.[id]);
    // Prices as they stood at the freeze, never today's catalog.
    const pricing = frozenPricing(args.frozen, id);
    let pending = 0;
    let held = 0;
    let usd = 0;
    let credits = 0;
    for (const person of people)
      for (const kind of CONTACT_KINDS) {
        if (!applies(spec, person, kind)) continue;
        const done = await args.store.read(
          lookupUnitId(id, kind, person.id, args.variantOf(id, kind))
        );
        if (done?.status === "completed") {
          const outcome = lookupOutcomeSchema.parse(
            await args.store.readArtifact(done.result)
          );
          // Grading checks at most CHECKS_PER_FOUND of them.
          let owed = 0;
          for (const found of outcome.contacts) {
            const value =
              kind === "email" ? normalizeEmail(found.value) : found.value;
            const check = await args.store.read(verifyUnitId(kind, value));
            if (check?.status !== "completed") owed += 1;
          }
          const checks = Math.min(owed, CHECKS_PER_FOUND) / CHECKS_PER_FOUND;
          if (kind === "email") emails += checks;
          else phones += checks;
          continue;
        }
        // A call refused unsent runs again, so it is costed like a new one.
        const unsent = await unsentReceipt(args.store, done);
        if (
          !unsent &&
          (done?.status === "needs-review" || done?.status === "started")
        ) {
          held += 1;
          continue;
        }
        pending += 1;
        const price = pricing[kind];
        usd += Math.max(price.foundUsd ?? 0, price.missUsd ?? 0);
        credits += creditsPerLookup(args.frozen, id, kind, args.contextMode);
        if (kind === "email") emails += 1;
        else phones += 1;
      }
    rows.push({
      providerId: id,
      pendingLookups: pending,
      heldLookups: held,
      worstUsd: usd,
      worstCredits: credits,
      usedCredits: ledger.used(id),
    });
  }
  return {
    stage: args.stage,
    people: people.length,
    rows,
    verifierWorstUsd:
      CHECKS_PER_FOUND * (emails * EMAIL_CHECK_USD + phones * PHONE_CHECK_USD),
    ...(args.kinds && Object.keys(args.kinds).length
      ? { kinds: args.kinds }
      : {}),
  };
}

/** The plan as text, and an approval to fill in; account IDs are key fingerprints, never keys. */
export function renderPlan(
  plan: StagePlan,
  accounts: Readonly<{ treg: string }>,
  // The most one lookup can use: Renidly's dearer kind, Context.dev's price
  // for its mode, and Clay's own per-run estimate for its dearer routine.
  perCall: Readonly<Record<(typeof METERED_PROVIDERS)[number], number>>
) {
  const treg = plan.rows
    .filter((row) => providerById(row.providerId).transport === "treg")
    .reduce((sum, row) => sum + row.worstUsd, plan.verifierWorstUsd);
  // Rounded up to two decimals, never below the estimate.
  const roundUp = (value: number) =>
    Math.max(0, Math.ceil(value * 100 - 1e-9) / 100);
  const rowOf = (id: string) => plan.rows.find((row) => row.providerId === id);
  const credits = (id: string) => roundUp(rowOf(id)?.worstCredits ?? 0);
  // The stage's limit is cumulative: what it used plus what is left to run.
  const limit = (id: string) =>
    roundUp((rowOf(id)?.worstCredits ?? 0) + (rowOf(id)?.usedCredits ?? 0));
  const approval: ContactApproval = {
    approvalReference: `<who approved, where>`,
    approvedAt: "<ISO time>",
    providers: plan.rows.map((row) => row.providerId),
    ...(plan.kinds ? { kinds: plan.kinds } : {}),
    spend: {
      approvalReference: `<same>`,
      approvedAt: "<ISO time>",
      accountLimits: [
        // Rounded up to the cent, never below the estimate.
        {
          accountId: accounts.treg,
          maxAdditionalUsd: Math.ceil(treg * 100 - 1e-9) / 100,
        },
      ],
    },
    credits: [],
    metered: METERED_PROVIDERS.filter((id) =>
      plan.rows.some((row) => row.providerId === id)
    ).map((providerId) => ({
      providerId,
      maxCredits: limit(providerId),
      perCall: perCall[providerId],
    })),
  };
  return [
    `Stage ${plan.stage}: ${plan.people} people. Worst case at the prices frozen with the dataset; lookups done in an earlier stage are not counted.`,
    "",
    "| Provider | Lookups to run | Held for review | Worst cash | Worst credits |",
    "| --- | --- | --- | --- | --- |",
    ...plan.rows.map(
      (row) =>
        `| ${providerById(row.providerId).label} | ${row.pendingLookups} | ${row.heldLookups} | $${row.worstUsd.toFixed(2)} | ${credits(row.providerId).toLocaleString("en-US")} |`
    ),
    `| Verifiers (Treg, up to ${CHECKS_PER_FOUND} checks per lookup) | - | - | $${plan.verifierWorstUsd.toFixed(2)} | - |`,
    "",
    ...(plan.rows.some((row) => row.heldLookups)
      ? [
          "The stage stops at the first held lookup until it is resolved (see Held units in the README).",
        ]
      : []),
    ...plan.rows
      .filter((row) => row.usedCredits > 0)
      .map(
        (row) =>
          `${providerById(row.providerId).label} already used ${roundUp(row.usedCredits).toLocaleString("en-US")} credits in this stage; its limit below counts them.`
      ),
    `Treg worst case: $${treg.toFixed(2)}.`,
    ...(plan.kinds
      ? [
          `Kinds limited by the approval: ${Object.entries(plan.kinds)
            .map(
              ([id, kinds]) =>
                `${providerById(id).label} ${kinds.join(", ")} only`
            )
            .join("; ")}.`,
        ]
      : []),
    "Renidly, Context.dev and Clay are limited by the credits their answers report, not their balances.",
    "Clay's row uses Clay's own estimate per run; its live credits are measured from the balance, and its runs also use action executions, a separate Clay budget not counted here.",
    `To approve, save this as ${approvalPath(plan.stage)} with the limits you accept:`,
    "",
    JSON.stringify(approval, null, 2),
  ].join("\n");
}
