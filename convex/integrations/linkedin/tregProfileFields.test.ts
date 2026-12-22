import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionCtx } from "../../_generated/server";
import type { Doc } from "../../_generated/dataModel";
import { extractAvatarUrl } from "../../lib/prospectIdentityCore";
import { collectQualificationDiscoveryEvidence } from "../../lib/qualificationDiscoveryEvidenceCore";
import { sanitizeProspectDataForWorkflow } from "../../lib/workflowSafeProspect";
import {
  normalizeTregCompany,
  normalizeTregPeopleSearchPage,
  normalizeTregUserProfile,
} from "./tregNormalizers";
import { fetchTregLinkedInProfile } from "./tregOperations";

const PHOTO =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displayphoto-shrink_800_800/0/1";
const BANNER =
  "https://media.licdn.com/dms/image/v2/TEST/profile-displaybackgroundimage/0/1";
const PLACEHOLDER = "https://static.licdn.com/aero-v1/sc/h/test";
const URL = "https://www.linkedin.com/in/test-person";

/** Harvestapi's profile shape, with a made-up person. */
const HARVEST = {
  element: {
    id: "ACoAATEST",
    publicIdentifier: "test-person",
    linkedinUrl: URL,
    firstName: "Test",
    lastName: "Person",
    headline: "Building made-up things",
    about: "A made-up bio.",
    followerCount: 120,
    connectionsCount: 80,
    photo: PHOTO,
    profilePicture: { url: PHOTO, sizes: [] },
    coverPicture: { url: BANNER, sizes: [] },
    experience: [
      {
        position: "Founder",
        companyName: "Test Company",
        companyLogo: { url: PHOTO, sizes: [] },
      },
    ],
  },
  status: 200,
};

/** Treg's routed answer: a few fields, and the vendor's answer in `raw`. */
function routed(raw: unknown, output: object = {}) {
  return {
    output: {
      full_name: "Test Person",
      first_name: "Test",
      last_name: "Person",
      headline: "Building made-up things",
      title: "Founder",
      company: "Test Company",
      linkedin_url: URL,
      followers: 120,
      connections: 80,
      ...output,
    },
    raw,
    _treg: { served_by: "test" },
  };
}

const COMPLETE = {
  profile: {
    username: "test-person",
    urn: "urn:li:fsd_profile:ACoAATEST",
    firstName: "Test",
    lastName: "Person",
    headline: "Building made-up things",
    profilePicture: PHOTO,
    position: [
      { title: "Founder", companyName: "Test Company", companyLogo: PHOTO },
    ],
  },
  supplemental: {
    backgroundImageUrl: BANNER,
    followerCount: 120,
    connectionsCount: 80,
  },
};

describe("LinkedIn profile fields from treg", () => {
  it.each([
    ["harvestapi", HARVEST],
    ["a routed answer", routed(HARVEST)],
  ])("reads photo, banner, name and headline from %s", (_name, raw) => {
    expect(normalizeTregUserProfile(raw)).toMatchObject(COMPLETE);
  });

  it("reads anyapi, which has a photo but no banner", () => {
    const { profile, supplemental } = normalizeTregUserProfile(
      routed({
        output: {
          found: true,
          data: {
            name: "Test Person",
            avatarUrl: PHOTO,
            experience: [{ company: "Test Company" }],
          },
        },
      })
    );
    expect(profile).toMatchObject({
      username: "test-person",
      firstName: "Test",
      headline: "Building made-up things",
      profilePicture: PHOTO,
      position: [{ companyName: "Test Company" }],
    });
    expect(supplemental.backgroundImageUrl).toBeUndefined();
  });

  it("reads brightdata, which answers with a list", () => {
    const { profile, supplemental } = normalizeTregUserProfile(
      routed([
        { name: "Test Person", avatar: PHOTO, banner_image: BANNER, url: URL },
      ])
    );
    expect(profile.profilePicture).toBe(PHOTO);
    expect(supplemental.backgroundImageUrl).toBe(BANNER);
  });

  it("reads headline, job and school from brightdata", () => {
    const { profile } = normalizeTregUserProfile([
      {
        name: "Test Person",
        position: "Building made-up things",
        experience: [
          {
            title: "Founder",
            company: "Test Company",
            company_logo_url: PHOTO,
            start_date: "Feb 2014",
            end_date: "Present",
          },
        ],
        education: [
          {
            title: "Test School",
            start_year: "1994",
            end_year: "1996",
            institute_logo_url: PHOTO,
          },
        ],
      },
    ]);
    expect(profile).toMatchObject({
      headline: "Building made-up things",
      position: [
        {
          title: "Founder",
          companyLogo: PHOTO,
          start: { year: 2014, month: 2 },
        },
      ],
      educations: [
        {
          schoolName: "Test School",
          schoolLogo: PHOTO,
          start: { year: 1994 },
          end: { year: 1996 },
        },
      ],
    });
  });

  it("keeps the months of a job from harvestapi, which sends names", () => {
    const { profile } = normalizeTregUserProfile({
      element: {
        firstName: "Test",
        experience: [
          {
            position: "Founder",
            companyName: "Test Company",
            startDate: { month: "Feb", year: 2014 },
            endDate: { month: "Nov", year: 2016 },
          },
        ],
      },
    });
    expect(profile.position?.[0]).toMatchObject({
      start: { year: 2014, month: 2 },
      end: { year: 2016, month: 11 },
    });
  });

  it("reads fiber-ai, which uses snake_case names", () => {
    const { profile, supplemental } = normalizeTregUserProfile({
      output: {
        profile: {
          first_name: "Test",
          last_name: "Person",
          profile_pic: PHOTO,
          entity_urn: "ACoAATEST",
          url: URL,
          locality: "Test City, Testland",
          follower_count: 120,
          connection_count: 80,
          experiences: [{ title: "Founder", company_name: "Test Company" }],
        },
      },
    });
    expect(profile).toMatchObject({
      urn: "urn:li:fsd_profile:ACoAATEST",
      username: "test-person",
      firstName: "Test",
      profilePicture: PHOTO,
      geo: { full: "Test City, Testland" },
      position: [{ companyName: "Test Company" }],
    });
    expect(supplemental).toMatchObject({
      followerCount: 120,
      connectionsCount: 80,
    });
  });

  it("uses the widest size when an image has no direct link", () => {
    const { supplemental } = normalizeTregUserProfile({
      element: {
        ...HARVEST.element,
        coverPicture: {
          url: null,
          sizes: [
            { url: PHOTO, width: 400 },
            { url: BANNER, width: 1600 },
          ],
        },
      },
    });
    expect(supplemental.backgroundImageUrl).toBe(BANNER);
  });

  it("doesn't double the prefix of a full profile id", () => {
    const entity_urn = "urn:li:fsd_profile:ACoAATEST";
    expect(normalizeTregUserProfile({ entity_urn }).profile.urn).toBe(
      entity_urn
    );
  });

  it("keeps routed fields when the vendor sends empty strings or arrays", () => {
    const { profile } = normalizeTregUserProfile(
      routed(
        {
          element: {
            firstName: "Vendor",
            headline: "   ",
            experience: [],
          },
        },
        {
          experience: [{ title: "Founder", company_name: "Test Company" }],
        }
      )
    );
    expect(profile).toMatchObject({
      firstName: "Vendor",
      headline: "Building made-up things",
      position: [{ title: "Founder", companyName: "Test Company" }],
    });
  });

  it("keeps routed company fields the vendor's answer lacks", () => {
    expect(
      normalizeTregCompany({
        output: { website: "https://example.com" },
        raw: {
          output: {
            company: {
              name: "Test Company",
              founded_year: 2005,
              website: null,
            },
          },
        },
        _treg: { served_by: "fiber-ai.linkedin.company.profile" },
      })
    ).toMatchObject({
      name: "Test Company",
      website: "https://example.com",
      founded: { year: 2005 },
    });
  });

  it("reads the photo from scrapecreators", () => {
    expect(
      normalizeTregUserProfile({ name: "Test Person", image: PHOTO }).profile
        .profilePicture
    ).toBe(PHOTO);
  });

  it("reads a company from harvestapi", () => {
    expect(
      normalizeTregCompany({
        element: {
          id: "1",
          name: "Test Company",
          logo: PHOTO,
          backgroundCover: BANNER,
          industries: [{ name: "Software" }],
          locations: [{ city: "Test City", headquarter: true }],
        },
      })
    ).toMatchObject({
      name: "Test Company",
      images: { logo: PHOTO, cover: BANNER },
      industriesV2: ["Software"],
      headquarter: { city: "Test City" },
    });
  });

  it.each([
    [
      "fiber-ai",
      {
        output: {
          company: {
            name: "Test Company",
            description: "Made up",
            logo_url: PHOTO,
            follower_count: 9,
            employee_count: 4,
          },
        },
      },
    ],
    [
      "scrapecreators",
      {
        name: "Test Company",
        description: "Made up",
        logo: PHOTO,
        followers: 9,
        employeeCount: 4,
      },
    ],
  ])("reads a company from %s", (_name, raw) => {
    expect(normalizeTregCompany(raw)).toMatchObject({
      name: "Test Company",
      description: "Made up",
      images: { logo: PHOTO },
      followerCount: 9,
      staffCount: 4,
    });
  });
});

describe("LinkedIn photos in lists and cards", () => {
  it("keeps the photo people search found, but not the placeholder", () => {
    const { people } = normalizeTregPeopleSearchPage(
      {
        output: {
          people: [
            { name: "Test Person", profile_url: URL },
            { name: "No Photo", profile_url: `${URL}-2` },
          ],
        },
        raw: {
          results: [
            { url: URL, image: PHOTO },
            { url: `${URL}-2`, image: PLACEHOLDER },
          ],
        },
        _treg: { served_by: "exa.people.search" },
      },
      { start: 0, count: 10 }
    );
    expect(
      people.map((person) =>
        extractAvatarUrl(sanitizeProspectDataForWorkflow(person, "linkedin"))
      )
    ).toEqual([PHOTO, undefined]);
  });
});

describe("LinkedIn profile lookup", () => {
  afterEach(() => vi.unstubAllGlobals());

  function answer(responses: Record<string, unknown>) {
    vi.stubEnv("TREG_API_KEY", "test");
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const toolId = url.split("/").pop()!.split("?")[0]!;
      asked.push(toolId);
      return toolId in responses
        ? Response.json(responses[toolId])
        : Response.json({ error: "paused" }, { status: 503 });
    });
    return asked;
  }
  const ctx = {
    runQuery: vi.fn().mockResolvedValue({ allowed: true }),
    runMutation: vi.fn().mockResolvedValue({ allowed: true }),
    runAction: vi.fn().mockResolvedValue(null),
  } as unknown as ActionCtx;

  it("calls routed profile first, then falls back to fetchinio and harvestapi", async () => {
    const asked = answer({ "treg.linkedin.user.profile": routed(HARVEST) });
    const result = await fetchTregLinkedInProfile(ctx, {
      username: "test-person",
    });
    expect(result).toMatchObject(COMPLETE);
    expect(asked).toEqual(["treg.linkedin.user.profile"]);
  });

  it("asks harvestapi when routed and fetchinio are down", async () => {
    const asked = answer({ "harvestapi.linkedin.user.profile": HARVEST });
    const result = await fetchTregLinkedInProfile(ctx, {
      username: "test-person",
    });
    expect(result).toMatchObject(COMPLETE);
    expect(asked).toEqual([
      "treg.linkedin.user.profile",
      "fetchinio.linkedin.user.profile",
      "harvestapi.linkedin.user.profile",
    ]);
  });

  it("asks the next provider when one has no such person", async () => {
    const asked = answer({
      "treg.linkedin.user.profile": { output: {}, raw: null },
      "fetchinio.linkedin.user.profile": { data: null },
      "harvestapi.linkedin.user.profile": HARVEST,
    });
    const result = await fetchTregLinkedInProfile(ctx, {
      username: "test-person",
    });
    expect(result).toMatchObject(COMPLETE);
    expect(asked).toHaveLength(3);
  });
});

describe("LinkedIn qualification evidence", () => {
  it("accepts a routed answer for the same person and keeps the photo", async () => {
    const { profile } = normalizeTregUserProfile(routed(HARVEST));
    const runMutation = vi.fn().mockResolvedValue(null);
    const result = await collectQualificationDiscoveryEvidence(
      {
        runQuery: vi.fn().mockResolvedValue({ description: "x", icps: [] }),
        runAction: vi
          .fn()
          .mockResolvedValueOnce({ success: true, profile })
          .mockResolvedValueOnce({ posts: [] }),
        runMutation,
      } as unknown as ActionCtx,
      {
        _id: "prospect",
        workspaceId: "workspace",
        platform: "linkedin",
        discoverySource: "search_people",
        qualificationStatus: "pending",
        linkedinUsername: "test-person",
        data: { username: "test-person" },
        evidencePosts: [],
      } as unknown as Doc<"prospects">
    );
    expect(extractAvatarUrl(result?.profileData)).toBe(PHOTO);
  });
});
