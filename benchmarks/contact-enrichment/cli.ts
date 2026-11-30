import { parseArgs } from "node:util";
import { dryRun } from "./dryRun/dryRun";

/**
 * `pnpm benchmark:contact` (issue #171). Only `--dry-run` exists so far: the
 * whole evaluation on synthetic data, with no network and no spend. The
 * freeze, live steps and publishing come with the live adapters.
 */
async function main() {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  if (!values["dry-run"]) {
    console.error(
      "Usage: pnpm benchmark:contact --dry-run\nThe freeze, live steps and --publish come with the live adapters (#171)."
    );
    process.exitCode = 1;
    return;
  }
  console.log((await dryRun()).markdown);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "The contact benchmark failed."
  );
  process.exitCode = 1;
});
