import { describe, expect, test } from "vitest";
import {
  CONTACT_KINDS,
  PEOPLE_GROUPS,
  getProviderRates,
  getWaterfallSteps,
} from "./contactEnrichmentBenchmark";

describe("contactEnrichmentBenchmark", () => {
  test("provider rates are ranked, bounded and match the published headline", () => {
    for (const kind of CONTACT_KINDS) {
      for (const { id } of PEOPLE_GROUPS) {
        const { rates, missing } = getProviderRates(kind, id);
        expect(rates.length + missing.length).toBe(6);
        for (const [index, row] of rates.entries()) {
          expect(row.found).toBeLessThanOrEqual(row.eligible);
          if (index > 0) {
            expect(rates[index - 1].rate).toBeGreaterThanOrEqual(row.rate);
          }
        }
      }
    }
    expect(getProviderRates("email", "all").rates[0]).toEqual({
      provider: "Renidly",
      found: 27,
      eligible: 90,
      rate: 30,
    });
    expect(getProviderRates("phone", "all").rates[0].provider).toBe("Apollo");
  });

  test("each waterfall step adds coverage and keeps earlier providers at the end", () => {
    for (const kind of CONTACT_KINDS) {
      const steps = getWaterfallSteps(kind);
      for (const [index, step] of steps.entries()) {
        expect(step.chain).toHaveLength(index + 1);
        expect(step.chain.at(-1)).toBe(steps[0].added);
        if (index > 0) {
          expect(step.coverage).toBeGreaterThan(steps[index - 1].coverage);
        }
      }
    }
    expect(getWaterfallSteps("email")[2].chain).toEqual([
      "Renidly",
      "Context.dev",
      "Sixtyfour",
    ]);
    expect(getWaterfallSteps("phone")[2].coverage).toBe(30);
  });
});
