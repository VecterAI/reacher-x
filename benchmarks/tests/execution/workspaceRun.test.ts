import assert from "node:assert/strict";
import test from "node:test";
import {
  hashCriteria,
  type BenchmarkWorkspace,
  type RunStatus,
} from "../../core/execution/convex";
import { BudgetStop } from "../../core/execution/spend";
import {
  WorkspaceRunError,
  cycleMeasurements,
  cycleOfProspect,
  resumeProblem,
  resumeWorkspace,
  runWorkspace,
  type WorkspaceHooks,
  type WorkspacePlan,
  type WorkspaceRunRecord,
} from "../../core/execution/workspaceRun";
import { fakeClock, fakeDeployment, status } from "./fakeDeployment";

// Synthetic statuses and spend only.
const T = 1_000_000;
const POLL = 30_000;
const options = {
  pollMs: POLL,
  settlePolls: 2,
  startTimeoutMs: 600_000,
  maxCycleMs: 5_400_000,
  scheduledGapMs: 600_000,
  spendSettleMs: 60_000,
  maxPollFailures: 3,
};
const plan: WorkspacePlan = {
  label: "run-1_6_on",
  userId: "u1",
  prompt: "Synthetic prompt",
  useCaseKey: "sales",
  learning: "on",
  cycles: 2,
};

function scripted(statuses: NonNullable<RunStatus>[]) {
  let index = 0;
  return () => statuses[Math.min(index++, statuses.length - 1)];
}

function hooks(spend: number[] = [], budget: () => void = () => undefined) {
  const tracked: (string | null)[] = [];
  const readings = [...spend];
  const value: WorkspaceHooks = {
    readSpendUsd: async () => readings.shift() ?? null,
    checkBudget: async () => budget(),
    track: async (workspace: BenchmarkWorkspace | null) => {
      tracked.push(workspace?.workspaceId ?? null);
    },
  };
  return { value, tracked };
}

const round = (value: number | null) =>
  value === null ? null : Math.round(value * 100) / 100;

test("two cycles: automatic cycles stop at the last one, and the run waits for qualification and lessons", async () => {
  const wf2Start = T + 6 * POLL - 10_000;
  const deployment = fakeDeployment(
    { PROSPECTING_AUTO_RESCHEDULE: "0" },
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status(),
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T + 20_000,
        }),
        status({ workflowId: "wf1", workflowState: "inProgress" }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          nextRunAt: wf2Start,
          counts: { total: 5, pending: 3 },
        }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          counts: { total: 5 },
        }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          counts: { total: 5 },
        }),
        status({
          workflowId: "wf2",
          workflowState: "inProgress",
          workflowStartedAt: wf2Start,
          counts: { total: 5 },
        }),
        status({
          workflowId: "wf2",
          workflowState: "completed",
          counts: { total: 9, pending: 2 },
          pendingLessonWrites: 1,
        }),
        status({
          workflowId: "wf2",
          workflowState: "completed",
          counts: { total: 9 },
        }),
        status({
          workflowId: "wf2",
          workflowState: "completed",
          counts: { total: 9 },
        }),
      ]),
    }
  );
  // Before submit, before start, first cycle seen, second cycle seen, after.
  const { value, tracked } = hooks([0, 0.05, 0.06, 0.4, 0.75]);
  const record = await runWorkspace(
    deployment.driver,
    plan,
    value,
    options,
    fakeClock(T)
  );

  assert.equal(record.ending, "planned-cycles");
  assert.deepEqual(tracked, ["w1", null]);
  assert.equal(deployment.env.get("PROSPECTING_AUTO_RESCHEDULE"), "0");
  const autoWrites = deployment.calls
    .filter(
      (call) =>
        call.args[2] === "PROSPECTING_AUTO_RESCHEDULE" && call.args[1] === "set"
    )
    .map((call) => call.stdin);
  assert.deepEqual(autoWrites, ["1\n", "0\n"]);
  const functions = deployment.functionCalls();
  // Cycle 1's next start is held, then released once it settles; cycle 2's is canceled.
  assert.deepEqual(
    functions.filter((name) =>
      /cancelScheduledCycles|releaseNextCycle/.test(name)
    ),
    [
      "benchmarkPeopleSearch:cancelScheduledCycles",
      "benchmarkPeopleSearch:releaseNextCycle",
      "benchmarkPeopleSearch:cancelScheduledCycles",
    ]
  );
  const release = deployment.calls.find(
    (call) => call.args[1] === "benchmarkPeopleSearch:releaseNextCycle"
  );
  assert.deepEqual(JSON.parse(release!.args[2]!), {
    workspaceId: "w1",
    notBefore: record.cycles[0]!.discoveryEndedAt! + options.scheduledGapMs,
  });
  const { settledAt, nextStartAt } = record.cycles[0]!;
  assert.ok(settledAt !== null && nextStartAt !== null);
  assert.ok(settledAt < nextStartAt);
  const stopAt = functions.indexOf("benchmarkPeopleSearch:stopRun");
  assert.ok(stopAt >= 0);
  assert.ok(
    stopAt < functions.indexOf("benchmarkPeopleSearch:exportCandidates")
  );

  const measured = cycleMeasurements("6", record).map((cycle) => ({
    ...cycle,
    costUsd: round(cycle.costUsd),
  }));
  assert.deepEqual(measured, [
    // Includes the workspace's setup; settled 100 s after it started.
    { taskId: "6", cycle: 1, costUsd: 0.4, activeMs: 100_000, gapMs: 150_000 },
    // The last cycle's period runs to when the next was due.
    {
      taskId: "6",
      cycle: 2,
      costUsd: 0.35,
      activeMs: T + 8 * POLL - wf2Start,
      gapMs: T + 7 * POLL + 600_000 - wf2Start,
    },
  ]);
});

test("a cycle beyond the plan is recorded and the workspace stopped at once", async () => {
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
        }),
        status({ workflowId: "wf1", workflowState: "completed" }),
        status({
          workflowId: "wf2",
          workflowState: "inProgress",
          workflowStartedAt: T + 2 * POLL,
        }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "extra-cycle");
  assert.equal(record.cycles.length, 2);
  assert.equal(record.cycles[0].nextStartObserved, true);
  assert.ok(
    deployment.functionCalls().includes("benchmarkPeopleSearch:stopRun")
  );
});

test("a failed cycle or a halted workspace ends the run with the reason recorded", async () => {
  const failed = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
        }),
        status({
          workflowId: "wf1",
          workflowState: "failed",
          workspaceStatus: "stopped",
        }),
      ]),
    }
  );
  const first = await runWorkspace(
    failed.driver,
    plan,
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(first.ending, "cycle-failed");
  assert.match(first.detail!, /ended as failed/);

  const halted = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
        }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workspaceStatus: "limit_reached",
        }),
      ]),
    }
  );
  const second = await runWorkspace(
    halted.driver,
    plan,
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(second.ending, "workspace-halted");
  assert.match(second.detail!, /limit_reached/);
});

test("a budget stop or an interruption still stops, measures and exports the workspace", async () => {
  let polls = 0;
  const budget = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": () =>
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
        }),
    }
  );
  const { value, tracked } = hooks([], () => {
    if (++polls === 3)
      throw new BudgetStop("openrouter:abc reached its approved amount.");
  });
  const stopped = await runWorkspace(
    budget.driver,
    plan,
    value,
    options,
    fakeClock(T)
  );
  assert.equal(stopped.ending, "budget-stop");
  assert.deepEqual(tracked, ["w1", null]);
  assert.ok(
    budget.functionCalls().includes("benchmarkPeopleSearch:exportCandidates")
  );

  const controller = new AbortController();
  const interrupted = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": () => {
        controller.abort();
        return status();
      },
    }
  );
  const record = await runWorkspace(
    interrupted.driver,
    plan,
    hooks().value,
    { ...options, signal: controller.signal },
    fakeClock(T)
  );
  assert.equal(record.ending, "interrupted");
  assert.ok(
    interrupted.functionCalls().includes("benchmarkPeopleSearch:stopRun")
  );
});

test("learning off names only this workspace, and one cycle never turns automatic cycles on", async () => {
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
        }),
        status({ workflowId: "wf1", workflowState: "completed" }),
        status({ workflowId: "wf1", workflowState: "completed" }),
      ]),
    }
  );
  let learningAtStart: string | undefined;
  const calls = deployment.calls;
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, learning: "off", cycles: 1 },
    {
      ...hooks().value,
      checkBudget: async () => {
        learningAtStart ??= deployment.env.get(
          "BENCHMARK_LEARNING_OFF_WORKSPACE_IDS"
        );
      },
    },
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "planned-cycles");
  assert.equal(learningAtStart, "w1");
  const autoSet = calls.findIndex(
    (call) => call.args[2] === "PROSPECTING_AUTO_RESCHEDULE"
  );
  const start = calls.findIndex(
    (call) => call.args[1] === "benchmarkPeopleSearch:startWorkspace"
  );
  assert.ok(autoSet >= 0 && autoSet < start);
  assert.equal(calls[autoSet].stdin, "0\n");
});

test("a workspace created by a failed prepare call is recovered, not created twice", async () => {
  let prepares = 0;
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:prepareWorkspace": () => {
        prepares += 1;
        throw new Error("timeout");
      },
      "benchmarkPeopleSearch:findRunWorkspace": () => ({
        workspaceId: "w7",
        createdAt: 5,
      }),
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workflowStartedAt: T,
        }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(prepares, 1);
  assert.equal(record.workspace.workspaceId, "w7");
});

test("a pair's second workspace asks the deployment to copy the first one's setup and records both criteria", async () => {
  const prepared: Record<string, unknown>[] = [];
  let criteriaReads = 0;
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:prepareWorkspace": (args) => {
        prepared.push(args);
        return { workspaceId: "w2", createdAt: 1_000 };
      },
      "benchmarkPeopleSearch:setupCriteria": () => {
        criteriaReads += 1;
        return {
          criteria: [
            {
              kind: "required",
              category: "profile_fit",
              evidence: "profile",
              weight: 5,
              terms: [],
              label: "Synthetic fit",
              description: "A synthetic profile fit.",
            },
          ],
        };
      },
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workflowStartedAt: T,
        }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, learning: "off", cycles: 1, copySetupFrom: "w1" },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(prepared[0]?.copySetupFrom, "w1");
  assert.equal(record.copiedSetupFrom, "w1");
  assert.equal(criteriaReads, 1);
  assert.match(record.criteriaHash ?? "", /^[0-9a-f]{16}$/);

  // Without a source, no copy is asked for; a hash unreadable on every try
  // is null.
  const plain = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:prepareWorkspace": (args) => {
        prepared.push(args);
        return { workspaceId: "w3", createdAt: 1_000 };
      },
      "benchmarkPeopleSearch:setupCriteria": () => {
        throw new Error("unreadable");
      },
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workflowStartedAt: T,
        }),
      ]),
    }
  );
  const fresh = await runWorkspace(
    plain.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal("copySetupFrom" in prepared[1]!, false);
  assert.equal(fresh.copiedSetupFrom, undefined);
  assert.equal(fresh.criteriaHash, null);

  // One failed read is retried, so a passing timeout loses nothing.
  let reads = 0;
  const flaky = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:setupCriteria": () => {
        reads += 1;
        if (reads < 3) throw new Error("timeout");
        return { criteria: [] };
      },
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workflowStartedAt: T,
        }),
      ]),
    }
  );
  const retried = await runWorkspace(
    flaky.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(reads, 3);
  assert.match(retried.criteriaHash ?? "", /^[0-9a-f]{16}$/);
});

test("another active workspace stops the run before anything is created", async () => {
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:deploymentActivity": () => ({
        workspaceIds: ["w9"],
        truncated: false,
      }),
    }
  );
  await assert.rejects(
    runWorkspace(deployment.driver, plan, hooks().value, options, fakeClock(T)),
    (error: unknown) =>
      error instanceof WorkspaceRunError && /w9/.test(error.message)
  );
  assert.deepEqual(deployment.functionCalls(), [
    "benchmarkPeopleSearch:deploymentActivity",
  ]);
});

test("prospects are placed in the cycle that was running when they were found", () => {
  const cycles = [1_000, 5_000].map((startedAt, index) => ({
    cycle: index + 1,
    workflowId: `wf${index + 1}`,
    startedAt,
    discoveryEndedAt: null,
    outcome: null,
    settledAt: null,
    nextStartAt: null,
    nextStartObserved: false,
    spendAtStartUsd: null,
    spendAtEndUsd: null,
  }));
  const cycleOf = cycleOfProspect(cycles);
  assert.deepEqual(
    [500, 1_000, 4_999, 5_000, 9_000].map((createdAt) =>
      cycleOf({ createdAt })
    ),
    [null, 1, 1, 2, 2]
  );
});

test("a stopping step or a spent budget creates nothing, and a failed start still stops and exports", async () => {
  const aborted = fakeDeployment({});
  await assert.rejects(
    runWorkspace(
      aborted.driver,
      plan,
      hooks().value,
      { ...options, signal: AbortSignal.abort() },
      fakeClock(T)
    )
  );
  const overBudget = fakeDeployment({});
  await assert.rejects(
    runWorkspace(
      overBudget.driver,
      plan,
      hooks([], () => {
        throw new BudgetStop("over");
      }).value,
      options,
      fakeClock(T)
    ),
    BudgetStop
  );
  for (const { functionCalls } of [aborted, overBudget])
    assert.ok(
      !functionCalls().includes("benchmarkPeopleSearch:prepareWorkspace")
    );

  const failedStart = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:startWorkspace": () => {
        throw new Error("cli");
      },
    }
  );
  const record = await runWorkspace(
    failedStart.driver,
    plan,
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "interrupted");
  assert.match(record.detail!, /start call failed/);
  const functions = failedStart.functionCalls();
  assert.ok(functions.includes("benchmarkPeopleSearch:stopRun"));
  assert.ok(functions.includes("benchmarkPeopleSearch:exportCandidates"));
});

test("the budget check gets the workspace once it exists, and a stop there ends the run", async () => {
  const seen: (string | null)[] = [];
  const deployment = fakeDeployment(
    { PROSPECTING_AUTO_RESCHEDULE: "0" },
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({ workflowId: "wf1", workflowState: "inProgress" }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 1 },
    {
      ...hooks().value,
      checkBudget: async (workspace) => {
        seen.push(workspace?.workspaceId ?? null);
        if (seen.length === 4)
          throw new BudgetStop("renidly:abc reached its approved credits.");
      },
    },
    options,
    fakeClock(T)
  );
  assert.deepEqual(seen, [null, "w1", "w1", "w1"]);
  assert.equal(record.ending, "budget-stop");
  assert.match(record.detail ?? "", /renidly:abc/);
  assert.ok(
    deployment.functionCalls().includes("benchmarkPeopleSearch:stopRun")
  );
});

/** The arguments of each call to one deployment function. */
const argsOf = (
  deployment: ReturnType<typeof fakeDeployment>,
  name: string
): Record<string, unknown>[] =>
  deployment.calls
    .filter((call) => call.args[0] === "run" && call.args[1] === name)
    .map((call) => JSON.parse(call.args[2] ?? "{}"));

test("a budget stop sets the LinkedIn kill switch before a stop that cancels running prospect work; a planned end does not", async () => {
  const budget = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": () =>
        status({ workflowId: "wf1", workflowState: "inProgress" }),
    }
  );
  let polls = 0;
  await runWorkspace(
    budget.driver,
    { ...plan, cycles: 1 },
    hooks([], () => {
      if (++polls === 3) throw new BudgetStop("renidly:abc reached it.");
    }).value,
    options,
    fakeClock(T)
  );
  const switched = budget.calls.findIndex(
    (call) =>
      call.args.join(" ") === "env set BENCHMARK_HALTED_WORKSPACE_ID" &&
      call.stdin === "w1\n"
  );
  const stopped = budget.calls.findIndex(
    (call) => call.args[1] === "benchmarkPeopleSearch:stopRun"
  );
  assert.ok(switched >= 0 && stopped > switched);
  assert.deepEqual(argsOf(budget, "benchmarkPeopleSearch:stopRun"), [
    { workspaceId: "w1", halt: true },
  ]);

  const planned = fakeDeployment(
    { PROSPECTING_AUTO_RESCHEDULE: "0" },
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({ workflowId: "wf1", workflowState: "inProgress" }),
        status({ workflowId: "wf1", workflowState: "completed" }),
        status({ workflowId: "wf1", workflowState: "completed" }),
        status({ workflowId: "wf1", workflowState: "completed" }),
      ]),
    }
  );
  const record = await runWorkspace(
    planned.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "planned-cycles");
  assert.equal(planned.env.has("BENCHMARK_HALTED_WORKSPACE_ID"), false);
  assert.deepEqual(argsOf(planned, "benchmarkPeopleSearch:stopRun"), [
    { workspaceId: "w1" },
  ]);
});

// A one-cycle workspace the guard stopped mid-qualification, as recorded then.
const STOPPED_AT = T + 40 * 60_000;
const heldRecord: WorkspaceRunRecord = {
  label: "run-1_14_on",
  workspace: { workspaceId: "w1", createdAt: T - 60_000, label: "run-1_14_on" },
  learning: "on",
  plannedCycles: 1,
  submittedAt: T - 70_000,
  startedAt: T,
  endedAt: STOPPED_AT,
  ending: "budget-stop",
  detail: "renidly:abc reached its approved credits.",
  cycles: [
    {
      cycle: 1,
      workflowId: "wf1",
      startedAt: T + 3_000,
      discoveryEndedAt: null,
      outcome: null,
      settledAt: null,
      nextStartAt: null,
      nextStartObserved: false,
      spendAtStartUsd: 1.0,
      spendAtEndUsd: 2.2,
    },
  ],
  spend: { atSubmitUsd: 0.9, beforeStartUsd: 1.0, afterUsd: 2.2 },
  recorded: {
    costs: null,
    linkdApi: {
      billableUnits: 472,
      successes: 472,
      events: 496,
      capped: false,
    },
  },
  stop: {
    stopped: true,
    cancelFailed: false,
    monitorsDeleted: 0,
    monitorFailures: [],
  },
  prospects: [],
};

test("a held workspace continues its own cycle: no discovery, the pause left out of active time, spend combined", async () => {
  const RESUME_AT = STOPPED_AT + 24 * 3_600_000;
  const deployment = fakeDeployment(
    { PROSPECTING_AUTO_RESCHEDULE: "1" },
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        // Before the resume: paused at the stopped cycle.
        status({
          workspaceStatus: "paused",
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 131, qualified: 235 },
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 60, enrichmentWaiting: 235 },
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, enrichmentWaiting: 12 },
          pendingLessonWrites: 40,
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443 },
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443 },
        }),
      ]),
      "benchmarkPeopleSearch:linkdApiUnitsSince": () => ({
        billableUnits: 900,
        successes: 900,
        events: 950,
        capped: false,
      }),
    }
  );
  // At the resume, then after.
  const { value, tracked } = hooks([2.3, 3.1]);
  const record = await resumeWorkspace(
    deployment.driver,
    heldRecord,
    value,
    options,
    fakeClock(RESUME_AT)
  );
  assert.equal(record.ending, "planned-cycles");
  assert.deepEqual(tracked, ["w1", null]);
  // Automatic cycles off before the resume, and nothing that starts discovery.
  assert.equal(deployment.env.get("PROSPECTING_AUTO_RESCHEDULE"), "0");
  const functions = deployment.functionCalls();
  for (const name of [
    "benchmarkPeopleSearch:prepareWorkspace",
    "benchmarkPeopleSearch:startWorkspace",
  ])
    assert.ok(!functions.includes(name));
  assert.deepEqual(
    argsOf(deployment, "benchmarkPeopleSearch:resumeHeldWorkspace"),
    [{ workspaceId: "w1", workflowId: "wf1" }]
  );
  // Settled normally, so a plain stop.
  assert.deepEqual(argsOf(deployment, "benchmarkPeopleSearch:stopRun"), [
    { workspaceId: "w1" },
  ]);

  const [cycle] = record.cycles;
  assert.equal(record.cycles.length, 1);
  assert.equal(cycle.pausedMs, RESUME_AT - STOPPED_AT);
  assert.equal(cycle.outcome, "canceled");
  assert.equal(cycle.spendAtEndUsd, 3.1);
  const [measured] = cycleMeasurements("p14", record);
  // Active: the cycle's start to the stop, then the resume to the first of
  // the two quiet polls (two polls after it).
  assert.equal(measured.activeMs, STOPPED_AT - (T + 3_000) + 2 * POLL);
  // Combined cost: the whole cycle on the key, with setup.
  assert.equal(round(measured.costUsd), round(3.1 - 0.9));
  assert.deepEqual(record.spend, {
    atSubmitUsd: 0.9,
    beforeStartUsd: 1.0,
    afterUsd: 3.1,
  });
  assert.equal(record.recorded.linkdApi?.billableUnits, 900);
  assert.equal(record.resumed?.length, 1);
  const [resumed] = record.resumed!;
  assert.equal(resumed.after, "budget-stop");
  assert.equal(resumed.discoveryCompleted, false);
  assert.deepEqual(resumed.spend, {
    atStopUsd: 2.2,
    atResumeUsd: 2.3,
    afterUsd: 3.1,
  });
  assert.equal(resumed.recordedAtStop.linkdApi?.billableUnits, 472);
  assert.equal(resumed.stoppedAt, STOPPED_AT);
  assert.equal(resumed.resumedAt, RESUME_AT);
});

// A cycle that reached a match limit of 20: what the deployment parked.
const limited = (
  parked: { pending: number; enrichmentWaiting: number },
  qualifiedThisCycle = 325
) => ({
  limit: 20,
  qualifiedThisCycle,
  reached: true,
  queryLimit: null,
  queryMatches: null,
  queryReached: false,
  parked,
});

// Under a match limit per query of 100: the workspace's matches so far, and
// how many of them its current cycle qualified.
const perQuery = (
  queryMatches: number,
  qualifiedThisCycle = queryMatches
): NonNullable<RunStatus>["matchLimit"] => ({
  limit: Math.max(0, 100 - (queryMatches - qualifiedThisCycle)),
  qualifiedThisCycle,
  reached: queryMatches >= 100,
  queryLimit: 100,
  queryMatches,
  queryReached: queryMatches >= 100,
  parked: { pending: 0, enrichmentWaiting: 0 },
});

const autoWritesOf = (deployment: ReturnType<typeof fakeDeployment>) =>
  deployment.calls
    .filter(
      (call) =>
        call.args[2] === "PROSPECTING_AUTO_RESCHEDULE" && call.args[1] === "set"
    )
    .map((call) => call.stdin);

test("the match limit per query makes the current cycle the last: automatic cycles off, the next canceled, a completed ending", async () => {
  const scheduled = T + 20 * POLL;
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
          matchLimit: perQuery(60),
        }),
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          counts: { total: 120, pending: 4 },
          matchLimit: perQuery(100),
        }),
        // Scheduled before automatic cycles went off.
        status({
          workflowId: "wf1",
          workflowState: "completed",
          nextRunAt: scheduled,
          counts: { total: 120 },
          matchLimit: perQuery(101),
        }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          counts: { total: 120 },
          matchLimit: perQuery(101),
        }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 3 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "match-limit-per-query");
  assert.match(record.detail ?? "", /reached in cycle 1, so 1 of 3 planned/);
  assert.deepEqual(record.queryLimitReached, { cycle: 1, limit: 100 });
  assert.equal(record.cycles.length, 1);
  assert.deepEqual(autoWritesOf(deployment), ["1\n", "0\n"]);
  assert.equal(
    deployment
      .functionCalls()
      .filter((name) => name === "benchmarkPeopleSearch:cancelScheduledCycles")
      .length,
    1
  );
  assert.equal(record.cycles[0].nextStartAt, scheduled);
  assert.equal(record.cycles[0].settledAt, T + 2 * POLL);
  // A completed workspace with a stopped last cycle, so nothing to resume.
  assert.match(resumeProblem(record) ?? "", /ended match-limit-per-query/);

  // Reached in the last planned cycle, it is an ordinary planned end.
  const last = await runWorkspace(
    fakeDeployment(
      {},
      {
        "benchmarkPeopleSearch:runStatus": scripted([
          status({
            workflowId: "wf1",
            workflowState: "completed",
            workflowStartedAt: T,
            matchLimit: perQuery(100),
          }),
        ]),
      }
    ).driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(last.ending, "planned-cycles");
  assert.equal(last.queryLimitReached, undefined);
});

test("a cycle the deployment ends at its start because the query's matches are in is not counted", async () => {
  const wf2Start = T + 2 * POLL - 5_000;
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "inProgress",
          workflowStartedAt: T,
          matchLimit: perQuery(40),
        }),
        status({
          workflowId: "wf1",
          workflowState: "completed",
          counts: { total: 90, pending: 6 },
          matchLimit: perQuery(95),
        }),
        // The 100th match came in after the next cycle was scheduled.
        status({
          workflowId: "wf2",
          workflowState: "completed",
          workflowStartedAt: wf2Start,
          counts: { total: 90 },
          matchLimit: perQuery(100, 0),
          pendingLessonWrites: 1,
        }),
        status({
          workflowId: "wf2",
          workflowState: "completed",
          workflowStartedAt: wf2Start,
          counts: { total: 90 },
          matchLimit: perQuery(100, 0),
        }),
      ]),
    }
  );
  const record = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 3 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "match-limit-per-query");
  assert.deepEqual(record.queryLimitReached, { cycle: 1, limit: 100 });
  assert.equal(record.cycles.length, 1);
  assert.equal(record.cycles[0].outcome, "completed");
  assert.equal(record.cycles[0].nextStartAt, wf2Start);
  assert.equal(record.cycles[0].nextStartObserved, true);
  // Settled once the refused cycle's lesson write was done.
  assert.equal(record.cycles[0].settledAt, T + 3 * POLL);
  assert.deepEqual(autoWritesOf(deployment), ["1\n", "0\n"]);
  assert.equal(record.latestWorkflowId, "wf2");
});

test("a workspace stopped after a refused cycle is continued at the deployment's latest workflow", async () => {
  const refused = status({
    workflowId: "wf2",
    workflowState: "completed",
    workflowStartedAt: T + POLL,
    counts: { total: 90, pending: 6 },
    matchLimit: perQuery(100, 0),
  });
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workflowId: "wf1",
          workflowState: "completed",
          workflowStartedAt: T,
          counts: { total: 90, pending: 6 },
          matchLimit: perQuery(95),
        }),
        refused,
      ]),
    }
  );
  // The budget runs out while the last cycle's qualification settles.
  let polls = 0;
  const { value } = hooks([], () => {
    if (++polls > 4) throw new BudgetStop("Synthetic budget reached.");
  });
  const held = await runWorkspace(
    deployment.driver,
    { ...plan, cycles: 3 },
    value,
    options,
    fakeClock(T)
  );
  assert.equal(held.ending, "budget-stop");
  assert.equal(held.cycles.length, 1);
  assert.equal(held.latestWorkflowId, "wf2");
  assert.equal(resumeProblem(held), null);

  const settled = status({ ...refused, counts: { total: 90 } });
  const continued = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        { ...settled, workspaceStatus: "paused" },
        settled,
      ]),
    }
  );
  const record = await resumeWorkspace(
    continued.driver,
    held,
    hooks().value,
    options,
    fakeClock(T + 10 * POLL)
  );
  assert.deepEqual(
    argsOf(continued, "benchmarkPeopleSearch:resumeHeldWorkspace"),
    [{ workspaceId: "w1", workflowId: "wf2" }]
  );
  assert.equal(record.ending, "match-limit-per-query");
  assert.equal(record.cycles.length, 1);
});

test("a cycle that reached its match limit settles once only parked work is left", async () => {
  const run = (
    matchLimit: (pending: number) => NonNullable<RunStatus>["matchLimit"]
  ) =>
    fakeDeployment(
      {},
      {
        "benchmarkPeopleSearch:runStatus": scripted([
          status({
            workflowId: "wf1",
            workflowState: "inProgress",
            workflowStartedAt: T,
          }),
          // Two qualifications still running when the limit was reached.
          status({
            workflowId: "wf1",
            workflowState: "completed",
            counts: { total: 50, pending: 12, enrichmentWaiting: 3 },
            matchLimit: matchLimit(10),
          }),
          status({
            workflowId: "wf1",
            workflowState: "completed",
            counts: { total: 50, pending: 10, enrichmentWaiting: 3 },
            matchLimit: matchLimit(10),
          }),
        ]),
      }
    );
  const parked = run((pending) =>
    limited({ pending, enrichmentWaiting: 3 }, 22)
  );
  const record = await runWorkspace(
    parked.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "planned-cycles");
  // Settled at the first quiet poll, after the running work finished.
  assert.equal(record.cycles[0].settledAt, T + 2 * POLL);

  // The same pending work without a limit never settles.
  const unlimited = run(() => null);
  const waited = await runWorkspace(
    unlimited.driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(waited.ending, "timed-out");
});

test("under a match limit a cycle also waits for its matches' enrichment; without one it does not", async () => {
  const run = (matchLimit: NonNullable<RunStatus>["matchLimit"]) =>
    fakeDeployment(
      {},
      {
        "benchmarkPeopleSearch:runStatus": scripted([
          status({
            workflowId: "wf1",
            workflowState: "inProgress",
            workflowStartedAt: T,
          }),
          // One of the cycle's first 20 matches is still being enriched.
          status({
            workflowId: "wf1",
            workflowState: "completed",
            counts: { total: 30, enrichmentWaiting: 4 },
            matchLimit,
          }),
          status({
            workflowId: "wf1",
            workflowState: "completed",
            counts: { total: 30, enrichmentWaiting: 3 },
            matchLimit,
          }),
        ]),
      }
    );
  const capped = await runWorkspace(
    run(limited({ pending: 0, enrichmentWaiting: 3 }, 21)).driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(capped.ending, "planned-cycles");
  assert.equal(capped.cycles[0].settledAt, T + 2 * POLL);

  // Uncapped, enrichment is not waited for, as before.
  const uncapped = await runWorkspace(
    run(null).driver,
    { ...plan, cycles: 1 },
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(uncapped.ending, "planned-cycles");
  assert.equal(uncapped.cycles[0].settledAt, T + POLL);
});

test("a held workspace past its match limit leaves the parked work and settles once lessons finish", async () => {
  // The smoke workspace: 325 matches before the limit existed, 90 of them
  // unenriched, and undecided prospects left over.
  const deployment = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        status({
          workspaceStatus: "paused",
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 118, enrichmentWaiting: 90 },
        }),
        // Two of the cycle's first 20 are still being enriched.
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 118, enrichmentWaiting: 90 },
          matchLimit: limited({ pending: 118, enrichmentWaiting: 88 }),
          pendingLessonWrites: 40,
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 118, enrichmentWaiting: 88 },
          matchLimit: limited({ pending: 118, enrichmentWaiting: 88 }),
          pendingLessonWrites: 12,
        }),
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { total: 443, pending: 118, enrichmentWaiting: 88 },
          matchLimit: limited({ pending: 118, enrichmentWaiting: 88 }),
        }),
      ]),
    }
  );
  const record = await resumeWorkspace(
    deployment.driver,
    heldRecord,
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "planned-cycles");
  // The first of the quiet polls, once lessons finished.
  assert.equal(record.cycles[0].settledAt, T + 2 * POLL);
  // Settled normally, so a plain stop.
  assert.deepEqual(argsOf(deployment, "benchmarkPeopleSearch:stopRun"), [
    { workspaceId: "w1" },
  ]);
});

test("a continuation keeps a criteria hash only while the criteria are unchanged, and never adds one", async () => {
  // The fake deployment's one fixed setup.
  const current = hashCriteria([
    {
      kind: "required",
      category: "profile_fit",
      evidence: "either",
      weight: 5,
      terms: ["synthetic"],
      label: "Synthetic fit",
      description: "A synthetic profile fit.",
    },
  ]);
  const resumeWith = async (
    criteriaHash?: string | null,
    readCriteria?: () => unknown
  ) => {
    const deployment = fakeDeployment(
      {},
      {
        ...(readCriteria && {
          "benchmarkPeopleSearch:setupCriteria": readCriteria,
        }),
        "benchmarkPeopleSearch:runStatus": scripted([
          status({
            workspaceStatus: "paused",
            workflowId: "wf1",
            workflowState: "canceled",
          }),
          status({ workflowId: "wf2", workflowState: "inProgress" }),
        ]),
      }
    );
    const held: WorkspaceRunRecord =
      criteriaHash === undefined ? heldRecord : { ...heldRecord, criteriaHash };
    return resumeWorkspace(
      deployment.driver,
      held,
      hooks().value,
      options,
      fakeClock(T)
    );
  };
  assert.equal((await resumeWith(current)).criteriaHash, current);
  // Changed since the first attempt: cleared, and a later continuation
  // reading the new criteria does not restore it.
  const changed = await resumeWith("0123456789abcdef");
  assert.equal(changed.criteriaHash, null);
  assert.equal((await resumeWith(changed.criteriaHash)).criteriaHash, null);
  // Made before the hash existed: still without one.
  assert.equal("criteriaHash" in (await resumeWith()), false);
  // A read that fails every try is no sign of a change: the hash stays.
  let reads = 0;
  const unreadable = await resumeWith(current, () => {
    reads += 1;
    throw new Error("timeout");
  });
  assert.equal(unreadable.criteriaHash, current);
  assert.equal(reads, 3);
  // Criteria gone (the deployment reads no spec): cleared.
  assert.equal(
    (await resumeWith(current, () => ({ criteria: null }))).criteriaHash,
    null
  );
});

test("a continuation that sees a new discovery cycle, or reaches the budget, stops at once", async () => {
  const paused = status({
    workspaceStatus: "paused",
    workflowId: "wf1",
    workflowState: "canceled",
  });
  const extra = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        paused,
        status({ workflowId: "wf2", workflowState: "inProgress" }),
      ]),
    }
  );
  const record = await resumeWorkspace(
    extra.driver,
    heldRecord,
    hooks().value,
    options,
    fakeClock(T)
  );
  assert.equal(record.ending, "extra-cycle");
  assert.equal(
    extra
      .functionCalls()
      .filter((name) => name === "benchmarkPeopleSearch:stopRun").length,
    1
  );

  let checks = 0;
  const budget = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": scripted([
        paused,
        status({
          workflowId: "wf1",
          workflowState: "canceled",
          counts: { pending: 5 },
        }),
      ]),
    }
  );
  const stopped = await resumeWorkspace(
    budget.driver,
    heldRecord,
    hooks([], () => {
      if (++checks === 4) throw new BudgetStop("renidly:abc reached it again.");
    }).value,
    options,
    fakeClock(T)
  );
  assert.equal(stopped.ending, "budget-stop");
  assert.equal(stopped.resumed?.[0].ending, "budget-stop");
  // Still resumable: a second continuation would take over from here.
  assert.equal(resumeProblem(stopped), null);
  assert.deepEqual(argsOf(budget, "benchmarkPeopleSearch:stopRun"), [
    { workspaceId: "w1", halt: true },
  ]);
  assert.equal(budget.env.get("BENCHMARK_HALTED_WORKSPACE_ID"), "w1");
});

test("a stopped cycle is continued, and never while its discovery is running or over budget", async () => {
  assert.match(
    resumeProblem({ ...heldRecord, ending: "timed-out" }) ?? "",
    /only a budget stop, an interruption or unreadable status/
  );
  assert.equal(
    resumeProblem({ ...heldRecord, ending: "status-unreadable" }),
    null
  );
  assert.match(
    resumeProblem({
      ...heldRecord,
      stop: { ...heldRecord.stop, monitorFailures: ["m1"] },
    }) ?? "",
    /not confirmed stopped/
  );
  // An earlier cycle too; it then ends fewer-cycles (tested below).
  assert.equal(resumeProblem({ ...heldRecord, plannedCycles: 2 }), null);
  // The match limit per query made cycle 1 the last.
  assert.equal(
    resumeProblem({
      ...heldRecord,
      plannedCycles: 2,
      queryLimitReached: { cycle: 1, limit: 100 },
    }),
    null
  );
  assert.match(
    resumeProblem({ ...heldRecord, cycles: [] }) ?? "",
    /never started/
  );

  // Discovery still running: refused before anything is resumed.
  const running = fakeDeployment(
    {},
    {
      "benchmarkPeopleSearch:runStatus": () =>
        status({ workflowId: "wf1", workflowState: "inProgress" }),
    }
  );
  await assert.rejects(
    resumeWorkspace(
      running.driver,
      heldRecord,
      hooks().value,
      options,
      fakeClock(T)
    ),
    WorkspaceRunError
  );
  assert.ok(
    !running
      .functionCalls()
      .includes("benchmarkPeopleSearch:resumeHeldWorkspace")
  );

  // Over budget already: nothing changes on the deployment.
  const spent = fakeDeployment({});
  await assert.rejects(
    resumeWorkspace(
      spent.driver,
      heldRecord,
      hooks([], () => {
        throw new BudgetStop("renidly:abc reached its approved credits.");
      }).value,
      options,
      fakeClock(T)
    ),
    BudgetStop
  );
  assert.deepEqual(spent.functionCalls(), [
    "benchmarkPeopleSearch:deploymentActivity",
  ]);
  assert.ok(!spent.calls.some((call) => call.args[1] === "set"));
});

test("the criteria hash covers each criterion's label and description", () => {
  const criterion = {
    kind: "required",
    category: "profile_fit",
    evidence: "either",
    weight: 5,
    terms: ["synthetic"],
    label: "Synthetic fit",
    description: "A synthetic profile fit.",
  };
  const base = hashCriteria([criterion]);
  assert.equal(hashCriteria([{ ...criterion }]), base);
  assert.notEqual(hashCriteria([{ ...criterion, label: "Another fit" }]), base);
  assert.notEqual(
    hashCriteria([{ ...criterion, description: "Another profile fit." }]),
    base
  );
});
