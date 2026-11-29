import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { FileCheckpointStore } from "../core/execution/checkpoints";
import { dryRun } from "./dryRun/dryRun";
import {
  CONTACT_ANCHORS_PATH,
  CONTACT_INPUT_DIR,
  freezeDataset,
  saveFrozenDataset,
} from "./setup/freeze";

const USAGE = `Usage:
  pnpm benchmark:contact --dry-run
  pnpm benchmark:contact --freeze --seed <n>`;

/** Reads the private inputs and anchors, freezes the 120, and prints counts only. */
async function freeze(seed: number) {
  const root = process.cwd();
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
  await saveFrozenDataset(store, frozen);
  console.info(
    [
      `Frozen ${frozen.people.length} people and ${frozen.anchors.length} anchors from ${frozen.sources.length} input file(s).`,
      `Dataset SHA-256: ${frozen.datasetSha256}`,
    ].join("\n")
  );
}

/**
 * `pnpm benchmark:contact` (issue #171): the dry run on synthetic data, and
 * the freeze of the real dataset. The live stages come next.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      freeze: { type: "boolean", default: false },
      seed: { type: "string" },
    },
    strict: true,
  });
  if (values["dry-run"] && !values.freeze) {
    console.info((await dryRun()).markdown);
    return;
  }
  if (values.freeze && !values["dry-run"]) {
    const seed = Number(values.seed);
    if (!values.seed || !Number.isSafeInteger(seed) || seed < 0)
      throw new Error(`--freeze needs --seed <n>.\n${USAGE}`);
    await freeze(seed);
    return;
  }
  console.error(USAGE);
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "The contact benchmark failed."
  );
  process.exitCode = 1;
});
