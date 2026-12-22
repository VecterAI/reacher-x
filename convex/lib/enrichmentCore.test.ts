import { beforeEach, expect, test, vi } from "vitest";
import { enrichLinkedInProfile, enrichTwitterProfile } from "./enrichmentCore";
import { normalizeTregUserProfile } from "../integrations/linkedin/tregNormalizers";

const generateObjectSpy = vi.fn(async () => ({
  object: {
    prospectType: "individual",
    title: "Baker",
    painPoints: [],
    finance: { found: false },
  },
}));

vi.mock("./ai", () => ({
  robustGenerateObject: (...args: unknown[]) =>
    (generateObjectSpy as (...a: unknown[]) => unknown)(...args),
}));

beforeEach(() => {
  generateObjectSpy.mockClear();
});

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

type CapturedGenerateCall = {
  system: string;
  prompt: string;
  schema: {
    shape: {
      painPoints: {
        description?: string;
        element: {
          shape: {
            pain: { description?: string };
            solution: { description?: string };
          };
        };
      };
    };
  };
};

function getLastGenerateCall(): CapturedGenerateCall {
  const calls = generateObjectSpy.mock.calls as unknown as Array<
    [CapturedGenerateCall]
  >;
  const last = calls.at(-1)?.[0];
  if (!last) {
    throw new Error("Expected robustGenerateObject to be called");
  }
  return last;
}

test("adapts enrichment prompt and schema for recruiting", async () => {
  await enrichTwitterProfile({
    profile: {
      name: "Alex",
      screen_name: "alex_ads",
      description: "Paid media lead",
    },
    evidencePosts: [],
    icps: [
      {
        title: "Senior Growth Marketer",
        description: "Hands-on Meta and Google ads operator",
        painPoints: ["Managed $50K+/mo ad spend", "Built tracking funnels"],
      },
    ],
    workspaceName: "Hiring Growth",
    useCaseKey: "recruiting",
    workspaceDescription: "Hiring our first performance marketer",
  });

  const call = getLastGenerateCall();
  expect(call.system).toContain("Experience & skills");
  expect(call.system).toContain("Why they fit");
  expect(call.system).toContain("never pitch a product");
  expect(call.system).toContain("Never invent fake product pitches");
  expect(call.prompt).toContain("USE CASE: Recruiting");
  expect(call.prompt).toContain("Hiring our first performance marketer");
  expect(call.prompt).toContain("Senior Growth Marketer");
  expect(call.prompt).toContain("Hands-on Meta and Google ads operator");
  expect(call.prompt).toContain(
    "Key criteria / signals: Managed $50K+/mo ad spend; Built tracking funnels"
  );
  expect(call.schema.shape.painPoints.description).toContain(
    "Experience & skills"
  );
  expect(call.schema.shape.painPoints.description).toContain("Why they fit");
  expect(call.schema.shape.painPoints.element.shape.pain.description).toContain(
    "Experience & skills"
  );
  expect(
    call.schema.shape.painPoints.element.shape.solution.description
  ).toContain("Why they fit");
});

test("adapts enrichment prompt and schema for investor outreach", async () => {
  await enrichLinkedInProfile({
    profile: { firstName: "Maya", lastName: "Lin", headline: "Seed Investor" },
    evidencePosts: [],
    icps: [],
    workspaceName: "Seed Raise",
    useCaseKey: "investor_outreach",
  });

  const call = getLastGenerateCall();
  expect(call.system).toContain("Investment focus");
  expect(call.system).toContain("Why you fit");
  expect(call.schema.shape.painPoints.element.shape.pain.description).toContain(
    "Investment focus"
  );
  expect(
    call.schema.shape.painPoints.element.shape.solution.description
  ).toContain("Why you fit");
});

test("preserves customer prospecting labels when useCaseKey is omitted", async () => {
  await enrichTwitterProfile({
    ...shared,
    profile: { name: "Sam", screen_name: "sam_ops", description: "Ops lead" },
  });

  const call = getLastGenerateCall();
  expect(call.system).toContain("What they need");
  expect(call.system).toContain("How you can help");
  expect(call.schema.shape.painPoints.element.shape.pain.description).toContain(
    "What they need"
  );
  expect(
    call.schema.shape.painPoints.element.shape.solution.description
  ).toContain("How you can help");
});
