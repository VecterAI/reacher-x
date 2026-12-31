// convex/lib/backgroundWorkGuards.ts
// Execution-time gate for autonomous background work (qualification,
// enrichment evidence gathering, recovery re-claims).
//
// Dispatch-time checks alone are not enough: tenant-scheduler dispatch and
// recovery crons reach the worker actions directly, and a workspace that
// pauses, hits its plan limit, or loses its provider mid-queue must not keep
// spending AI and provider compute on work it cannot use. Every claim/dispatch
// path checks this gate at execution time and parks the work instead —
// recovery re-arms it when the block clears.
//
// This consolidates the checks that previously lived separately in
// workflows/qualification.ts and workflows/enrichment.ts:
//   - workspace automation state (paused/stopped/deleting)
//   - plan match limit for the current usage cycle
//   - the development benchmark's match limit per cycle (never set in
//     production; see benchmarkMatchLimit.ts)
//   - provider circuit health for the prospect's platform

import { v, type Infer } from "convex/values";
import { internalQuery } from "./functionBuilders";
import type { QueryCtx } from "../_generated/server";
import { isWorkspaceAutomationActive } from "./workspaceSystem";
import { checkProspectLimit } from "./prospectingHelpers";
import { isParkedByBenchmarkMatchLimit } from "./benchmarkMatchLimit";
import { isProviderCircuitStateUsable } from "./providerReliability";
import {
  isQualificationCycleLowYieldStopped,
  resolveQualificationChecksPerCycle,
  resolveQualificationEarlyStopConfig,
} from "./qualificationCycleBudget";
import {
  resolveLinkedInDataProvider,
  type LinkedInDataProvider,
} from "../integrations/linkedin/providerConfig";
import { getCurrentUTCTimestamp } from "../../shared/lib/utils/time/timeUtils";

export const backgroundWorkBlockReasonValidator = v.union(
  v.literal("workspace_inactive"),
  v.literal("prospect_limit_reached"),
  // Development benchmark only. Kept apart from prospect_limit_reached so it
  // never triggers the plan-limit capacity reconcile.
  v.literal("benchmark_match_limit_reached"),
  v.literal("low_yield_early_stop"),
  v.literal("provider_circuit_open")
);

export type BackgroundWorkBlockReason = Infer<
  typeof backgroundWorkBlockReasonValidator
>;

const CIRCUIT_RETRY_MIN_DELAY_MS = 5 * 60 * 1000;
const CIRCUIT_RETRY_MAX_DELAY_MS = 30 * 60 * 1000;

export function formatBlockedWorkMessage(
  reasons: BackgroundWorkBlockReason[]
): string {
  return `Blocked by the background work gate: ${reasons.join(", ")}`;
}

/** The provider that serves reads for a platform, whose circuit gates its work. */
export function getProviderForPlatform(
  platform: "twitter" | "linkedin"
): "socialapi" | LinkedInDataProvider {
  return platform === "twitter" ? "socialapi" : resolveLinkedInDataProvider();
}

async function getPlatformCircuitState(
  ctx: QueryCtx,
  platform: "twitter" | "linkedin"
) {
  const provider = getProviderForPlatform(platform);
  return await ctx.db
    .query("providerCircuitStates")
    .withIndex("by_provider", (q) => q.eq("provider", provider))
    .first();
}

/**
 * When to retry work blocked by an open provider circuit. The wait grows with
 * how long the circuit has been open, so a long outage is not polled. The
 * random spread stops a blocked burst from returning at once and tripping the
 * circuit again.
 */
export async function getProviderCircuitRetryAt(
  ctx: QueryCtx,
  platform: "twitter" | "linkedin",
  now: number
): Promise<number> {
  const state = await getPlatformCircuitState(ctx, platform);
  const openForMs = now - (state?.openedAt ?? now);
  const delayMs = Math.min(
    CIRCUIT_RETRY_MAX_DELAY_MS,
    Math.max(CIRCUIT_RETRY_MIN_DELAY_MS, openForMs)
  );
  const earliestRetryAt = Math.max(
    now + delayMs,
    state?.retryAfterAt ?? 0,
    state?.probeLeaseUntil ?? 0
  );
  return earliestRetryAt + Math.floor(Math.random() * delayMs);
}

/**
 * Single execution-time gate for autonomous background work. Returns every
 * reason the work is currently blocked; an empty list means go.
 */
export const checkBackgroundWorkAllowedInternal = internalQuery({
  args: {
    workspaceId: v.id("workspaces"),
    prospectId: v.optional(v.id("prospects")),
  },
  returns: v.object({
    allowed: v.boolean(),
    reasons: v.array(backgroundWorkBlockReasonValidator),
  }),
  handler: async (ctx, args) => {
    const reasons: BackgroundWorkBlockReason[] = [];

    const workspace = await ctx.db.get(args.workspaceId);
    if (!workspace || !isWorkspaceAutomationActive(workspace)) {
      reasons.push("workspace_inactive");
    }

    if (workspace && reasons.length === 0) {
      const limitState = await checkProspectLimit(
        ctx,
        workspace._id,
        workspace.userId
      );
      if (limitState.limitReached) {
        reasons.push("prospect_limit_reached");
      }
    }

    if (
      workspace &&
      reasons.length === 0 &&
      (await isParkedByBenchmarkMatchLimit(ctx, workspace, args.prospectId))
    ) {
      reasons.push("benchmark_match_limit_reached");
    }

    if (args.prospectId) {
      const prospect = await ctx.db.get(args.prospectId);
      if (prospect && workspace && reasons.length === 0) {
        if (
          prospect.origin !== "setup_preview" &&
          (prospect.qualificationStatus === undefined ||
            prospect.qualificationStatus === "pending")
        ) {
          const checkLimit = resolveQualificationChecksPerCycle();
          const earlyStop = resolveQualificationEarlyStopConfig({ checkLimit });
          if (isQualificationCycleLowYieldStopped({ workspace, earlyStop })) {
            reasons.push("low_yield_early_stop");
          }
        }
        if (reasons.length === 0) {
          const circuit = await getPlatformCircuitState(ctx, prospect.platform);
          if (
            !isProviderCircuitStateUsable(circuit, getCurrentUTCTimestamp())
          ) {
            reasons.push("provider_circuit_open");
          }
        }
      }
    }

    return { allowed: reasons.length === 0, reasons };
  },
});
