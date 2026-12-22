import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { liveTransport, recordingTransport } from "../core/calls/http";
import { FileCheckpointStore } from "../core/execution/checkpoints";
import { keyFingerprint } from "../core/execution/spend";
import { systemClock } from "../core/execution/workspaceRun";
import {
  readBenchmarkEnvironment,
  resolveBenchmarkRoot,
} from "../core/setup/env";
import type { JsonValue } from "../core/setup/manifest";
import { tregAccount } from "../core/steps/balances";
import { dryRun } from "./dryRun/dryRun";
import { providerById } from "./providers/catalog";
import { liveLookup } from "./providers/live";
import {
  CONTACT_ANCHORS_PATH,
  CONTACT_INPUT_DIR,
  CONTACT_PRIVATE_DIR,
  CONTACT_STAGES,
  freezeDataset,
  loadFrozenDataset,
  saveFrozenDataset,
  type ContactStage,
} from "./setup/freeze";
import {
  approvalPath,
  contactApprovalSchema,
  frozenCreditsPerKind,
  lookupRunId,
  runLiveStage,
  stageBudget,
} from "./steps/live";
import { prospectRecord, resolveShortLink } from "./setup/prospects";
import { CONTACT_KINDS, type ContactKind } from "./setup/schema";
import { frozenCreditsPerLookup, planStage, renderPlan } from "./steps/plan";
import { liveVerifiers } from "./validation/live";

const USAGE = `Usage:
  pnpm benchmark:contact --dry-run
  pnpm benchmark:contact --import-prospects
  pnpm benchmark:contact --freeze --seed <n>
  pnpm benchmark:contact --plan <smoke|pilot|main>
  pnpm benchmark:contact --live <smoke|pilot|main>`;

const ALL_PROVIDERS = [
  "renidly",
  "context",
  "apollo",
  "crustdata",
  "sixtyfour",
  "clay",
];

const PROSPECTS_EXPORT = `${CONTACT_PRIVATE_DIR}/raw/dev-prospects.jsonl`;
const PROSPECTS_INPUT = `${CONTACT_INPUT_DIR}/dev-prospects.json`;

/**
 * Maps the private export of the development deployment's prospects
 * (`npx convex data prospects --format jsonl`) to an input file; prints
 * counts per bucket only. X short links are resolved one at a time.
 */
async function importProspects(root: string) {
  const store = new FileCheckpointStore(root, "ce-freeze");
  const text = await store.readPrivate(PROSPECTS_EXPORT);
  if (text === null) throw new Error(`No export at ${PROSPECTS_EXPORT}.`);
  const records: NonNullable<Awaited<ReturnType<typeof prospectRecord>>>[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim().startsWith("{")) continue;
    let document: unknown;
    try {
      document = JSON.parse(line);
    } catch {
      // The parser quotes the text around a bad token: the line number only.
      throw new Error(`Line ${index + 1} of the export is not JSON.`);
    }
    const record = await prospectRecord(document, (url) =>
      resolveShortLink(url)
    );
    if (record) records.push(record);
  }
  await store.withLock(() =>
    store.writePrivate(PROSPECTS_INPUT, JSON.stringify(records))
  );
  const counts = new Map<string, number>();
  for (const record of records)
    counts.set(
      record.personaBucket,
      (counts.get(record.personaBucket) ?? 0) + 1
    );
  console.info(
    [
      `Wrote ${records.length} candidate records to ${PROSPECTS_INPUT} (before dedupe).`,
      ...[...counts].sort().map(([bucket, count]) => `  ${bucket}: ${count}`),
    ].join("\n")
  );
}

/** Reads the private inputs and anchors, freezes the 120, and prints counts only. */
async function freeze(root: string, seed: number) {
  const store = new FileCheckpointStore(root, "ce-freeze");
  const files = (await readdir(join(root, CONTACT_INPUT_DIR)))
    .filter((file) => file.endsWith(".json"))
    .sort();
  const inputs = [];
  for (const file of files) {
    const text = await store.readPrivate(`${CONTACT_INPUT_DIR}/${file}`);
    if (text !== null) inputs.push({ file, text });
  }
  const frozen = freezeDataset({
    inputs,
    anchorsText: await store.readPrivate(CONTACT_ANCHORS_PATH),
    seed,
    frozenAt: new Date().toISOString(),
  });
  await store.withLock(() => saveFrozenDataset(store, frozen));
  console.info(
    [
      `Frozen ${frozen.people.length} people and ${frozen.anchors.length} anchors from ${frozen.sources.length} input file(s).`,
      `Dataset SHA-256: ${frozen.datasetSha256}`,
    ].join("\n")
  );
}

const required =
  (environment: Record<string, string | undefined>) => (name: string) => {
    const value = environment[name]?.trim();
    if (!value) throw new Error(`Set ${name} before a live stage.`);
    return value;
  };

/**
 * CONTACT_PROVIDER_KINDS limits some providers to some kinds in the plan's
 * approval, for accounts that cannot do the rest: `clay:email,crustdata:email`.
 */
const providerKindsOf = (environment: Record<string, string | undefined>) => {
  const kinds: Record<string, ContactKind[]> = {};
  for (const entry of (environment.CONTACT_PROVIDER_KINDS ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)) {
    const [id, kind] = entry.split(":");
    if (
      !id ||
      !ALL_PROVIDERS.includes(id) ||
      !CONTACT_KINDS.includes(kind as ContactKind)
    )
      throw new Error(
        `CONTACT_PROVIDER_KINDS has "${entry}"; use provider:kind, such as clay:email.`
      );
    kinds[id] = [...(kinds[id] ?? []), kind as ContactKind];
  }
  return Object.keys(kinds).length ? kinds : undefined;
};

/** Context.dev answers in `ultra` mode unless CONTACT_CONTEXT_MODE=fast. */
const contextModeOf = (environment: Record<string, string | undefined>) =>
  environment.CONTACT_CONTEXT_MODE === "fast" ? "fast" : "ultra";

/** Clay's routines that are set; null when neither is. */
const clayRoutinesOf = (environment: Record<string, string | undefined>) => {
  const emailRoutineId = environment.CLAY_EMAIL_ROUTINE_ID?.trim() || undefined;
  const phoneRoutineId = environment.CLAY_PHONE_ROUTINE_ID?.trim() || undefined;
  return emailRoutineId || phoneRoutineId
    ? { emailRoutineId, phoneRoutineId }
    : null;
};

// The environment variable that holds each kind's Clay routine.
const CLAY_ROUTINE_ENV: Readonly<Record<ContactKind, string>> = {
  email: "CLAY_EMAIL_ROUTINE_ID",
  phone: "CLAY_PHONE_ROUTINE_ID",
};

/**
 * How each provider is asked for a kind, so a lookup is reused only for the
 * same question. A Clay lookup names only its own kind's routine: adding a
 * phone routine keeps finished email lookups, changing the email one does not.
 */
const variantOf =
  (environment: Record<string, string | undefined>) =>
  (id: string, kind: ContactKind) => {
    if (id === "context") return `mode:${contextModeOf(environment)}`;
    if (id === "clay") {
      const routineId = environment[CLAY_ROUTINE_ENV[kind]]?.trim();
      return routineId ? `routine:${routineId}` : "";
    }
    return "";
  };

// The key each provider needs, checked before a stage starts.
const KEY_OF: Readonly<Record<string, string>> = {
  renidly: "LINKDAPI_API_KEY",
  context: "CONTEXT_DEV_API_KEY",
  clay: "CLAY_API_KEY",
  apollo: "TREG_TOKEN",
  crustdata: "TREG_TOKEN",
  sixtyfour: "TREG_TOKEN",
};

async function plan(root: string, stage: ContactStage) {
  const environment = await readBenchmarkEnvironment(root);
  const need = required(environment);
  const frozenStore = new FileCheckpointStore(root, "ce-freeze");
  const frozen = await loadFrozenDataset(frozenStore);
  const store = new FileCheckpointStore(root, lookupRunId(frozen));
  const kinds = providerKindsOf(environment);
  const result = await planStage({
    store,
    frozen,
    stage,
    providers: ALL_PROVIDERS,
    kinds,
    contextMode: contextModeOf(environment),
    variantOf: variantOf(environment),
  });
  console.info(
    renderPlan(
      result,
      { treg: `treg:${keyFingerprint(need("TREG_TOKEN"))}` },
      {
        renidly: frozenCreditsPerLookup(frozen, "renidly", kinds?.renidly),
        context: frozenCreditsPerLookup(
          frozen,
          "context",
          kinds?.context,
          contextModeOf(environment)
        ),
        clay: frozenCreditsPerLookup(frozen, "clay", kinds?.clay),
      }
    )
  );
}

async function live(root: string, stage: ContactStage) {
  const environment = await readBenchmarkEnvironment(root);
  const need = required(environment);
  const frozen = await loadFrozenDataset(
    new FileCheckpointStore(root, "ce-freeze")
  );
  const store = new FileCheckpointStore(root, lookupRunId(frozen));
  const approvalText = await store.readPrivate(approvalPath(stage));
  if (approvalText === null)
    throw new Error(
      `No approval for this stage. Run --plan ${stage} and save the approval to ${approvalPath(stage)}.`
    );
  const approval = contactApprovalSchema.parse(JSON.parse(approvalText));
  const clayRoutines = clayRoutinesOf(environment);
  // Clay needs a routine for each kind the approval runs it for, and only those.
  if (approval.providers.includes("clay")) {
    const missing = (approval.kinds?.clay ?? CONTACT_KINDS)
      .filter((kind) => !clayRoutines?.[`${kind}RoutineId`])
      .map((kind) => CLAY_ROUTINE_ENV[kind]);
    if (missing.length)
      throw new Error(
        `The approval runs Clay but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set. Leave Clay out, limit its kinds or set its routines.`
      );
  }
  // Every key the stage needs, before anything starts: a key missing mid-run
  // would hold a unit for review.
  for (const id of approval.providers) need(KEY_OF[id]!);
  need("TREG_TOKEN");
  const secrets = Object.fromEntries(
    ["TREG_TOKEN", "LINKDAPI_API_KEY", "CONTEXT_DEV_API_KEY", "CLAY_API_KEY"]
      .filter((name) => environment[name]?.trim())
      .map((name) => [name, environment[name]!.trim()])
  );
  // Balance reads are not recorded; every provider and verifier exchange is,
  // privately, for review.
  const balances = liveTransport();
  let saved = 0;
  const transport = recordingTransport(liveTransport(), async (exchange) => {
    saved += 1;
    await store.saveResult(
      `x-${stage}-${Date.now()}-${saved}`,
      JSON.parse(JSON.stringify(exchange)) as JsonValue
    );
  });
  const treg = tregAccount(need("TREG_TOKEN"), balances);
  const controller = new AbortController();
  const stop = () => {
    if (!controller.signal.aborted)
      console.error(
        "Stopping after the current call; a lookup still waiting on its provider is held for review. Run the same command again to continue."
      );
    controller.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const result = await store.withLock(() =>
      runLiveStage({
        store,
        frozen,
        stage,
        approval,
        lookup: liveLookup({
          transport,
          balances,
          secrets,
          clock: systemClock,
          signal: controller.signal,
          contextMode: contextModeOf(environment),
          clay: clayRoutines && {
            ...clayRoutines,
            creditsPerRun: {
              email: frozenCreditsPerKind(frozen, "clay", "email"),
              phone: frozenCreditsPerKind(frozen, "clay", "phone"),
            },
          },
        }),
        verifiers: liveVerifiers({ transport, secrets }),
        budget: stageBudget(store, stage, approval, [treg]),
        // Only Treg is read as a balance; credit providers are metered.
        accountsOf: (id) =>
          providerById(id).transport === "treg" ? [treg.accountId] : [],
        verifierAccounts: [treg.accountId],
        contextMode: contextModeOf(environment),
        variantOf: variantOf(environment),
        signal: controller.signal,
      })
    );
    if (result.stopped) {
      console.error(result.stopped);
      process.exitCode = 1;
      return;
    }
    console.info(result.markdown);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

const stageOf = (value: string | undefined): ContactStage => {
  if (value && value in CONTACT_STAGES) return value as ContactStage;
  throw new Error(`Name a stage: smoke, pilot or main.\n${USAGE}`);
};

/**
 * `pnpm benchmark:contact` (issue #171): the dry run on synthetic data, the
 * freeze of the real dataset, a stage's spend plan and the live stages.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "import-prospects": { type: "boolean", default: false },
      freeze: { type: "boolean", default: false },
      seed: { type: "string" },
      plan: { type: "string" },
      live: { type: "string" },
    },
    strict: true,
  });
  const root = resolveBenchmarkRoot();
  const chosen = [
    values["dry-run"],
    values["import-prospects"],
    values.freeze,
    values.plan !== undefined,
    values.live !== undefined,
  ].filter(Boolean).length;
  if (chosen !== 1) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (values["dry-run"]) {
    console.info((await dryRun()).markdown);
    return;
  }
  if (values["import-prospects"]) {
    await importProspects(root);
    return;
  }
  if (values.freeze) {
    const seed = Number(values.seed);
    if (!values.seed || !Number.isSafeInteger(seed) || seed < 0)
      throw new Error(`--freeze needs --seed <n>.\n${USAGE}`);
    await freeze(root, seed);
    return;
  }
  if (values.plan !== undefined) {
    await plan(root, stageOf(values.plan));
    return;
  }
  await live(root, stageOf(values.live));
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "The contact benchmark failed."
  );
  process.exitCode = 1;
});
