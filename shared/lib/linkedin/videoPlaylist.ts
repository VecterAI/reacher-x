/**
 * LinkedIn streams mix AV1 and H.264 versions of a video. Chrome stops with
 * "Video codec changes not allowed" when it switches between them, so this
 * picks the best H.264 version to play on its own. Returns null when the
 * playlist is safe to play as it is.
 */
export function pickH264PlaylistUrl(
  playlist: string,
  playlistUrl: string
): string | null {
  const lines = playlist.split(/\r?\n/).map((line) => line.trim());
  const versions = lines.flatMap((line, index) => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return [];
    const uri = lines
      .slice(index + 1)
      .find((next) => next && !next.startsWith("#"));
    if (!uri) return [];
    return [
      {
        uri,
        isH264: /CODECS="[^"]*\bavc[13]\./i.test(line),
        bandwidth: Number(/[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0),
      },
    ];
  });
  const h264 = versions.filter((version) => version.isH264);
  if (h264.length === 0 || h264.length === versions.length) return null;

  const best = h264.reduce((a, b) => (b.bandwidth > a.bandwidth ? b : a));
  return new URL(best.uri, playlistUrl).toString();
}
