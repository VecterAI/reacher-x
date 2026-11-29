import { z } from "zod";
import { RunnerStateError } from "../../core/execution/checkpoints";
import type { FileCheckpointStore } from "../../core/execution/checkpoints";
import { seededRandom, shuffled } from "../../core/random";
import {
  hashBytes,
  identifierSchema,
  sha256Schema,
} from "../../core/setup/manifest";
import { timestampSchema } from "../../core/types";
import { PROVIDERS } from "../providers/catalog";
import { datasetDigest, stratifiedDataset } from "./dataset";
import {
  PEOPLE_PER_BUCKET,
  PERSONA_BUCKETS,
  anchorSchema,
  personSchema,
  type Anchor,
  type Person,
} from "./schema";

/**
 * Issue #171, `--freeze`: the 120 people and the anchors, fixed before any
 * lookup. Inputs are real people, so they and the frozen file stay in the
 * ignored private folder; only counts and digests are ever printed.
 */
export const CONTACT_PRIVATE_DIR = "benchmarks/.local/contact-enrichment";
export const CONTACT_INPUT_DIR = `${CONTACT_PRIVATE_DIR}/inputs`;
export const CONTACT_ANCHORS_PATH = `${CONTACT_PRIVATE_DIR}/anchors.json`;
export const CONTACT_FROZEN_PATH = `${CONTACT_PRIVATE_DIR}/frozen/dataset.json`;

// Each stage widens the one before, so a person's lookups run once and a
// later stage reuses them.
export const CONTACT_STAGES = { smoke: 10, pilot: 100, main: 120 } as const;
export type ContactStage = keyof typeof CONTACT_STAGES;

const sourceSchema = z.strictObject({
  file: z.string().regex(/^[a-zA-Z0-9_.-]+\.json$/),
  records: z.number().int().nonnegative(),
  sha256: sha256Schema,
});

export const frozenDatasetSchema = z.strictObject({
  frozenAt: timestampSchema,
  seed: z.number().int().nonnegative().safe(),
  people: z
    .array(personSchema)
    .length(PEOPLE_PER_BUCKET * PERSONA_BUCKETS.length),
  anchors: z.array(anchorSchema),
  // Stage order: the first 10 are the smoke set, the first 100 the pilot.
  order: z.array(identifierSchema),
  sources: z.array(sourceSchema).min(1),
  // Prices as they stood at the freeze; the live run reports actual charges.
  prices: z.array(
    z.strictObject({ providerId: z.string(), pricing: z.unknown() })
  ),
  datasetSha256: sha256Schema,
});
export type FrozenDataset = z.infer<typeof frozenDatasetSchema>;

/** An input file: an array of records, or an export with a `records` array. */
function inputRecords(text: string, file: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Input ${file} is not JSON.`);
  }
  const records = Array.isArray(parsed)
    ? parsed
    : z.object({ records: z.array(z.unknown()) }).safeParse(parsed).data
        ?.records;
  if (!records)
    throw new Error(
      `Input ${file} must be an array of people or have a records array.`
    );
  return records;
}

/**
 * Bucket by bucket in turn, anchors first within their bucket, the rest in
 * seeded order: the smoke set covers every bucket and includes anchors.
 */
export function stageOrder(
  people: readonly Person[],
  anchors: readonly Anchor[],
  seed: number
) {
  const anchored = new Set(anchors.map((anchor) => anchor.personId));
  const random = seededRandom(seed);
  const queues = PERSONA_BUCKETS.map((bucket) => {
    const inBucket = shuffled(
      people.filter((person) => person.personaBucket === bucket),
      random
    );
    return [
      ...inBucket.filter((person) => anchored.has(person.id)),
      ...inBucket.filter((person) => !anchored.has(person.id)),
    ];
  });
  const order: string[] = [];
  while (queues.some((queue) => queue.length))
    for (const queue of queues) {
      const next = queue.shift();
      if (next) order.push(next.id);
    }
  return order;
}

/** Pure: the frozen dataset from the input files' text, so tests need no disk. */
export function freezeDataset(args: {
  inputs: readonly { file: string; text: string }[];
  anchorsText: string | null;
  seed: number;
  frozenAt: string;
}): FrozenDataset {
  if (!args.inputs.length)
    throw new Error(`No input files in ${CONTACT_INPUT_DIR}.`);
  const sources = args.inputs.map(({ file, text }) => ({
    file,
    text,
    records: inputRecords(text, file),
  }));
  const anchorRecords =
    args.anchorsText === null
      ? []
      : inputRecords(args.anchorsText, "anchors.json");
  const anchors = anchorRecords.map((record, index) => {
    const parsed = anchorSchema.safeParse(record);
    if (!parsed.success)
      throw new Error(
        `Anchor ${index}: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`
      );
    return parsed.data;
  });
  if (new Set(anchors.map((anchor) => anchor.personId)).size !== anchors.length)
    throw new Error("Two anchors name the same person.");
  const people = stratifiedDataset(
    sources.flatMap((source) => source.records),
    args.seed,
    PEOPLE_PER_BUCKET,
    new Set(anchors.map((anchor) => anchor.personId))
  );
  return frozenDatasetSchema.parse({
    frozenAt: args.frozenAt,
    seed: args.seed,
    people,
    anchors,
    order: stageOrder(people, anchors, args.seed),
    sources: sources.map(({ file, text, records }) => ({
      file,
      records: records.length,
      sha256: hashBytes(text),
    })),
    prices: PROVIDERS.map((spec) => ({
      providerId: spec.id,
      pricing: spec.pricing,
    })),
    datasetSha256: datasetDigest(people, anchors),
  });
}

/** The people of a stage, in stage order. */
export function stagePeople(frozen: FrozenDataset, stage: ContactStage) {
  const byId = new Map(frozen.people.map((person) => [person.id, person]));
  return frozen.order
    .slice(0, CONTACT_STAGES[stage])
    .map((id) => byId.get(id)!);
}

/** Writes the freeze once; an existing freeze must be moved to held/ first. */
export async function saveFrozenDataset(
  store: FileCheckpointStore,
  frozen: FrozenDataset
) {
  if ((await store.readPrivate(CONTACT_FROZEN_PATH)) !== null)
    throw new RunnerStateError(
      `${CONTACT_FROZEN_PATH} already exists. Move it to held/ to freeze again.`
    );
  await store.writePrivate(CONTACT_FROZEN_PATH, JSON.stringify(frozen));
}

/** The freeze, with its digest and stage order checked again. */
export async function loadFrozenDataset(store: FileCheckpointStore) {
  const text = await store.readPrivate(CONTACT_FROZEN_PATH);
  if (text === null)
    throw new RunnerStateError(
      "No frozen dataset. Freeze it first with pnpm benchmark:contact --freeze."
    );
  const frozen = frozenDatasetSchema.parse(JSON.parse(text));
  if (datasetDigest(frozen.people, frozen.anchors) !== frozen.datasetSha256)
    throw new RunnerStateError(
      "The frozen dataset's digest does not match its contents."
    );
  // The order is derived, so it must be exactly what the seed gives: a
  // swapped pair would put another person in a stage under the same IDs.
  if (
    stageOrder(frozen.people, frozen.anchors, frozen.seed).join() !==
    frozen.order.join()
  )
    throw new RunnerStateError(
      "The frozen stage order is not the one its seed gives."
    );
  return frozen;
}
