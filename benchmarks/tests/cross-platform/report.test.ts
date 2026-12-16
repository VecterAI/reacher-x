import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PersonalDataError } from "../../core/analysis/publish";
import {
  assertCrossPlatformReportSafe,
  renderCrossPlatformMarkdown,
  type PublicCrossPlatformReport,
} from "../../cross-platform/analysis/report";
import { runCrossPlatformDryRun } from "../../cross-platform/dryRun/dryRun";

test("dryRun completes offline end-to-end and outputs track-separated PII-safe report", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-dryrun-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const res = await runCrossPlatformDryRun(root, "2026-12-15T00:00:00Z");
  assert.equal(res.report.runId, "dry-run");
  assert.equal(res.report.isSynthetic, true);
  assert.equal(res.report.peopleTrack.entityCount, 7);
  assert.equal(res.report.companyTrack.entityCount, 3);
  assert.ok(res.markdown.includes("Track 1: People (7 entities)"));
  assert.ok(res.markdown.includes("Track 2: Companies (3 entities)"));
  assert.ok(res.markdown.includes("people-only"));
  assert.ok(
    !res.markdown.includes("\u2014"),
    "Markdown must never contain em dashes."
  );

  const savedMd = await readFile(join(root, res.markdownPath), "utf8");
  assert.equal(savedMd, res.markdown);
});

test("assertCrossPlatformReportSafe rejects personal fields, URLs, emails, and unapproved labels", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { report } = await runCrossPlatformDryRun(root, "2026-12-15T00:00:00Z");
  assert.doesNotThrow(() => assertCrossPlatformReportSafe(report));
  assert.ok(renderCrossPlatformMarkdown(report).length > 100);

  const injectedExtra = {
    ...report,
    extraNote: "https://www.linkedin.com/in/alice",
  } as unknown as PublicCrossPlatformReport;
  assert.throws(() => assertCrossPlatformReportSafe(injectedExtra));

  const badLabel = {
    ...report,
    peopleTrack: {
      ...report.peopleTrack,
      contenders: report.peopleTrack.contenders.map((c, idx) =>
        idx === 0 ? { ...c, contenderLabel: "alice@example.com" } : c
      ),
    },
  } as PublicCrossPlatformReport;
  assert.throws(
    () => assertCrossPlatformReportSafe(badLabel),
    PersonalDataError
  );
});

test("overview chart shows executed/eligible units and marks partial rows", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reacherx-xp-units-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { report } = await runCrossPlatformDryRun(root, "2026-12-15T00:00:00Z");
  const partial: PublicCrossPlatformReport = {
    ...report,
    peopleTrack: {
      ...report.peopleTrack,
      contenders: report.peopleTrack.contenders.map((c) =>
        c.contenderId === "exa"
          ? {
              ...c,
              overall: {
                ...c.overall,
                executedCalls: 1,
                notSentCount: c.overall.executedCalls - 1,
              },
            }
          : c
      ),
    },
  };
  const markdown = renderCrossPlatformMarkdown(partial);
  const exaLine = markdown
    .split("\n")
    .find((line) => /^\s+exa\s/.test(line) && line.includes("/hit"));
  assert.ok(exaLine?.includes("1/7 (partial)"), exaLine);
  const treg = markdown
    .split("\n")
    .find((line) => /^\s+treg\s/.test(line) && line.includes("/hit"));
  assert.ok(treg?.includes("7/7") && !treg.includes("partial"), treg);
});
