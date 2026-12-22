import { describe, expect, it } from "vitest";
import {
  buildInitialSetupGenerationUserPrompt,
  buildSetupProfileRevisionUserPrompt,
} from "./setupGenerationCore";
import {
  buildProfileGenerationPrompt,
  buildProfileRevisionPrompt,
} from "../agents/prompts";

const sourceDescription =
  "ReacherX is an open-source agent that searches X and LinkedIn for relevant people. I am building it solo and need contributors who want to work on open source.";

describe("setup generation boundaries", () => {
  it("distinguishes inferred audiences from fabricated restrictions and buyer-shaped bios", () => {
    const prompt = buildProfileGenerationPrompt("customer_prospecting");
    expect(prompt).toContain("infer plausible roles and work contexts");
    expect(prompt).toContain("Respect explicit limits");
    expect(prompt).toContain("not one segment for every product benefit");
    expect(prompt).toContain("Bios describe the person's work");
    expect(prompt).toContain("not explain why the person is a good lead");
    expect(prompt).toContain("optional retrieval hints");
  });

  it("grounds the initial improvement in the full user-authored description", () => {
    const prompt = buildInitialSetupGenerationUserPrompt({
      seedDescription: sourceDescription,
      useCaseKey: "recruiting",
    });
    const system = buildProfileGenerationPrompt("recruiting");

    expect(prompt).toContain(sourceDescription);
    expect(prompt).toContain("Original user description (source of truth)");
    expect(system).toContain("Description Fidelity Rules (NON-NEGOTIABLE)");
    expect(system).toContain("Never invent, infer, exaggerate, or add");
    expect(system).not.toContain("2-3 sentences");
    expect(system).toContain("at least 2 strict posts");
    expect(system).toContain("at least 2 balanced posts");
    expect(system).toContain("at least 1 broad but accurate post");
    expect(system).toContain("Final qualification must verify");
    expect(system).toContain(
      "searchFilters contains only filters supported directly"
    );
    expect(system).toContain(
      "If a requested constraint has no searchFilters field"
    );
    expect(system).not.toContain("competitor_users");
    expect(system).toContain("Counterfactual check");
    expect(system).toContain("sourceQuote");
    expect(system).toContain(
      "concrete constraints the user states plainly in their own words"
    );
    expect(system).toContain(
      "A strong preference can have weight=5 without becoming required"
    );
  });

  it("treats plainly stated constraints as required while keeping hedged and inferred traits preferred", () => {
    const generationSystem = buildProfileGenerationPrompt("recruiting");
    const revisionSystem = buildProfileRevisionPrompt("recruiting");

    for (const system of [generationSystem, revisionSystem]) {
      expect(system).toContain(
        "location, language, years of experience, seniority"
      );
      expect(system).toContain('"ideally", "preferably", "bonus if"');
      expect(system).toContain("traits you infer that the user did not state");
      expect(system).toContain(
        'Find software engineers based in London with at least 5 years of experience" makes software engineering, London location, and 5+ years of experience required.'
      );
      expect(system).toContain(
        'Find software engineers, ideally in London, bonus if they speak French" keeps software engineering required and marks London and French as preferred.'
      );
      expect(system).toContain(
        "Use kind=exclusion only for exclusions explicitly stated by the user."
      );
      expect(system).toContain(
        "Write every exclusion criterion's label and description affirmatively as the excluded trait itself"
      );
      expect(system).toContain(
        "qualification rejects a prospect when verdict=matched on an exclusion criterion."
      );
    }
  });

  it("asks an ICP revision for profiles only", () => {
    const prompt = buildSetupProfileRevisionUserPrompt({
      seedDescription: sourceDescription,
      currentImprovedDescription: sourceDescription,
      currentProfiles: [
        {
          title: "React contributors",
          description: "Developers looking for open-source projects.",
          painPoints: ["Want a meaningful project"],
          channels: ["X/Twitter"],
        },
      ],
      revisionFeedback: "Remove React Native and focus on Next.js.",
      useCaseKey: "recruiting",
    });
    const system = buildProfileRevisionPrompt("recruiting");

    expect(prompt).toContain(
      "Current improved description (context only; do not edit or return it)"
    );
    expect(prompt).toContain("Do not return a description field.");
    expect(system).toContain("Return profiles and targetingSpec only.");
    expect(system.toLowerCase()).toContain(
      "do not write, summarize, improve, replace"
    );
  });
});
