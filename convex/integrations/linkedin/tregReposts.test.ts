import { describe, expect, it } from "vitest";
import {
  getLinkedInResharedPost,
  normalizeLinkedInPost,
} from "../../../shared/lib/linkedin/post";
import { sanitizeProspectEvidencePostsForWorkflow } from "../../lib/workflowSafeProspect";
import {
  normalizeTregProfilePostsPage,
  normalizeTregSearchPostsPage,
  toLinkedInSearchPostFromProfilePost,
} from "./tregNormalizers";

const IMAGE = "https://media.licdn.com/dms/image/v2/TEST/feedshare/TEST/0/1";

function person(name: string) {
  return {
    id: `id-${name}`,
    name,
    publicIdentifier: name.toLowerCase().replace(" ", "-"),
    linkedinUrl: "https://www.linkedin.com/in/test-person",
    type: "profile",
    info: "Made-up headline",
    avatar: { url: IMAGE, width: 100, height: 100 },
  };
}

/** Harvestapi's post shape, with made-up content. */
function post(id: string, content: string, extra: object = {}) {
  return {
    id,
    linkedinUrl: `https://www.linkedin.com/feed/update/urn:li:activity:${id}`,
    content,
    author: person("Test Person"),
    postedAt: { timestamp: 1_797_000_000_000 },
    header: { text: null },
    engagement: { likes: 1, comments: 2, shares: 3 },
    ...extra,
  };
}

const ORIGINAL = post("7400000000000000002", "The original post", {
  author: { ...person("Test Company"), type: "company" },
  postImages: [{ url: IMAGE, width: 800, height: 600 }],
});
const QUOTE = post("7400000000000000001", "My comment on it", {
  repostId: ORIGINAL.id,
  repost: ORIGINAL,
});
const PLAIN_REPOST = post("7400000000000000003", "Someone else's post", {
  author: person("Other Person"),
  header: { text: "Test Person reposted this" },
});

const ORIGINAL_CARD = {
  text: "The original post",
  author: { name: "Test Company", avatarUrl: IMAGE },
  media: [{ type: "image", url: IMAGE }],
};

describe("LinkedIn reposts from treg", () => {
  it("shows the original post inside a repost with a comment", () => {
    const [profilePost] = normalizeTregProfilePostsPage({
      elements: [QUOTE],
    }).posts;
    expect(normalizeLinkedInPost(profilePost)?.text).toBe("My comment on it");
    expect(getLinkedInResharedPost(profilePost)).toMatchObject(ORIGINAL_CARD);
  });

  it("reads the full posts of a routed answer", () => {
    const [profilePost] = normalizeTregProfilePostsPage({
      output: { posts: [{ id: QUOTE.id, text: QUOTE.content }] },
      raw: { elements: [QUOTE] },
      _treg: { served_by: "harvestapi.linkedin.user.posts" },
    }).posts;
    expect(getLinkedInResharedPost(profilePost)).toMatchObject(ORIGINAL_CARD);
  });

  it("says who reposted a post without a comment", () => {
    const [profilePost] = normalizeTregProfilePostsPage({
      elements: [PLAIN_REPOST],
    }).posts;
    expect(normalizeLinkedInPost(profilePost)).toMatchObject({
      author: { name: "Other Person" },
      activity: { type: "repost", actor: { name: "Test Person" } },
    });
  });

  it.each([
    [
      "post search",
      () =>
        normalizeTregSearchPostsPage(
          { elements: [QUOTE, PLAIN_REPOST] },
          { start: 0 }
        ).posts,
    ],
    [
      "a person's posts",
      () =>
        normalizeTregProfilePostsPage({
          elements: [QUOTE, PLAIN_REPOST],
        }).posts.map((item) => toLinkedInSearchPostFromProfilePost(item, "x")),
    ],
  ])("keeps reposts from %s in the saved evidence", (_name, getPosts) => {
    const [quote, plain] = sanitizeProspectEvidencePostsForWorkflow(
      getPosts() as unknown as Record<string, unknown>[],
      "linkedin"
    );
    expect(getLinkedInResharedPost(quote)).toMatchObject(ORIGINAL_CARD);
    expect(normalizeLinkedInPost(plain)?.activity).toMatchObject({
      type: "repost",
      actor: { name: "Test Person" },
    });
  });
});
