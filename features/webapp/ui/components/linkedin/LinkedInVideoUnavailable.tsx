"use client";

import * as React from "react";
import Image from "next/image";
import { isRenderableLinkedInImageUrl } from "@/shared/lib/linkedin/media";
import { Button } from "@/shared/ui/components/Button";
import { MediaRetryButton } from "@/shared/ui/components/MediaRetryButton";
import { MediaUnavailablePlaceholder } from "@/shared/ui/components/MediaUnavailablePlaceholder";
import { OpenInNewIcon } from "@/shared/ui/components/icons";

interface LinkedInVideoUnavailableProps {
  aspectRatio: number;
  posterUrl?: string;
  postUrl?: string;
  isRetrying?: boolean;
  /** Leave out when loading the video again cannot help. */
  onRetry?: () => void;
}

/** Stands in for a video that cannot play: its thumbnail and a way to watch it. */
export function LinkedInVideoUnavailable({
  aspectRatio,
  posterUrl,
  postUrl,
  isRetrying,
  onRetry,
}: LinkedInVideoUnavailableProps) {
  const [failedPosterUrl, setFailedPosterUrl] = React.useState<string>();
  const title = postUrl ? "This video can't play here" : "Video unavailable";
  const actions =
    postUrl || onRetry ? (
      <div className="flex flex-wrap items-center gap-2">
        {onRetry ? (
          <MediaRetryButton
            label="Video"
            isRetrying={isRetrying}
            onRetry={onRetry}
          />
        ) : null}
        {postUrl ? (
          <Button asChild size="xs" variant="outline">
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
            >
              <OpenInNewIcon className="fill-current" aria-hidden="true" />
              Open on LinkedIn
            </a>
          </Button>
        ) : null}
      </div>
    ) : null;

  if (
    !posterUrl ||
    posterUrl === failedPosterUrl ||
    !isRenderableLinkedInImageUrl(posterUrl)
  ) {
    return (
      <MediaUnavailablePlaceholder
        kind="video"
        title={title}
        aspectRatio={aspectRatio}
        className="min-h-0"
        action={actions}
      />
    );
  }

  return (
    <div className="border-border overflow-hidden rounded-md border">
      <div className="bg-muted/30 relative w-full" style={{ aspectRatio }}>
        <Image
          src={posterUrl}
          alt=""
          fill
          className="object-contain"
          sizes="(max-width: 768px) 100vw, 700px"
          onError={() => setFailedPosterUrl(posterUrl)}
        />
      </div>
      <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t p-2">
        <p className="text-muted-foreground text-xs">{title}</p>
        {actions}
      </div>
    </div>
  );
}
