import { describe, expect, test } from "vitest";
import {
  buildTwitterReplyInteractionParticipants,
  resolveProspectTwitterIdentity,
} from "./prospectTwitterIdentity";

describe("buildTwitterReplyInteractionParticipants", () => {
  const prospect = {
    userId: "prospect-id",
    username: "prospect",
    displayName: "Prospect Person",
    avatarUrl: "https://example.com/prospect.jpg",
  };

  test("uses the prospect's own id when replying to the prospect", () => {
    expect(
      buildTwitterReplyInteractionParticipants({
        prospect,
        parentAuthorId: "prospect-id",
        parentAuthorHandle: "Prospect",
      })
    ).toEqual([
      {
        id: "prospect-id",
        handle: "prospect",
        name: "Prospect Person",
        avatarUrl: "https://example.com/prospect.jpg",
      },
      { name: "You", isViewer: true },
    ]);
  });

  test("keeps a different parent author as a separate participant", () => {
    expect(
      buildTwitterReplyInteractionParticipants({
        prospect,
        parentAuthorId: "third-party-id",
        parentAuthorHandle: "thirdparty",
      })
    ).toEqual([
      {
        id: "prospect-id",
        handle: "prospect",
        name: "Prospect Person",
        avatarUrl: "https://example.com/prospect.jpg",
      },
      {
        id: "third-party-id",
        handle: "thirdparty",
        name: "thirdparty",
      },
      { name: "You", isViewer: true },
    ]);
  });

  test("does not let a matching handle override conflicting user ids", () => {
    expect(
      buildTwitterReplyInteractionParticipants({
        prospect,
        parentAuthorId: "third-party-id",
        parentAuthorHandle: "prospect",
      })
    ).toHaveLength(3);
  });

  test("treats an unknown mapped can_dm as unknown, but preserves legacy stored values", () => {
    const unknownMapped = resolveProspectTwitterIdentity({
      displayName: "Unknown DM",
      data: {
        user: { screen_name: "unknown_dm", can_dm: false, can_dm_known: false },
      },
    });
    expect(unknownMapped.canDm).toBeUndefined();
    expect(unknownMapped.canDmKnown).toBe(false);

    const knownExplicit = resolveProspectTwitterIdentity({
      displayName: "Blocked DM",
      data: {
        user: { screen_name: "blocked_dm", can_dm: false, can_dm_known: true },
      },
    });
    expect(knownExplicit.canDm).toBe(false);
    expect(knownExplicit.canDmKnown).toBe(true);

    const legacyStored = resolveProspectTwitterIdentity({
      displayName: "Legacy DM",
      data: {
        user: { screen_name: "legacy_dm", can_dm: true },
      },
    });
    expect(legacyStored.canDm).toBe(true);
    expect(legacyStored.canDmKnown).toBe(true);
  });

  test("prefers a viewer-specific eligibility field over mapped can_dm", () => {
    const identity = resolveProspectTwitterIdentity({
      displayName: "Viewer Specific",
      data: {
        user: {
          screen_name: "viewer_specific",
          can_dm: false,
          can_dm_known: true,
          receives_your_dm: true,
        },
      },
    });
    expect(identity.canDm).toBe(true);
    expect(identity.canDmKnown).toBe(true);
  });

  test("rejects unsafe numeric X ids before participant construction", () => {
    const identity = resolveProspectTwitterIdentity({
      displayName: "Unsafe Numeric ID",
      data: {
        user: {
          id: Number.MAX_SAFE_INTEGER + 1,
          screen_name: "unsafe-id",
        },
      },
    });

    expect(identity.userId).toBeUndefined();
    expect(
      buildTwitterReplyInteractionParticipants({
        prospect: identity,
        parentAuthorHandle: "unsafe-id",
      })[0]?.id
    ).toBeUndefined();
  });
});
