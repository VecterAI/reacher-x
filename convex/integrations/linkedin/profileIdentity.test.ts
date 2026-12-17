import { describe, expect, test } from "vitest";
import {
  buildLinkedInProfileQueryUrnCandidates,
  normalizeLinkedInProfileQueryUrn,
  requireLinkedInProfileQueryUrn,
  resolveLinkedInProspectProfileIdentifiers,
  withLinkedInProfileUrnFallback,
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
});

describe("LinkedIn profile URN fallback", () => {
  // Fixture shape: a treg profile payload that came back without any id, so the
  // normalizer left `urn` empty while the prospect still knew the identifier.
  const profileWithoutUrn = {
    id: 0,
    urn: "",
    username: "louie-example",
    firstName: "Louie",
    lastName: "Example",
  };

  test("fills an empty URN from the identifier we looked the profile up with", () => {
    expect(
      withLinkedInProfileUrnFallback(
        profileWithoutUrn,
        "urn:li:fsd_profile:ACoAAAAIVvgBExample"
      ).urn
    ).toBe("ACoAAAAIVvgBExample");
  });

  test("fills an empty URN from a bare vendor id", () => {
    expect(
      withLinkedInProfileUrnFallback(profileWithoutUrn, "546552").urn
    ).toBe("546552");
  });

  test("keeps the payload URN and never mutates the input", () => {
    const profile = { ...profileWithoutUrn, urn: "ACoAA-from-payload" };
    const result = withLinkedInProfileUrnFallback(profile, "546552");
    expect(result.urn).toBe("ACoAA-from-payload");
    expect(profileWithoutUrn.urn).toBe("");
  });

  test("returns the profile untouched when there is nothing to fall back to", () => {
    expect(withLinkedInProfileUrnFallback(profileWithoutUrn).urn).toBe("");
    expect(withLinkedInProfileUrnFallback(profileWithoutUrn, "  ").urn).toBe(
      ""
    );
  });
});
