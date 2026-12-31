import { describe, expect, test } from "vitest";
import { getLearningTargetingFingerprint } from "./learningTargetingHelpers";
import {
  QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS,
  QUALIFICATION_MEMORY_BATCH_MAX_SIZE,
  QUALIFICATION_MEMORY_BATCH_MIN_SIZE,
  selectMemoryEvaluationWork,
} from "./memoryEvaluationQueueCore";

const baseWorkspace = {
  description: "Find screen recording power users",
  rawUserDescription: "Find screen recording power users",
  useCaseKey: "sales" as const,
  icps: undefined,
  targetingSpec: undefined,
  targetingLearningResetAt: undefined,
};

const currentFp = getLearningTargetingFingerprint(baseWorkspace);

function makeEvent(args: {
  id: string;
  eventType?:
    | "qualification_completed"
    | "enrichment_completed"
    | "prospect_responded"
    | "style_content_backfill_completed";
  occurredAt: number;
  targetingFingerprint?: string;
  sourceId?: string;
}) {
  return {
    id: args.id,
    eventType: args.eventType ?? "qualification_completed",
    status: "pending" as const,
    sourceId: args.sourceId ?? args.id,
    occurredAt: args.occurredAt,
    targetingFingerprint: args.targetingFingerprint,
    payload: undefined,
  };
}

describe("selectMemoryEvaluationWork", () => {
  test("buffers fresh qualification events below threshold", () => {
    const now = 1_000_000;
    const events = Array.from(
      { length: QUALIFICATION_MEMORY_BATCH_MIN_SIZE - 1 },
      (_, index) =>
        makeEvent({
          id: `q-${index}`,
          occurredAt: now - 10_000 + index,
          targetingFingerprint: currentFp,
        })
    );

    const selection = selectMemoryEvaluationWork({
      pendingEvents: events,
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
    });

    expect(selection).toEqual({
      kind: "buffered",
      flushAt: now - 10_000 + QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS,
      count: QUALIFICATION_MEMORY_BATCH_MIN_SIZE - 1,
      oldestOccurredAt: now - 10_000,
    });
  });

  test("flushes at threshold and caps batch size at max", () => {
    const now = 1_000_000;
    const events = Array.from(
      { length: QUALIFICATION_MEMORY_BATCH_MAX_SIZE + 5 },
      (_, index) =>
        makeEvent({
          id: `q-${index}`,
          occurredAt: now - 1_000 + index,
          targetingFingerprint: currentFp,
        })
    );

    const selection = selectMemoryEvaluationWork({
      pendingEvents: events,
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
    });

    expect(selection.kind).toBe("batch");
    if (selection.kind === "batch") {
      expect(selection.reason).toBe("threshold");
      expect(selection.events).toHaveLength(
        QUALIFICATION_MEMORY_BATCH_MAX_SIZE
      );
      expect(selection.primaryEvent.id).toBe("q-0");
    }
  });

  test("flushes a partial batch once the staleness window expires", () => {
    const now = 2_000_000;
    const events = [
      makeEvent({
        id: "q-old",
        occurredAt: now - QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS,
        targetingFingerprint: currentFp,
      }),
      makeEvent({
        id: "q-new",
        occurredAt: now - 1_000,
        targetingFingerprint: currentFp,
      }),
    ];

    const selection = selectMemoryEvaluationWork({
      pendingEvents: events,
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
    });

    expect(selection.kind).toBe("batch");
    if (selection.kind === "batch") {
      expect(selection.reason).toBe("staleness");
      expect(selection.events.map((e) => e.id)).toEqual(["q-old", "q-new"]);
    }
  });

  test("flushes a partial batch immediately when forceFlush is true", () => {
    const now = 2_000_000;
    const events = [
      makeEvent({
        id: "q-1",
        occurredAt: now - 5_000,
        targetingFingerprint: currentFp,
      }),
    ];

    const selection = selectMemoryEvaluationWork({
      pendingEvents: events,
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
      forceFlush: true,
    });

    expect(selection.kind).toBe("batch");
    if (selection.kind === "batch") {
      expect(selection.reason).toBe("force_flush");
      expect(selection.events).toHaveLength(1);
    }

    const afterCutoff = selectMemoryEvaluationWork({
      pendingEvents: [
        makeEvent({
          id: "q-after",
          occurredAt: now - 1_000,
          targetingFingerprint: currentFp,
        }),
      ],
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
      forceFlushBefore: now - 5_000,
    });
    expect(afterCutoff).toEqual({
      kind: "buffered",
      flushAt: now - 1_000 + QUALIFICATION_MEMORY_BATCH_MAX_AGE_MS,
      count: 1,
      oldestOccurredAt: now - 1_000,
    });
  });

  test("isolates targetingFingerprint groups and flushes stale pre-edit fingerprints immediately", () => {
    const now = 2_000_000;
    const otherFp = "old-targeting-fingerprint";

    const staleFirst = selectMemoryEvaluationWork({
      pendingEvents: [
        makeEvent({
          id: "old-1",
          occurredAt: now - 1_000,
          targetingFingerprint: otherFp,
        }),
        makeEvent({
          id: "new-1",
          occurredAt: now - 500,
          targetingFingerprint: currentFp,
        }),
      ],
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
    });

    expect(staleFirst.kind).toBe("batch");
    if (staleFirst.kind === "batch") {
      expect(staleFirst.reason).toBe("stale_fingerprint");
      expect(staleFirst.events.map((e) => e.id)).toEqual(["old-1"]);
    }

    const currentFirst = selectMemoryEvaluationWork({
      pendingEvents: [
        makeEvent({
          id: "new-1",
          occurredAt: now - 1_000,
          targetingFingerprint: currentFp,
        }),
        makeEvent({
          id: "old-1",
          occurredAt: now - 500,
          targetingFingerprint: otherFp,
        }),
      ],
      priorityRepairEvent: null,
      workspace: baseWorkspace,
      now,
    });

    expect(currentFirst.kind).toBe("batch");
    if (currentFirst.kind === "batch") {
      expect(currentFirst.reason).toBe("fingerprint_boundary");
      expect(currentFirst.events.map((e) => e.id)).toEqual(["new-1"]);
    }
  });

  test("keeps priority repair, outreach, style, and enrichment events ahead of buffered qualifications", () => {
    const now = 2_000_000;
    const bufferedQual = makeEvent({
      id: "q-1",
      occurredAt: now - 1_000,
      targetingFingerprint: currentFp,
    });
    const repair = makeEvent({
      id: "repair-1",
      eventType: "style_content_backfill_completed",
      sourceId: "style-repair:u1:twitter:1",
      occurredAt: now,
    });
    const reply = makeEvent({
      id: "reply-1",
      eventType: "prospect_responded",
      occurredAt: now,
    });

    expect(
      selectMemoryEvaluationWork({
        pendingEvents: [bufferedQual, reply],
        priorityRepairEvent: repair,
        workspace: baseWorkspace,
        now,
      })
    ).toEqual({ kind: "single", event: repair });

    expect(
      selectMemoryEvaluationWork({
        pendingEvents: [bufferedQual, reply],
        priorityRepairEvent: null,
        workspace: baseWorkspace,
        now,
      })
    ).toEqual({ kind: "single", event: reply });

    const enrichment = makeEvent({
      id: "enrich-1",
      eventType: "enrichment_completed",
      occurredAt: now,
    });
    expect(
      selectMemoryEvaluationWork({
        pendingEvents: [bufferedQual, enrichment],
        priorityRepairEvent: null,
        workspace: baseWorkspace,
        now,
      })
    ).toEqual({ kind: "single", event: enrichment });
  });
});
