// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  isExpiredLinkedInMediaUrl,
  isHlsPlaylistUrl,
  isRenderableLinkedInImageUrl,
} from "@/shared/lib/linkedin/media";
import { pickH264PlaylistUrl } from "@/shared/lib/linkedin/videoPlaylist";
import type { UnifiedMedia } from "@/shared/lib/platforms/types";
import { LinkedInMediaGrid } from "./LinkedInMediaGrid";

const POST_URL =
  "https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000001/";
const POSTER =
  "https://media.licdn.com/dms/image/v2/TEST/videocover-high/TEST/0/1?e=2147483647";
const LIVE = "e=2147483647";
const EXPIRED = "e=1700000000";
const video = (kind: string, expiry: string) =>
  `https://dms.licdn.com/playlist/vid/v2/TEST/${kind}/TEST/0/1?${expiry}`;
const MP4 = "mp4-720p-30fp-crf28";
const PLAYLIST = `https://dms.licdn.com/playlist/vid/dynamic/TEST/TEST?${LIVE}`;

function render(media: UnifiedMedia, onRetry?: () => void) {
  return renderToStaticMarkup(
    <LinkedInMediaGrid media={[media]} postUrl={POST_URL} onRetry={onRetry} />
  );
}

describe("LinkedIn post video", () => {
  it("plays an MP4 with its thumbnail as the cover", () => {
    const html = render({
      type: "video",
      url: video(MP4, LIVE),
      posterUrl: POSTER,
    });
    expect(html).toContain(`poster="${POSTER}"`);
    expect(html).toContain('type="video/mp4"');
    expect(html).not.toContain("play here");
  });

  it("does not hand a streaming playlist to the player as an MP4", () => {
    const html = render({ type: "video", url: PLAYLIST, posterUrl: POSTER });
    expect(html).toContain("<video");
    expect(html).toContain(`poster="${POSTER}"`);
    expect(html).not.toContain('type="video/mp4"');
  });

  it.each([video(MP4, LIVE), PLAYLIST])(
    "loads no video data before play for %s",
    (url) => {
      expect(render({ type: "video", url })).toContain('preload="none"');
    }
  );

  it.each<[string, UnifiedMedia]>([
    [
      "an expired link",
      { type: "video", url: video(MP4, EXPIRED), posterUrl: POSTER },
    ],
    [
      "no playable link",
      { type: "video", unavailable: true, posterUrl: POSTER },
    ],
  ])("shows the thumbnail and the post link for %s", (_case, media) => {
    const html = render(media);
    expect(html).not.toContain("<video");
    expect(html).toContain("videocover-high");
    expect(html).toContain(`href="${POST_URL}"`);
    expect(html).toContain("Open on LinkedIn");
    expect(html).not.toContain("Retry");
  });

  it("offers Retry on an expired link only when it can fetch a new one", () => {
    const html = render({ type: "video", url: video(MP4, EXPIRED) }, () => {});
    expect(html).toContain("Retry");
  });
});

describe("LinkedIn media links", () => {
  it("reads the expiry of LinkedIn links only", () => {
    const now = 1_800_000_000_000;
    expect(isExpiredLinkedInMediaUrl(video(MP4, EXPIRED), now)).toBe(true);
    expect(isExpiredLinkedInMediaUrl(video(MP4, LIVE), now)).toBe(false);
    expect(isExpiredLinkedInMediaUrl(video(MP4, ""), now)).toBe(false);
    expect(
      isExpiredLinkedInMediaUrl(`https://example.com/v.mp4?${EXPIRED}`, now)
    ).toBe(false);
  });

  it("recognizes streaming playlists", () => {
    expect(isHlsPlaylistUrl("https://example.com/a/master.m3u8?x=1")).toBe(
      true
    );
    expect(isHlsPlaylistUrl(PLAYLIST)).toBe(true);
    expect(isHlsPlaylistUrl(video(MP4, LIVE))).toBe(false);
  });

  it("recognizes video thumbnails served next to the video", () => {
    expect(
      isRenderableLinkedInImageUrl(video("thumbnail-shrink_720_1280", LIVE))
    ).toBe(true);
    expect(
      isRenderableLinkedInImageUrl(
        video("feedshare-video-thumbnail-high", LIVE)
      )
    ).toBe(true);
    expect(isRenderableLinkedInImageUrl(video(MP4, LIVE))).toBe(false);
  });
});

describe("LinkedIn streaming playlists", () => {
  const AV1 = "mp4a.40.2,av01.0.04M.10";
  const H264 = "mp4a.40.2,avc1.42001e";
  const playlist = (...versions: [string, number, string][]) =>
    [
      "#EXTM3U",
      ...versions.flatMap(([codecs, bandwidth, uri]) => [
        `#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1,BANDWIDTH=${bandwidth},CODECS="${codecs}"`,
        uri,
      ]),
    ].join("\r\n");

  it("picks the best H.264 version when codecs are mixed", () => {
    const mixed = playlist(
      [AV1, 900, "https://dms.licdn.com/av1"],
      [H264, 300, "https://dms.licdn.com/small"],
      [H264, 900, "https://dms.licdn.com/large"]
    );
    expect(pickH264PlaylistUrl(mixed, PLAYLIST)).toBe(
      "https://dms.licdn.com/large"
    );
  });

  it("resolves a relative version link", () => {
    const mixed = playlist([AV1, 900, "av1"], [H264, 900, "/large"]);
    expect(pickH264PlaylistUrl(mixed, PLAYLIST)).toBe(
      "https://dms.licdn.com/large"
    );
  });

  it.each([
    ["only H.264", playlist([H264, 300, "/small"], [H264, 900, "/large"])],
    [
      "H.264 plus audio-only AAC",
      playlist([H264, 900, "/video"], ["mp4a.40.2", 128, "/audio"]),
    ],
    ["only AV1", playlist([AV1, 900, "/av1"])],
    ["no versions", "#EXTM3U\n#EXTINF:6,\nsegment.ts"],
  ])("leaves a playlist with %s alone", (_case, body) => {
    expect(pickH264PlaylistUrl(body, PLAYLIST)).toBeNull();
  });

  it("resolves a relative rendition link against the final redirected URL", () => {
    const mixed = playlist([AV1, 900, "av1.m3u8"], [H264, 900, "h264.m3u8"]);
    expect(
      pickH264PlaylistUrl(mixed, "https://cdn.example.com/nested/master.m3u8")
    ).toBe("https://cdn.example.com/nested/h264.m3u8");
  });
});
