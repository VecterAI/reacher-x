"use client";

import * as React from "react";
import VideoPlayer from "@/features/landing/ui/components/VideoPlayer";
import { isHlsPlaylistUrl } from "@/shared/lib/linkedin/media";
import { pickH264PlaylistUrl } from "@/shared/lib/linkedin/videoPlaylist";

interface LinkedInVideoPlayerProps {
  url: string;
  posterUrl?: string;
  onError: () => void;
}

/** Returns undefined while the playlist is being read. */
function usePlayablePlaylistUrl(url: string | undefined): string | undefined {
  const [resolved, setResolved] = React.useState<{
    source: string;
    url: string;
  }>();

  React.useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const resolve = async () => {
      let playable: string | null = null;
      try {
        const response = await fetch(url, {
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
        if (response.ok) {
          playable = pickH264PlaylistUrl(
            await response.text(),
            response.url || url
          );
        }
      } catch {
        // The player loads the original link and reports its own error.
      }
      if (!controller.signal.aborted) {
        setResolved({ source: url, url: playable ?? url });
      }
    };
    void resolve();
    return () => controller.abort();
  }, [url]);

  return resolved && resolved.source === url ? resolved.url : undefined;
}

export function LinkedInVideoPlayer({
  url,
  posterUrl,
  onError,
}: LinkedInVideoPlayerProps) {
  const isPlaylist = isHlsPlaylistUrl(url);
  const hlsUrl = usePlayablePlaylistUrl(isPlaylist ? url : undefined);

  return (
    <VideoPlayer
      {...(isPlaylist ? { hlsUrl } : { mp4Url: url })}
      poster={posterUrl}
      preload="none"
      ariaLabel="LinkedIn video"
      onError={onError}
    />
  );
}
