import { describe, expect, test } from "vitest";
import { mapSocialApiProfile } from "./socialApiTwitterMap";

function rawProfile(canDm?: boolean) {
  return {
    id_str: "100",
    name: "Avery Stone",
    screen_name: "avery",
    created_at: "Mon Jan 01 00:00:00 +0000 2026",
    profile_image_url_https: "https://pbs.twimg.com/profile.jpg",
    ...(canDm === undefined ? {} : { can_dm: canDm }),
  };
}

describe("SocialAPI profile DM eligibility mapping", () => {
  test("preserves explicit can_dm values", () => {
    expect(mapSocialApiProfile(rawProfile(true))).toMatchObject({
      can_dm: true,
      can_dm_known: true,
    });
    expect(mapSocialApiProfile(rawProfile(false))).toMatchObject({
      can_dm: false,
      can_dm_known: true,
    });
  });

  test("marks omitted can_dm as unknown instead of ineligible", () => {
    expect(mapSocialApiProfile(rawProfile())).toMatchObject({
      can_dm: false,
      can_dm_known: false,
    });
  });
});
