import { describe, expect, test } from "vitest";
import {
  buildLinkedInProfileQueryUrnCandidates,
  isLinkedInMemberIdOnly,
  normalizeLinkedInProfileQueryUrn,
  pickLinkedInProfileQueryUrn,
  requireLinkedInProfileQueryUrn,
  resolveLinkedInProspectProfileIdentifiers,
} from "./profileIdentity";

describe("LinkedIn profile query URNs", () => {
  test("keeps LinkdAPI profile URNs unchanged", () => {
    expect(normalizeLinkedInProfileQueryUrn(" ACoAA-profile ")).toBe(
      "ACoAA-profile"
    );
  });

  test("strips LinkedIn profile URN wrappers", () => {
    expect(
      normalizeLinkedInProfileQueryUrn("urn:li:fsd_profile:ACoAA-profile")
    ).toBe("ACoAA-profile");
    expect(
      normalizeLinkedInProfileQueryUrn("URN:LI:MEMBER:ACoAA-profile")
    ).toBe("ACoAA-profile");
  });

  test("rejects post URNs and empty profile wrappers", () => {
    expect(
      normalizeLinkedInProfileQueryUrn("urn:li:activity:123456")
    ).toBeUndefined();
    expect(
      normalizeLinkedInProfileQueryUrn("urn:li:fsd_profile:   ")
    ).toBeUndefined();
    expect(() => requireLinkedInProfileQueryUrn("urn:li:share:123")).toThrow(
      "LinkedIn profile URN required"
    );
  });

  test("normalizes wrapped prospect profile identifiers", () => {
    expect(
      resolveLinkedInProspectProfileIdentifiers({
        linkedinUserUrn: "urn:li:fsd_profile:ACoAA-prospect",
      })
    ).toEqual({
      username: undefined,
      profileUrn: "ACoAA-prospect",
    });
  });

  test("builds unique canonical profile URN candidates", () => {
    expect(
      buildLinkedInProfileQueryUrnCandidates([
        "urn:li:fsd_profile:ACoAA-live",
        "ACoAA-live",
        "urn:li:member:ACoAA-stored",
        "urn:li:activity:123",
        undefined,
      ])
    ).toEqual(["ACoAA-live", "ACoAA-stored"]);
  });

  test("treats a bare numeric member id as unusable for profile queries", () => {
    expect(isLinkedInMemberIdOnly("546552")).toBe(true);
    expect(isLinkedInMemberIdOnly("urn:li:fsd_profile:546552")).toBe(true);
    expect(
      isLinkedInMemberIdOnly("ACoAAAAIVvgB94tzZbcJ6ypTnYXWXZnO1eOTAq8")
    ).toBe(false);
    expect(isLinkedInMemberIdOnly("sales-processes")).toBe(false);
  });

  test("prefers a real profile id over a bare member id", () => {
    expect(
      pickLinkedInProfileQueryUrn([
        "546552",
        "ACoAAAAIVvgB94tzZbcJ6ypTnYXWXZnO1eOTAq8",
      ])
    ).toBe("ACoAAAAIVvgB94tzZbcJ6ypTnYXWXZnO1eOTAq8");
    expect(pickLinkedInProfileQueryUrn(["546552", undefined])).toBe("546552");
  });

  test("resolves the profile urn from author data when only a member id is stored", () => {
    expect(
      resolveLinkedInProspectProfileIdentifiers({
        linkedinUserUrn: "546552",
        data: {
          author: { id: "ACoAAAAIVvgB94tzZbcJ6ypTnYXWXZnO1eOTAq8" },
        },
        socialProfiles: {
          linkedin: { urn: "546552", username: "sales-processes" },
        },
      })
    ).toEqual({
      username: "sales-processes",
      profileUrn: "ACoAAAAIVvgB94tzZbcJ6ypTnYXWXZnO1eOTAq8",
    });
  });
});
