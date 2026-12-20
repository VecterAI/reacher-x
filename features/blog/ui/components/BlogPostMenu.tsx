"use client";

import { toast } from "sonner";
import { Button } from "@/shared/ui/components/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/components/DropdownMenu";
import { Copy, MoreHorizontal } from "lucide-react";
import { MarkdownCopyIcon, MarkdownIcon } from "@/shared/ui/components/icons";

export function BlogPostMenu({ markdownHref }: { markdownHref?: string }) {
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link. Copy it from your address bar.");
    }
  }

  async function copyMarkdown() {
    if (!markdownHref) return;
    try {
      const response = await fetch(markdownHref);
      if (!response.ok) throw new Error(String(response.status));
      await navigator.clipboard.writeText(await response.text());
      toast.success("Markdown copied");
    } catch {
      toast.error(
        "Couldn't copy the markdown. Open it from the Markdown link."
      );
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="xsIcon" variant="outline" aria-label="Post options">
          <MoreHorizontal
            className="text-muted-foreground size-4"
            aria-hidden
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>↳ Menu</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copyLink()}>
          <Copy className="size-4" aria-hidden />
          Copy link
        </DropdownMenuItem>
        {markdownHref && (
          <DropdownMenuItem onSelect={() => void copyMarkdown()}>
            <MarkdownCopyIcon aria-hidden />
            Copy markdown
          </DropdownMenuItem>
        )}
        {markdownHref && (
          <DropdownMenuItem asChild>
            <a href={markdownHref}>
              <MarkdownIcon aria-hidden />
              View markdown
            </a>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
