import { describe, expect, test } from "vitest";
import { normalizeLinkedInPost } from "../../../shared/lib/linkedin/post";
import { sanitizeProspectEvidencePostsForWorkflow } from "../../lib/workflowSafeProspect";
import {
  normalizeTregProfilePostsPage,
  normalizeTregSearchPostsPage,
  toLinkedInSearchPostFromProfilePost,
} from "./tregNormalizers";

const POSTER =
  "https://media.licdn.com/dms/image/v2/TEST/videocover-high/TEST/0/1";
const VIDEO =
  "https://dms.licdn.com/playlist/vid/v2/TEST/mp4-720p-30fp-crf28/TEST/0/1";

function page(postVideo: Record<string, unknown>) {
  return {
    elements: [
      {
        id: "7400000000000000001",
        linkedinUrl:
          "https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000001/",
        content: "A made-up video post.",
        author: { name: "Test Person", publicIdentifier: "test-person" },
        postVideo,
      },
    ],
  };
}

describe("LinkedIn video posts from treg", () => {
  test("keeps the thumbnail as the video's cover", () => {
    const [post] = normalizeTregProfilePostsPage(
      page({ videoUrl: VIDEO, thumbnailUrl: POSTER })
    ).posts;

    expect(normalizeLinkedInPost(post)?.media).toEqual([
      expect.objectContaining({
        type: "video",
        url: VIDEO,
        posterUrl: POSTER,
      }),
    ]);
  });

  test("keeps the thumbnail when the provider gave no playable link", () => {
    const [post] = normalizeTregProfilePostsPage(
      page({ thumbnailUrl: POSTER })
    ).posts;

    expect(normalizeLinkedInPost(post)?.media).toEqual([
      { type: "video", unavailable: true, posterUrl: POSTER },
    ]);
  });

  test("search results and saved evidence keep the cover too", () => {
    const raw = page({ thumbnailUrl: POSTER });
    const [searched] = normalizeTregSearchPostsPage(raw, { start: 0 }).posts;
    const converted = toLinkedInSearchPostFromProfilePost(
      normalizeTregProfilePostsPage(raw).posts[0],
      "ACoAATEST"
    );

    for (const post of [searched, converted]) {
      const [saved] = sanitizeProspectEvidencePostsForWorkflow(
        [post],
        "linkedin"
      );
      const expected = [
        { type: "video", unavailable: true, posterUrl: POSTER },
      ];
      expect(saved).toMatchObject({ media: expected });
      expect(normalizeLinkedInPost(saved)?.media).toEqual(expected);
    }
  });
});
