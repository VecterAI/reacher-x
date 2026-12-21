"use client";

import * as React from "react";
import { useExpandableClamp } from "@/shared/hooks/useExpandableClamp";
import type { TwitterUrlEntity } from "@/shared/lib/twitter/profileLinks";
import { cn, parseText } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/components/Button";

interface BriefIntroProps {
  text: string;
  urls?: TwitterUrlEntity[];
  onMentionClick?: (username: string) => void;
}

/** Profile bio, cut to 3 lines with a toggle when the text does not fit. */
export function BriefIntro({ text, urls, onMentionClick }: BriefIntroProps) {
  const [expanded, setExpanded] = React.useState(false);
  const { canExpand, textRef } = useExpandableClamp<HTMLParagraphElement>(
    text,
    expanded
  );
  const contentId = React.useId();

  return (
    <section className="space-y-2 p-4">
      <h3 className="text-sm font-medium">Brief intro</h3>
      <p
        id={contentId}
        ref={textRef}
        className={cn(
          "text-foreground [&_a]:text-muted-foreground text-sm whitespace-pre-line [&_a]:hover:underline",
          !expanded && "line-clamp-3"
        )}
      >
        {parseText(text, { urls }, { onMentionClick })}
      </p>
      {canExpand || expanded ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((previous) => !previous)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </section>
  );
}
