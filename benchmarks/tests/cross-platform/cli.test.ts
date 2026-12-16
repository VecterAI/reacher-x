import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runLiveCrossPlatformStep } from "../../cross-platform/steps/live";

const tsx = createRequire(import.meta.url).resolve("tsx/cli");
const cli = fileURLToPath(
  new URL("../../cross-platform/cli.ts", import.meta.url)
);

async function runCli(cwd: string, args: readonly string[]) {
  return promisify(execFile)(process.execPath, [tsx, cli, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
  }).then(
    () => ({ code: 0, stderr: "" }),
    (error: { code: number; stderr: string }) => error
  );
}

test("--only rejects an empty contender list instead of selecting all contenders", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const args of [
    ["--live", "smoke", "--only"],
    ["--live", "smoke", "--only="],
    ["--live", "smoke", "--only", ","],
    ["--evaluate", "smoke", "--only", " , "],
  ]) {
    const res = await runCli(root, args);
    assert.equal(res.code, 1, args.join(" "));
    assert.match(res.stderr, /--only needs at least one contender ID/);
  }
});

test("the live runner rejects an explicit empty provider list", async () => {
  await assert.rejects(
    () =>
      runLiveCrossPlatformStep("/nonexistent-root", {
        step: "smoke",
        providers: [],
        secrets: {},
        approval: {
          step: "smoke",
          approvedAt: "2026-12-15T00:00:00Z",
          maxTotalUsd: 1,
        },
      }),
    /No contenders selected/
  );
});
