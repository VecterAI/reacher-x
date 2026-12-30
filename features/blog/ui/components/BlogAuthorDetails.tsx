"use client";

import Image from "next/image";
import { Fragment, useState, useSyncExternalStore } from "react";
import { cn } from "@/shared/lib/utils";
import { Skeleton } from "@/shared/ui/components/Skeleton";
import { BadgeCheck } from "lucide-react";
import { BLOG_AUTHOR } from "../../lib/blogHelpers";
import {
  BLOG_AUTHOR_FALLBACK,
  type BlogAuthorProfile,
} from "../../lib/blogAuthorHelpers";

const loadedAuthorImages = new Set<string>();
const imageListeners = new Set<() => void>();
const subscribeToImages = (listener: () => void) => {
  imageListeners.add(listener);
  return () => {
    imageListeners.delete(listener);
  };
};
const imageServerSnapshot = () => false;

function BlogAuthorAvatar({
  src,
  className,
}: {
  src: string;
  className?: string;
}) {
  const loaded = useSyncExternalStore(
    subscribeToImages,
    () => loadedAuthorImages.has(src),
    imageServerSnapshot
  );
  const [failed, setFailed] = useState(false);
  const rememberLoaded = () => {
    if (loadedAuthorImages.has(src)) return;
    loadedAuthorImages.add(src);
    imageListeners.forEach((listener) => listener());
  };

  return (
    <div className={cn("relative size-4 shrink-0 rounded-full", className)}>
      {!loaded && (
        <Skeleton className="size-4 rounded-full" aria-hidden="true" />
      )}
      {src && !failed && (
        <Image
          src={src}
          width={16}
          height={16}
          alt=""
          className={`absolute inset-0 size-4 rounded-full object-cover ${loaded ? "opacity-100" : "opacity-0"}`}
          onLoad={rememberLoaded}
          onError={() => {
            loadedAuthorImages.delete(src);
            imageListeners.forEach((listener) => listener());
            setFailed(true);
          }}
        />
      )}
    </div>
  );
}

function authorLinkLabel(name: string, url: string) {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, "");
    if (hostname === "x.com" || hostname === "twitter.com") {
      return `View ${name} on X`;
    }
  } catch {
    // Fall back to a neutral label when the URL cannot be parsed.
  }
  return `View ${name}'s profile`;
}

function SingleBlogAuthor({ profile }: { profile: BlogAuthorProfile }) {
  const role =
    profile.role ??
    (profile.url === BLOG_AUTHOR.url ? BLOG_AUTHOR.role : undefined);
  return (
    <div
      className="text-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5"
      data-blog-author
    >
      <a
        href={profile.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={authorLinkLabel(profile.name, profile.url)}
        className="focus-visible:outline-ring relative z-10 inline-flex min-w-0 items-center gap-2 rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        <BlogAuthorAvatar key={profile.image} src={profile.image} />
        <span
          className={cn(
            "inline-flex min-w-0 items-center",
            profile.verified && "gap-0.5"
          )}
        >
          <span className="min-w-0 break-words">{profile.name}</span>
          <span
            className={cn(profile.verified && "size-3.5 shrink-0")}
            data-blog-author-badge
          >
            {profile.verified && (
              <BadgeCheck
                className="size-full"
                role="img"
                aria-label="Verified on X"
              />
            )}
          </span>
        </span>
      </a>
      {role ? (
        <span className="text-muted-foreground inline-flex items-center gap-2">
          <span aria-hidden="true">·</span>
          <span>{role}</span>
        </span>
      ) : null}
    </div>
  );
}

function CompactBlogAuthors({
  list,
  className,
}: {
  list: readonly BlogAuthorProfile[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        "text-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5",
        className
      )}
      data-blog-author
    >
      <div className="flex shrink-0 items-center -space-x-1.5">
        {list.map((item) => (
          <BlogAuthorAvatar
            key={`${item.url}:${item.image}`}
            src={item.image}
            className="ring-background ring-2"
          />
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center">
        {list.map((item, index) => (
          <Fragment key={item.url}>
            {index > 0 ? (
              <span className="text-muted-foreground mr-1">,</span>
            ) : null}
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="focus-visible:outline-ring relative z-10 inline-flex min-w-0 items-center gap-0.5 rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-4"
            >
              <span className="min-w-0 break-words">{item.name}</span>
              {item.verified ? (
                <BadgeCheck
                  className="size-3.5 shrink-0"
                  role="img"
                  aria-label="Verified on X"
                />
              ) : null}
            </a>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

export function BlogAuthorDetails({
  profile = BLOG_AUTHOR_FALLBACK,
  profiles,
  compact = false,
}: {
  profile?: BlogAuthorProfile;
  profiles?: readonly BlogAuthorProfile[];
  compact?: boolean;
}) {
  const list = profiles && profiles.length > 0 ? profiles : [profile];
  if (list.length === 1) {
    return <SingleBlogAuthor profile={list[0]} />;
  }

  if (compact) {
    return <CompactBlogAuthors list={list} />;
  }

  return (
    <>
      <CompactBlogAuthors list={list} className="sm:hidden" />
      <div
        className="text-foreground hidden flex-wrap items-center gap-x-5 gap-y-2 text-sm leading-5 sm:flex"
        data-blog-author
      >
        {list.map((item) => (
          <SingleBlogAuthor key={item.url} profile={item} />
        ))}
      </div>
    </>
  );
}
