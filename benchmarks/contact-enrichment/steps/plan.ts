import { z } from "zod";
import type { FileCheckpointStore } from "../../core/execution/checkpoints";
import { applies, providerById } from "../providers/catalog";
import {
  stagePeople,
  type ContactStage,
  type FrozenDataset,
} from "../setup/freeze";
import { CONTACT_KINDS, lookupOutcomeSchema } from "../setup/schema";
import { normalizeEmail } from "../validation/email";
import {
  METERED_PROVIDERS,
  approvalPath,
  lookupUnitId,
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
// Contacts a provider may return per lookup that each need a check.
const CHECKS_PER_FOUND = 2;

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

export type PlanRow = Readonly<{
  providerId: string;
  pendingLookups: number;
  // Held for review: the stage stops at the first one until it is resolved.
  heldLookups: number;
  worstUsd: number;
  worstCredits: number;
}>;

export type StagePlan = Readonly<{
  stage: ContactStage;
  people: number;
  rows: readonly PlanRow[];
  verifierWorstUsd: number;
}>;

/** The most credits one lookup of a provider can use, at the frozen prices. */
export function frozenCreditsPerLookup(frozen: FrozenDataset, id: string) {
  const frozenPrice = frozen.prices.find((item) => item.providerId === id);
  if (!frozenPrice) throw new Error(`The freeze has no prices for ${id}.`);
  const pricing = frozenPricingSchema.parse(frozenPrice.pricing);
  return Math.max(
    ...CONTACT_KINDS.map((kind) =>
      Math.max(pricing[kind].foundCredits ?? 0, pricing[kind].missCredits ?? 0)
    )
  );
}

export async function planStage(args: {
  store: FileCheckpointStore;
  frozen: FrozenDataset;
  stage: ContactStage;
  providers: readonly string[];
  contextMode: "ultra" | "fast";
  variantOf: (providerId: string) => string;
}): Promise<StagePlan> {
  const people = stagePeople(args.frozen, args.stage);
  // Checks still owed, counted as lookups' worth: up to CHECKS_PER_FOUND for
  // each lookup to run, and one for each contact a finished lookup returned
  // that has no finished check (a phone not yet in E.164 is counted too).
  let emails = 0;
  let phones = 0;
  const rows: PlanRow[] = [];
  for (const id of args.providers) {
    const spec = providerById(id);
    // Prices as they stood at the freeze, never today's catalog.
    const frozenPrice = args.frozen.prices.find(
      (item) => item.providerId === id
    );
    if (!frozenPrice) throw new Error(`The freeze has no prices for ${id}.`);
    const pricing = frozenPricingSchema.parse(frozenPrice.pricing);
    let pending = 0;
    let held = 0;
    let usd = 0;
    let credits = 0;
    for (const person of people)
      for (const kind of CONTACT_KINDS) {
        if (!applies(spec, person, kind)) continue;
        const done = await args.store.read(
          lookupUnitId(id, kind, person.id, args.variantOf(id))
        );
        if (done?.status === "completed") {
          const outcome = lookupOutcomeSchema.parse(
            await args.store.readArtifact(done.result)
          );
          for (const found of outcome.contacts) {
            const value =
              kind === "email" ? normalizeEmail(found.value) : found.value;
            const check = await args.store.read(verifyUnitId(kind, value));
            if (check?.status === "completed") continue;
            if (kind === "email") emails += 1 / CHECKS_PER_FOUND;
            else phones += 1 / CHECKS_PER_FOUND;
          }
          continue;
        }
        if (done?.status === "needs-review" || done?.status === "started") {
          held += 1;
          continue;
        }
        pending += 1;
        const price = pricing[kind];
        usd += Math.max(price.foundUsd ?? 0, price.missUsd ?? 0);
        credits +=
          id === "context" && args.contextMode === "fast"
            ? 10
            : Math.max(price.foundCredits ?? 0, price.missCredits ?? 0);
        if (kind === "email") emails += 1;
        else phones += 1;
      }
    rows.push({
      providerId: id,
      pendingLookups: pending,
      heldLookups: held,
      worstUsd: usd,
      worstCredits: credits,
    });
  }
  return {
    stage: args.stage,
    people: people.length,
    rows,
    verifierWorstUsd:
      CHECKS_PER_FOUND * (emails * EMAIL_CHECK_USD + phones * PHONE_CHECK_USD),
  };
}

/** The plan as text, and an approval to fill in; account IDs are key fingerprints, never keys. */
export function renderPlan(
  plan: StagePlan,
  accounts: Readonly<{ treg: string; renidly: string }>,
  // The most one lookup can use: Context.dev's price for its mode, and Clay's
  // own per-run estimate for its dearer routine.
  perCall: Readonly<Record<(typeof METERED_PROVIDERS)[number], number>>
) {
  const treg = plan.rows
    .filter((row) => providerById(row.providerId).transport === "treg")
    .reduce((sum, row) => sum + row.worstUsd, plan.verifierWorstUsd);
  // Rounded up to two decimals, never below the estimate.
  const credits = (id: string) =>
    Math.max(
      0,
      Math.ceil(
        (plan.rows.find((row) => row.providerId === id)?.worstCredits ?? 0) *
          100 -
          1e-9
      ) / 100
    );
  const approval: ContactApproval = {
    approvalReference: `<who approved, where>`,
    approvedAt: "<ISO time>",
    providers: plan.rows.map((row) => row.providerId),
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
    credits: [{ accountId: accounts.renidly, maxCredits: credits("renidly") }],
    metered: METERED_PROVIDERS.filter((id) =>
      plan.rows.some((row) => row.providerId === id)
    ).map((providerId) => ({
      providerId,
      maxCredits: credits(providerId),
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
    ...(plan.rows.some((row) => row.heldLookups)
      ? [
          "",
          "The stage stops at the first held lookup until it is resolved (see Held units in the README).",
        ]
      : []),
    `| Verifiers (Treg, up to ${CHECKS_PER_FOUND} checks per lookup) | - | - | $${plan.verifierWorstUsd.toFixed(2)} | - |`,
    "",
    `Treg worst case: $${treg.toFixed(2)}.`,
    "Clay's row uses Clay's own estimate per run; its live credits are measured from the balance, and its runs also use action executions, a separate Clay budget not counted here.",
    `To approve, save this as ${approvalPath(plan.stage)} with the limits you accept:`,
    "",
    JSON.stringify(approval, null, 2),
  ].join("\n");
}
