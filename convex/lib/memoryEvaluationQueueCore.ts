import type { Doc } from "../_generated/dataModel";
import { isCurrentTargetingLearning } from "./learningTargetingHelpers";
import { DEFAULT_TENANT_JOB_LEASE_MS } from "./tenantSchedulerCore";
import { getStringProperty, isRecord } from "./typeGuards";

export const MEMORY_EVALUATION_PRIORITY_SCAN_LIMIT = 25;
export const MEMORY_EVALUATION_LEGACY_WORK_STALE_MS =
  DEFAULT_TENANT_JOB_LEASE_MS;
export const QUALIFICATION_MEMORY_BATCH_MIN_SIZE = 20;
export const QUALIFICATION_MEMORY_BATCH_MAX_SIZE = 25;
export const QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS = 10 * 60 * 1000;
export const MEMORY_EVALUATION_BATCH_SCAN_LIMIT = 50;

const LEGACY_TARGETING_GROUP_KEY = "__legacy__";

type MemoryWorkflowEventQueueFields = Pick<
  Doc<"memoryWorkflowEvents">,
  "eventType" | "sourceId" | "status"
>;

export type MemoryEvaluationBatchFlushReason =
  | "threshold"
  | "staleness"
  | "force_flush"
  | "stale_fingerprint"
  | "fingerprint_boundary";

export type MemoryEvaluationWorkSelection<
  TEvent extends Pick<
    Doc<"memoryWorkflowEvents">,
    | "eventType"
    | "sourceId"
    | "status"
    | "occurredAt"
    | "targetingFingerprint"
    | "payload"
  >,
> =
  | { kind: "none" }
  | { kind: "single"; event: TEvent }
  | {
      kind: "batch";
      events: TEvent[];
      primaryEvent: TEvent;
      reason: MemoryEvaluationBatchFlushReason;
    }
  | {
      kind: "buffered";
      flushAt: number;
      count: number;
      oldestOccurredAt: number;
    };

/**
 * Explicit repair events restore a missing product prerequisite and must not
 * wait behind ordinary learning history. Normal events retain FIFO ordering.
 */
export function isPriorityMemoryEvaluationEvent(
  event: MemoryWorkflowEventQueueFields
) {
  return (
    event.status === "pending" &&
    event.eventType === "style_content_backfill_completed" &&
    event.sourceId.startsWith("style-repair:")
  );
}

export function isBatchableMemoryEvaluationEvent(
  event: Pick<Doc<"memoryWorkflowEvents">, "eventType">
): boolean {
  return event.eventType === "qualification_completed";
}

export function isCycleFlushTriggerEventType(
  eventType: Doc<"memoryWorkflowEvents">["eventType"]
): boolean {
  return (
    eventType === "prospecting_cycle_completed" ||
    eventType === "prospecting_cycle_failed" ||
    eventType === "prospecting_cycle_limit_reached"
  );
}

export function getMemoryEventTargetingGroupKey(
  event: Pick<Doc<"memoryWorkflowEvents">, "targetingFingerprint" | "payload">
): string {
  if (event.targetingFingerprint) {
    return event.targetingFingerprint;
  }
  const payloadFingerprint = getStringProperty(
    isRecord(event.payload) ? event.payload : undefined,
    "targetingFingerprint"
  );
  return payloadFingerprint ?? LEGACY_TARGETING_GROUP_KEY;
}

/**
 * Selects the next unit of memory evaluation work while preserving FIFO order,
 * responsive handling for high-priority events, and targetingFingerprint
 * isolation across qualification batches.
 */
export function selectMemoryEvaluationWork<
  TEvent extends Pick<
    Doc<"memoryWorkflowEvents">,
    | "eventType"
    | "sourceId"
    | "status"
    | "occurredAt"
    | "targetingFingerprint"
    | "payload"
  >,
>(args: {
  pendingEvents: readonly TEvent[];
  priorityRepairEvent?: TEvent | null;
  workspace: Parameters<typeof isCurrentTargetingLearning>[1];
  now: number;
  forceFlush?: boolean;
  /** Only force-flush qualification batches whose oldest event arrived at or before this timestamp. */
  forceFlushBefore?: number;
}): MemoryEvaluationWorkSelection<TEvent> {
  if (args.priorityRepairEvent) {
    return { kind: "single", event: args.priorityRepairEvent };
  }

  const pending = args.pendingEvents.filter(
    (event) => event.status === "pending"
  );
  if (pending.length === 0) {
    return { kind: "none" };
  }

  const firstImmediate = pending.find(
    (event) => !isBatchableMemoryEvaluationEvent(event)
  );
  if (firstImmediate) {
    return { kind: "single", event: firstImmediate };
  }

  const groups: TEvent[][] = [];
  const groupIndexByKey = new Map<string, number>();
  for (const event of pending) {
    const key = getMemoryEventTargetingGroupKey(event);
    const existingIndex = groupIndexByKey.get(key);
    if (existingIndex === undefined) {
      groupIndexByKey.set(key, groups.length);
      groups.push([event]);
    } else {
      groups[existingIndex].push(event);
    }
  }

  const firstGroup = groups[0];
  const chunk = firstGroup.slice(0, QUALIFICATION_MEMORY_BATCH_MAX_SIZE);
  const primaryEvent = chunk[0];
  const effectiveFingerprint =
    primaryEvent.targetingFingerprint ??
    getStringProperty(
      isRecord(primaryEvent.payload) ? primaryEvent.payload : undefined,
      "targetingFingerprint"
    );

  if (
    !isCurrentTargetingLearning(
      { targetingFingerprint: effectiveFingerprint },
      args.workspace
    )
  ) {
    return {
      kind: "batch",
      events: chunk,
      primaryEvent,
      reason: "stale_fingerprint",
    };
  }

  if (chunk.length >= QUALIFICATION_MEMORY_BATCH_MIN_SIZE) {
    return {
      kind: "batch",
      events: chunk,
      primaryEvent,
      reason: "threshold",
    };
  }

  if (
    args.now - primaryEvent.occurredAt >=
    QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS
  ) {
    return {
      kind: "batch",
      events: chunk,
      primaryEvent,
      reason: "staleness",
    };
  }

  const effectiveForceFlushBefore =
    args.forceFlushBefore ?? (args.forceFlush ? args.now : undefined);
  if (
    effectiveForceFlushBefore !== undefined &&
    primaryEvent.occurredAt <= effectiveForceFlushBefore
  ) {
    return {
      kind: "batch",
      events: chunk,
      primaryEvent,
      reason: "force_flush",
    };
  }

  if (groups.length > 1) {
    return {
      kind: "batch",
      events: chunk,
      primaryEvent,
      reason: "fingerprint_boundary",
    };
  }

  return {
    kind: "buffered",
    flushAt: primaryEvent.occurredAt + QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS,
    count: chunk.length,
    oldestOccurredAt: primaryEvent.occurredAt,
  };
}

export function isMemoryEvaluationLegacyWorkStale(args: {
  queueUpdatedAt: number;
  now: number;
}) {
  return (
    args.now - args.queueUpdatedAt >= MEMORY_EVALUATION_LEGACY_WORK_STALE_MS
  );
}
