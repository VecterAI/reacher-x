import { CONTENDER_CATALOG } from "../providers/catalog";
import { prepareCrossPlatformDataset } from "../setup/dataset";
import {
  PROVIDER_IDS,
  type CrossPlatformEntity,
  type LookupOutcome,
  type PlatformUrls,
  type ProviderId,
} from "../setup/schema";

/** Strictly fictional non-PII synthetic dataset using RFC-2606 .invalid domains. */
export function buildSyntheticCrossPlatformEntities(): CrossPlatformEntity[] {
  const raw = [
    {
      id: "syn-person-x-1",
      kind: "person",
      name: "Synthetic Alpha",
      seedType: "x",
      seedPlatform: "x",
      seedValue: "https://x.com/synalpha1",
      tier: "easy",
      seedBioIsolated: false,
      groundTruth: {
        x: "https://x.com/synalpha1",
        linkedin: "https://www.linkedin.com/in/syn-alpha-one",
        github: "https://github.com/synalpha1",
        website: "https://synalpha1.example.invalid",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-person-x-neg-li",
      kind: "person",
      name: "Synthetic Bravo",
      seedType: "x",
      seedPlatform: "x",
      seedValue: "https://x.com/synbravo2",
      tier: "hard",
      seedBioIsolated: true,
      groundTruth: {
        x: "https://x.com/synbravo2",
        blog: "https://synbravo2.example.invalid/blog",
      },
      absentPlatforms: ["linkedin"],
    },
    {
      id: "syn-person-li-1",
      kind: "person",
      name: "Synthetic Charlie",
      seedType: "linkedin",
      seedPlatform: "linkedin",
      seedValue: "https://www.linkedin.com/in/syn-charlie-three",
      tier: "medium",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-charlie-three",
        x: "https://x.com/syncharlie3",
        github: "https://github.com/syncharlie3",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-person-li-neg-x",
      kind: "person",
      name: "Synthetic Delta",
      seedType: "linkedin",
      seedPlatform: "linkedin",
      seedValue: "https://www.linkedin.com/in/syn-delta-four",
      tier: "hard",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-delta-four",
        website: "https://syndelta4.example.invalid",
      },
      absentPlatforms: ["x"],
    },
    {
      id: "syn-person-gh-1",
      kind: "person",
      name: "Synthetic Echo",
      seedType: "github",
      seedPlatform: "github",
      seedValue: "https://github.com/synecho5",
      tier: "medium",
      seedBioIsolated: true,
      groundTruth: {
        github: "https://github.com/synecho5",
        linkedin: "https://www.linkedin.com/in/syn-echo-five",
        x: "https://x.com/synecho5",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-person-web-1",
      kind: "person",
      name: "Synthetic Foxtrot",
      seedType: "web",
      seedPlatform: "website",
      seedValue: "https://synfoxtrot6.example.invalid",
      tier: "easy",
      seedBioIsolated: false,
      groundTruth: {
        website: "https://synfoxtrot6.example.invalid",
        linkedin: "https://www.linkedin.com/in/syn-foxtrot-six",
        youtube: "https://www.youtube.com/@synfoxtrot6",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-person-email-1",
      kind: "person",
      name: "Synthetic Golf",
      seedType: "email",
      seedPlatform: null,
      seedValue: "golf@synthetictest.invalid",
      tier: "hard",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/in/syn-golf-seven",
        x: "https://x.com/syngolf7",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-co-x-1",
      kind: "company",
      name: "Synthetic Labs",
      seedType: "x",
      seedPlatform: "x",
      seedValue: "https://x.com/synlabs",
      tier: "easy",
      seedBioIsolated: false,
      groundTruth: {
        x: "https://x.com/synlabs",
        linkedin: "https://www.linkedin.com/company/synlabs",
        website: "https://synlabs.example.invalid",
        github: "https://github.com/synlabs",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-co-li-1",
      kind: "company",
      name: "Synthetic Works",
      seedType: "linkedin",
      seedPlatform: "linkedin",
      seedValue: "https://www.linkedin.com/company/synworks",
      tier: "medium",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/company/synworks",
        x: "https://x.com/synworks",
        website: "https://synworks.example.invalid",
      },
      absentPlatforms: [],
    },
    {
      id: "syn-co-li-2",
      kind: "company",
      name: "Synthetic Cloud",
      seedType: "linkedin",
      seedPlatform: "linkedin",
      seedValue: "https://www.linkedin.com/company/syncloud",
      tier: "hard",
      seedBioIsolated: true,
      groundTruth: {
        linkedin: "https://www.linkedin.com/company/syncloud",
        x: "https://x.com/syncloud",
        blog: "https://syncloud.example.invalid/blog",
      },
      absentPlatforms: [],
    },
  ];
  return prepareCrossPlatformDataset(raw);
}

/** Deterministic synthetic lookup fixtures for offline --dry-run testing. */
export function synthesizeContenderOutcome(
  contenderId: ProviderId,
  entity: CrossPlatformEntity,
  index: number
): LookupOutcome | null {
  const spec = CONTENDER_CATALOG[contenderId];
  if (entity.kind === "company" && !spec.tracks.company.supported) {
    return null;
  }

  const profiles: Partial<Record<keyof PlatformUrls, string>> = {};
  const entries = Object.entries(entity.groundTruth).filter(
    ([platform]) => platform !== entity.seedPlatform
  );

  // Give each contender distinct realistic hit/miss/wrong-target behavior.
  const providerRank = PROVIDER_IDS.indexOf(contenderId);
  for (let i = 0; i < entries.length; i++) {
    const [platform, truthUrl] = entries[i];
    if (!truthUrl) continue;
    if ((index + providerRank + i) % 5 !== 0) {
      profiles[platform as keyof PlatformUrls] = truthUrl;
    } else if (providerRank % 4 === 1 && i === 0) {
      profiles[platform as keyof PlatformUrls] =
        platform === "linkedin"
          ? entity.kind === "person"
            ? "https://www.linkedin.com/in/wrong-synthetic-match"
            : "https://www.linkedin.com/company/wrong-synthetic-match"
          : platform === "x"
            ? "https://x.com/wrong_syn_handle"
            : truthUrl;
    }
  }

  // Exercise absent-platform fabrication on one contender deterministically.
  if (
    entity.absentPlatforms.includes("linkedin") &&
    contenderId === "exa" &&
    index % 2 === 1
  ) {
    profiles.linkedin = "https://www.linkedin.com/in/hallucinated-synthetic";
  }

  const isCreditOnly =
    contenderId === "happenstance" || contenderId === "firecrawl";
  const costUsd = isCreditOnly
    ? null
    : Number(spec.estimatedUsdPerCall.toFixed(4));
  const credits =
    contenderId === "happenstance"
      ? 1
      : contenderId === "firecrawl"
        ? 8
        : contenderId === "context"
          ? 10
          : null;

  const depth =
    entity.kind === "person"
      ? {
          currentRole: "Engineer at Synthetic Labs",
          location: "San Francisco, CA",
          bio: "Synthetic benchmark fixture profile for offline verification.",
          careerOrEducation: "Previously Researcher at Example Org",
        }
      : {
          industry: "Developer Software",
          sizeOrStage: "50-100 employees",
          headquarters: "Austin, TX",
          description:
            "Synthetic benchmark organization fixture for offline checks.",
        };

  return {
    status: Object.keys(profiles).length > 0 ? "found" : "not_found",
    discoveredName: entity.name,
    profiles,
    rawUrlsFound: Object.values(profiles).filter((v): v is string =>
      Boolean(v)
    ),
    depth,
    durationMs: 900 + providerRank * 250 + index * 75,
    credits,
    costUsd,
    servedBy:
      contenderId === "treg"
        ? "synthetic-router-child"
        : contenderId === "monid"
          ? "orbit"
          : null,
    endpointsCalled: [`synthetic.${contenderId}`],
    httpStatus: 200,
    errorMessage: null,
  };
}
