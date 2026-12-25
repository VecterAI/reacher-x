import { resolveBenchmarkRoot } from "../core/setup/env";
import { runCrossPlatformDryRun } from "./dryRun/dryRun";
import { readCrossPlatformConfig } from "./providers/outcome";
import { freezeCrossPlatformDataset, type FreezeStep } from "./setup/freeze";
import { PROVIDER_IDS, type ProviderId } from "./setup/schema";
import { evaluateCrossPlatformStep } from "./steps/evaluate";
import { runLiveCrossPlatformStep } from "./steps/live";
import {
  buildCrossPlatformPlan,
  formatCrossPlatformPlan,
  unitCostBound,
} from "./steps/plan";
import { publishCrossPlatformResults } from "./steps/publish";

type ParsedArgs = Readonly<{
  flags: Set<string>;
  values: Map<string, string>;
}>;

function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eqIndex = token.indexOf("=");
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      flags.add(key);
      values.set(key, token.slice(eqIndex + 1));
      continue;
    }
    const key = token.slice(2);
    flags.add(key);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      values.set(key, next);
      i += 1;
    }
  }
  return { flags, values };
}

function parseStepValue(
  raw: string | undefined,
  fallback: FreezeStep
): FreezeStep {
  if (!raw) return fallback;
  if (raw === "smoke" || raw === "main") return raw;
  throw new Error(`Invalid step "${raw}". Expected "smoke" or "main".`);
}

/**
 * Reads `--only`. Absent means every contender; present but empty (`--only`,
 * `--only=`, `--only ,`) is rejected so a typo never widens a paid run.
 */
function parseProviders(args: ParsedArgs): ProviderId[] | undefined {
  if (!args.flags.has("only")) return undefined;
  const requested = [
    ...new Set(
      (args.values.get("only") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  if (requested.length === 0) {
    throw new Error(
      `--only needs at least one contender ID. Expected one of: ${PROVIDER_IDS.join(", ")}.`
    );
  }
  const valid = new Set<string>(PROVIDER_IDS);
  for (const item of requested) {
    if (!valid.has(item)) {
      throw new Error(
        `Unknown contender "${item}". Expected one of: ${PROVIDER_IDS.join(", ")}.`
      );
    }
  }
  return requested as ProviderId[];
}

function printHelp(): void {
  console.log(
    [
      "Usage: tsx benchmarks/cross-platform/cli.ts <command> [options]",
      "",
      "Commands:",
      "  --dry-run                    Run offline synthetic check ($0).",
      "  --freeze [smoke|main]        Freeze private smoke (10) or main (85) dataset.",
      "  --plan [smoke|main]          Check free account balances and estimate spend.",
      "  --live <smoke|main>          Execute paid API calls (requires --approve <file>).",
      "  --evaluate <smoke|main>      Grade checkpoints and write private vendor previews.",
      "  --publish <smoke|main>       Write aggregate JSON and Markdown results.",
      "",
      "Options:",
      "  --seed <int>                 Deterministic seed for --freeze (default: 172).",
      "  --input <path>               Custom source dataset JSON path for --freeze.",
      "  --no-balances                Skip live free balance GET calls during --plan.",
      "  --approve <path>             Spend approval JSON path required for --live.",
      "  --only <p1,p2>               Comma-separated contender IDs for --live or --evaluate.",
      "  --allow-resume-ambiguous     Allow resuming past mid-flight started checkpoints.",
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { flags, values } = args;
  if (flags.size === 0 || flags.has("help")) {
    printHelp();
    return;
  }
  // Validated before anything else so a bad --only stops the run at once.
  const providers = parseProviders(args);

  const root = await resolveBenchmarkRoot();

  if (flags.has("dry-run")) {
    const result = await runCrossPlatformDryRun(root);
    console.log(result.markdown);
    console.log(`\nDry run saved locally to ${result.markdownPath}`);
    return;
  }

  if (flags.has("freeze")) {
    const rawStep = values.get("freeze");
    const seedRaw = values.get("seed");
    const seed = seedRaw ? Number(seedRaw) : 172;
    if (!Number.isInteger(seed)) {
      throw new Error(`Invalid --seed "${seedRaw}". Expected a whole number.`);
    }
    const sourcePath = values.get("input");
    const steps: FreezeStep[] = rawStep
      ? [parseStepValue(rawStep, "main")]
      : ["smoke", "main"];

    for (const step of steps) {
      const res = await freezeCrossPlatformDataset(root, {
        step,
        seed,
        sourcePath,
      });
      console.log(
        `Froze step=${res.step}: ${res.count} entities -> ${res.artifactPath} (sha256: ${res.sha256})`
      );
    }
    return;
  }

  if (flags.has("plan")) {
    const step = parseStepValue(values.get("plan"), "main");
    const plan = await buildCrossPlatformPlan(root, {
      step,
      readLiveBalances: !flags.has("no-balances"),
    });
    console.log(formatCrossPlatformPlan(plan));
    return;
  }

  if (flags.has("live")) {
    const step = parseStepValue(values.get("live"), "smoke");
    const approvalFilePath = values.get("approve");
    const config = readCrossPlatformConfig(process.env);
    const estimated = (providers ?? PROVIDER_IDS).filter(
      (id) => unitCostBound(id, config, "person").basis === "estimate"
    );
    if (estimated.length > 0) {
      console.log(
        `Note: spend caps for ${estimated.join(", ")} are checked against per-unit estimates, not provider-enforced limits, so a unit can cost more than it reserved.`
      );
    }
    const summary = await runLiveCrossPlatformStep(root, {
      step,
      approvalFilePath,
      providers,
      allowResumeAmbiguous: flags.has("allow-resume-ambiguous"),
    });
    console.log(
      `Live step=${summary.step} complete: executed=${summary.executedCount}, reused=${summary.reusedCount}, notSent=${summary.notSentCount}, failed=${summary.failedCount}, totalUsdSpent=$${summary.totalUsdSpent.toFixed(4)}, interrupted=${summary.interrupted}`
    );
    return;
  }

  if (flags.has("evaluate")) {
    const step = parseStepValue(values.get("evaluate"), "smoke");
    const evaluated = await evaluateCrossPlatformStep(root, {
      step,
      providers,
    });
    console.log(
      `Evaluated step=${evaluated.step}: ${evaluated.gradedResults.length} unit grades, ${evaluated.vendorPreviewPaths.length} private vendor previews written.`
    );
    return;
  }

  if (flags.has("publish")) {
    const step = parseStepValue(values.get("publish"), "smoke");
    const published = await publishCrossPlatformResults(root, { step });
    console.log(
      `Published aggregate results: ${published.markdownPath} and ${published.jsonPath}`
    );
    return;
  }

  printHelp();
  throw new Error("No recognized command supplied.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
