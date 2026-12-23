import { describe, expect, test } from "vitest";
import {
  mergeLinkedInProfileSupplemental,
  type LinkedInProfileData,
} from "./profile";

function makeBaseProfile(
  overrides: Partial<LinkedInProfileData> = {}
): LinkedInProfileData {
  return {
    entityType: "person",
    username: "test-person",
    firstName: "Test",
    lastName: "Person",
    displayName: "Test Person",
    headline: "Building tools",
    backgroundImageUrl: "https://media.licdn.com/banner.jpg",
    followerCount: 1200,
    connectionCount: 450,
    isCreator: true,
    isPremium: true,
    contact: {
      emailAddress: "base@example.test",
      websites: [{ url: "https://base.example.test", category: "PERSONAL" }],
    },
    currentCompany: {
      name: "Base Corp",
      website: "https://base-corp.example.test",
    },
    featuredPosts: [
      {
        url: "https://www.linkedin.com/posts/test-1",
        title: "Pinned post",
      },
    ],
    positions: [
      {
        title: "Founder",
        companyName: "Base Corp",
        isCurrent: true,
      },
    ],
    education: [],
    skills: [],
    recentPosts: [
      {
        id: "post-1",
        platform: "linkedin",
        author: { name: "Test Person" },
        text: "Hello world",
        createdAt: 1_700_000_000_000,
        metrics: {},
        raw: {},
      },
    ],
    recentPostsCursor: "cursor-1",
    ...overrides,
  };
}

describe("mergeLinkedInProfileSupplemental", () => {
  test("returns baseProfile unchanged when supplemental is null or undefined", () => {
    const base = makeBaseProfile();
    expect(mergeLinkedInProfileSupplemental(base, null)).toBe(base);
    expect(mergeLinkedInProfileSupplemental(base, undefined)).toBe(base);
  });

  test("preserves populated baseProfile fields when supplemental values are undefined or omitted", () => {
    const base = makeBaseProfile();
    const merged = mergeLinkedInProfileSupplemental(base, {
      backgroundImageUrl: undefined,
      followerCount: undefined,
      connectionCount: undefined,
      isCreator: undefined,
      isPremium: undefined,
      contact: undefined,
      currentCompany: undefined,
      featuredPosts: undefined,
      relationshipStatusKnown: false,
    });

    expect(merged.backgroundImageUrl).toBe(
      "https://media.licdn.com/banner.jpg"
    );
    expect(merged.followerCount).toBe(1200);
    expect(merged.connectionCount).toBe(450);
    expect(merged.isCreator).toBe(true);
    expect(merged.isPremium).toBe(true);
    expect(merged.contact).toEqual(base.contact);
    expect(merged.currentCompany).toEqual(base.currentCompany);
    expect(merged.featuredPosts).toEqual(base.featuredPosts);
    expect(merged.positions).toBe(base.positions);
    expect(merged.recentPosts).toBe(base.recentPosts);
    expect(merged.recentPostsCursor).toBe("cursor-1");
    expect(merged.relationshipStatusKnown).toBe(false);
  });

  test("applies defined supplemental overrides including falsy values", () => {
    const base = makeBaseProfile();
    const merged = mergeLinkedInProfileSupplemental(base, {
      followerCount: 0,
      connectionCount: 0,
      isCreator: false,
      isPremium: false,
      connectionStatus: "connected",
      relationshipStatusKnown: true,
    });

    expect(merged.followerCount).toBe(0);
    expect(merged.connectionCount).toBe(0);
    expect(merged.isCreator).toBe(false);
    expect(merged.isPremium).toBe(false);
    expect(merged.connectionStatus).toBe("connected");
    expect(merged.relationshipStatusKnown).toBe(true);
  });

  test("merges contact without losing base websites when supplemental only provides email", () => {
    const base = makeBaseProfile();
    const merged = mergeLinkedInProfileSupplemental(base, {
      contact: {
        emailAddress: "cached@example.test",
        websites: [],
      },
    });

    expect(merged.contact).toEqual({
      emailAddress: "cached@example.test",
      websites: [{ url: "https://base.example.test", category: "PERSONAL" }],
    });
  });

  test("keeps base emailAddress when supplemental emailAddress is null or blank", () => {
    const base = makeBaseProfile();
    const merged = mergeLinkedInProfileSupplemental(base, {
      contact: {
        emailAddress: null,
        websites: [{ url: "https://new.example.test", category: "OTHER" }],
      },
    });

    expect(merged.contact).toEqual({
      emailAddress: "base@example.test",
      websites: [{ url: "https://new.example.test", category: "OTHER" }],
    });
  });

  test("omits contact when neither base nor supplemental provides it", () => {
    const base = makeBaseProfile();
    delete base.contact;
    const merged = mergeLinkedInProfileSupplemental(base, {
      relationshipStatusKnown: false,
    });

    expect(merged.contact).toBeUndefined();
    expect("contact" in merged).toBe(false);
  });

  test("keeps live base contact over cached supplemental contact and only fills missing fields", () => {
    const base = makeBaseProfile({
      contact: {
        emailAddress: "live@example.test",
        websites: [{ url: "https://live.example.test", category: "WORK" }],
      },
    });
    const merged = mergeLinkedInProfileSupplemental(base, {
      contactSource: "cached",
      contact: {
        emailAddress: "cached@example.test",
        websites: [{ url: "https://cached.example.test", category: "OTHER" }],
      },
    });

    expect(merged.contact).toEqual({
      emailAddress: "live@example.test",
      websites: [{ url: "https://live.example.test", category: "WORK" }],
    });
    expect("contactSource" in merged).toBe(false);

    const baseWithoutEmail = makeBaseProfile({
      contact: {
        emailAddress: null,
        websites: [{ url: "https://live.example.test", category: "WORK" }],
      },
    });
    const filled = mergeLinkedInProfileSupplemental(baseWithoutEmail, {
      contactSource: "cached",
      contact: {
        emailAddress: "cached@example.test",
        websites: [{ url: "https://cached.example.test", category: "OTHER" }],
      },
    });

    expect(filled.contact).toEqual({
      emailAddress: "cached@example.test",
      websites: [{ url: "https://live.example.test", category: "WORK" }],
    });
  });

  test("lets supplemental provider contact override base contact", () => {
    const base = makeBaseProfile();
    const merged = mergeLinkedInProfileSupplemental(base, {
      contactSource: "provider",
      contact: {
        emailAddress: "provider@example.test",
        websites: [{ url: "https://provider.example.test", category: "WORK" }],
      },
    });

    expect(merged.contact).toEqual({
      emailAddress: "provider@example.test",
      websites: [{ url: "https://provider.example.test", category: "WORK" }],
    });
    expect("contactSource" in merged).toBe(false);
  });

  test("merges currentCompany field by field without overwriting base website or logoUrl with undefined", () => {
    const base = makeBaseProfile({
      currentCompany: {
        name: "Base Corp",
        website: "https://base-corp.example.test",
        logoUrl: "https://media.licdn.com/base-logo.png",
        description: "Base description",
      },
    });
    const merged = mergeLinkedInProfileSupplemental(base, {
      currentCompany: {
        name: "Acme Corp",
        website: undefined,
        logoUrl: undefined,
        industry: "Software",
      },
    });

    expect(merged.currentCompany).toEqual({
      name: "Acme Corp",
      website: "https://base-corp.example.test",
      logoUrl: "https://media.licdn.com/base-logo.png",
      description: "Base description",
      industry: "Software",
    });
  });
});
