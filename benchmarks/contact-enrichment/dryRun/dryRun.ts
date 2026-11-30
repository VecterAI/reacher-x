import { renderContactReport } from "../analysis/report";
import { evaluate, runLookups } from "../steps/evaluate";
import {
  syntheticAnchors,
  syntheticLookup,
  syntheticPeople,
  syntheticVerifiers,
} from "./synthetic";

/** The whole evaluation on synthetic data: no network, no spend. */
export async function dryRun() {
  const people = syntheticPeople();
  const anchors = syntheticAnchors(people);
  const outcomes = await runLookups(people, syntheticLookup);
  const report = await evaluate({
    runId: "ce-dry-run",
    mode: "dry-run",
    people,
    anchors,
    outcomes,
    verifiers: syntheticVerifiers,
  });
  return { report, outcomes, markdown: renderContactReport(report) };
}
