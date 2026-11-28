import { wilson, type ProportionEstimate } from "../../core/analysis/stats";
import type { ContactKind, LookupOutcome } from "../setup/schema";
import {
  isVerified,
  type GradedContact,
  type HitLevel,
} from "../validation/grade";

/**
 * Issue #171's offline waterfall simulator: replays the frozen outputs, at no
 * extra API spend, as if providers had been called in order until one
 * returned a verified best contact. Every one-, two- and three-provider chain
 * is tried, so one provider can be compared with a do-it-yourself two-step
 * waterfall and with a managed waterfall (Clay) as a single step.
 */

export type ChainResult = Readonly<{
  chain: readonly string[];
  kind: ContactKind;
  level: HitLevel;
  // People at least one step could take.
  eligible: number;
  // People with a verified contact over everyone in the dataset, so chains
  // that take different people compare on the same base.
  coverage: ProportionEstimate;
  // Spend of every step actually called: a step runs only when the earlier
  // ones found no verified contact.
  costUsd: number;
  credits: number;
  costPerHitUsd: number | null;
  // Mean time per person through the steps called, in order.
  meanLatencyMs: number | null;
}>;

/** Ordered chains of distinct providers, one to `maxLength` long. */
export function chains(providerIds: readonly string[], maxLength: number) {
  const result: string[][] = [];
  const extend = (chain: string[]) => {
    if (chain.length) result.push(chain);
    if (chain.length === maxLength) return;
    for (const id of providerIds)
      if (!chain.includes(id)) extend([...chain, id]);
  };
  extend([]);
  return result;
}

export function simulateChain(args: {
  chain: readonly string[];
  kind: ContactKind;
  level: HitLevel;
  personIds: readonly string[];
  outcomes: readonly LookupOutcome[];
  graded: readonly GradedContact[];
}): ChainResult {
  const outcome = new Map(
    args.outcomes
      .filter((item) => item.kind === args.kind)
      .map((item) => [`${item.providerId}:${item.personId}`, item])
  );
  const verifiedBest = new Set(
    args.graded
      .filter(
        (contact) =>
          contact.kind === args.kind &&
          contact.rank === 0 &&
          isVerified(contact, args.level)
      )
      .map((contact) => `${contact.providerId}:${contact.personId}`)
  );
  let eligible = 0;
  let hits = 0;
  let costUsd = 0;
  let credits = 0;
  let latency = 0;
  for (const personId of args.personIds) {
    let applicable = false;
    for (const providerId of args.chain) {
      const key = `${providerId}:${personId}`;
      const step = outcome.get(key);
      if (!step || step.status === "not_applicable") continue;
      applicable = true;
      costUsd += step.costUsd ?? 0;
      credits += step.credits ?? 0;
      latency += step.latencyMs;
      if (verifiedBest.has(key)) {
        hits += 1;
        break;
      }
    }
    if (applicable) eligible += 1;
  }
  return {
    chain: args.chain,
    kind: args.kind,
    level: args.level,
    eligible,
    coverage: wilson(hits, args.personIds.length),
    costUsd,
    credits,
    costPerHitUsd: hits > 0 && costUsd > 0 ? costUsd / hits : null,
    meanLatencyMs: eligible ? latency / eligible : null,
  };
}

/**
 * The best chain of each length: most people with a verified contact, then
 * lowest cash cost, then fewest credits.
 */
export function recommend(results: readonly ChainResult[]) {
  const byLength = new Map<number, ChainResult>();
  for (const result of results) {
    const current = byLength.get(result.chain.length);
    if (
      !current ||
      result.coverage.successes > current.coverage.successes ||
      (result.coverage.successes === current.coverage.successes &&
        (result.costUsd < current.costUsd ||
          (result.costUsd === current.costUsd &&
            result.credits < current.credits)))
    )
      byLength.set(result.chain.length, result);
  }
  return [...byLength.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, result]) => result);
}
