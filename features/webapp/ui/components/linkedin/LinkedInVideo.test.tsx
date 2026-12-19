// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isHlsPlaylistUrl } from "@/shared/lib/linkedin/media";
import { pickH264PlaylistUrl } from "@/shared/lib/linkedin/videoPlaylist";
import type { UnifiedMedia } from "@/shared/lib/platforms/types";
import { LinkedInMediaGrid } from "./LinkedInMediaGrid";

const POSTER =
  "https://media.licdn.com/dms/image/v2/TEST/videocover-high/TEST/0/1?e=2147483647";
const LIVE = "e=2147483647";
const video = (kind: string, expiry: string) =>
  `https://dms.licdn.com/playlist/vid/v2/TEST/${kind}/TEST/0/1?${expiry}`;
const MP4 = "mp4-720p-30fp-crf28";
const PLAYLIST = `https://dms.licdn.com/playlist/vid/dynamic/TEST/TEST?${LIVE}`;

function render(media: UnifiedMedia) {
  return renderToStaticMarkup(<LinkedInMediaGrid media={[media]} />);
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
  });

  it("does not hand a streaming playlist to the player as an MP4", () => {
    const html = render({ type: "video", url: PLAYLIST, posterUrl: POSTER });
    expect(html).toContain("<video");
    expect(html).toContain(`poster="${POSTER}"`);
    expect(html).not.toContain('type="video/mp4"');
  });
});

describe("LinkedIn media links", () => {
  it("recognizes streaming playlists", () => {
    expect(isHlsPlaylistUrl("https://example.com/a/master.m3u8?x=1")).toBe(
      true
    );
    expect(isHlsPlaylistUrl(PLAYLIST)).toBe(true);
    expect(isHlsPlaylistUrl(video(MP4, LIVE))).toBe(false);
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
    ["only AV1", playlist([AV1, 900, "/av1"])],
    ["no versions", "#EXTM3U\n#EXTINF:6,\nsegment.ts"],
  ])("leaves a playlist with %s alone", (_case, body) => {
    expect(pickH264PlaylistUrl(body, PLAYLIST)).toBeNull();
  });
});
