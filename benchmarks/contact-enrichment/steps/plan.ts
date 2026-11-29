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

export type PlanRow = Readonly<{
  providerId: string;
  pendingLookups: number;
  worstUsd: number;
  worstCredits: number;
}>;

export type StagePlan = Readonly<{
  stage: ContactStage;
  people: number;
  rows: readonly PlanRow[];
  verifierWorstUsd: number;
}>;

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
    let pending = 0;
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
        pending += 1;
        const price = spec.pricing[kind];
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
  // The most one lookup can use: Context.dev's price for its mode; Clay's is
  // not published, so its figure is only a starting point for the smoke.
  perCall: Readonly<Record<(typeof METERED_PROVIDERS)[number], number>>
) {
  const treg = plan.rows
    .filter((row) => providerById(row.providerId).transport === "treg")
    .reduce((sum, row) => sum + row.worstUsd, plan.verifierWorstUsd);
  const credits = (id: string) =>
    plan.rows.find((row) => row.providerId === id)?.worstCredits ?? 0;
  const approval: ContactApproval = {
    approvalReference: `<who approved, where>`,
    approvedAt: "<ISO time>",
    providers: plan.rows.map((row) => row.providerId),
    spend: {
      approvalReference: `<same>`,
      approvedAt: "<ISO time>",
      accountLimits: [
        { accountId: accounts.treg, maxAdditionalUsd: Number(treg.toFixed(2)) },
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
    `Stage ${plan.stage}: ${plan.people} people. Worst case at catalog prices; lookups done in an earlier stage are not counted.`,
    "",
    "| Provider | Lookups to run | Worst cash | Worst credits |",
    "| --- | --- | --- | --- |",
    ...plan.rows.map(
      (row) =>
        `| ${providerById(row.providerId).label} | ${row.pendingLookups} | $${row.worstUsd.toFixed(2)} | ${row.worstCredits.toLocaleString("en-US")} |`
    ),
    `| Verifiers (Treg, up to ${CHECKS_PER_FOUND} checks per lookup) | - | $${plan.verifierWorstUsd.toFixed(2)} | - |`,
    "",
    `Treg worst case: $${treg.toFixed(2)}.`,
    "Clay does not publish its credits per lookup: its row assumes the catalog figure, and the smoke stage measures it.",
    `To approve, save this as ${approvalPath(plan.stage)} with the limits you accept:`,
    "",
    JSON.stringify(approval, null, 2),
  ].join("\n");
}
