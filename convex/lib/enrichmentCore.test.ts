import { expect, test, vi } from "vitest";
import { enrichLinkedInProfile, enrichTwitterProfile } from "./enrichmentCore";
import { normalizeTregUserProfile } from "../integrations/linkedin/tregNormalizers";

vi.mock("./ai", () => ({
  robustGenerateObject: async () => ({
    object: {
      prospectType: "individual",
      title: "Baker",
      painPoints: [],
      finance: { found: false },
    },
  }),
}));

const shared = { evidencePosts: [], icps: [], workspaceName: "Demo" };
const shortBio =
  "Baker. Writing about small shops and their biggest obstacle to";
const fullBio = `${shortBio} growth.\n\nI ran a bakery for 10 years and now help others open theirs.`;

test.each([
  ["the extended bio is longer", shortBio, fullBio, fullBio],
  ["the extended bio is shorter", fullBio, shortBio, fullBio],
  ["there is no extended bio", shortBio, undefined, shortBio],
])(
  "stores the full X bio when %s",
  async (_, description, extendedBio, bio) => {
    const result = await enrichTwitterProfile({
      ...shared,
      profile: { name: "Test Baker", screen_name: "test_baker", description },
      extendedBio,
    });

    expect(result).toMatchObject({
      enrichmentStatus: "enriched",
      briefIntro: bio,
    });
  }
);

test("stores the full LinkedIn bio next to a short description", async () => {
  const { profile } = normalizeTregUserProfile({
    publicIdentifier: "test-baker",
    description: shortBio,
    about: fullBio,
  });

  const result = await enrichLinkedInProfile({
    ...shared,
    profile: { ...profile },
  });

  expect(result).toMatchObject({
    enrichmentStatus: "enriched",
    briefIntro: fullBio,
  });
});
