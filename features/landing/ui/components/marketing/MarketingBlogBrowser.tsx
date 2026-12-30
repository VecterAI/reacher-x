"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/shared/ui/components/Carousel";
import { BlogCard } from "@/features/blog/ui/components/BlogCard";
import type { BlogPostSummary } from "@/features/blog/lib/blogHelpers";
import { PillSelector } from "@/shared/ui/components/pill-navigation/PillSelector";
import { MarketingCarouselEdgeFades } from "./MarketingCarouselEdgeFades";
import { marketingButton, marketingSectionTitle } from "./MarketingLayout";

type CategoryTab = { slug: string; label: string };

const ALL_TAB = "all";
// Posts arrive in /blog publish order (newest first), so every new post
// surfaces here automatically.
const MAX_ALL_POSTS = 12;

/** Homepage blog slice: the /blog tabs above a carousel of /blog cards. */
export function MarketingBlogBrowser({
  posts,
  categories,
  author,
  authorBySlug,
}: {
  posts: BlogPostSummary[];
  categories: CategoryTab[];
  author: ReactNode;
  authorBySlug?: Record<string, ReactNode>;
}) {
  const [active, setActive] = useState(ALL_TAB);
  const [api, setApi] = useState<CarouselApi>();
  const [plugins] = useState(() => [WheelGesturesPlugin()]);

  const activeLabel =
    active === ALL_TAB
      ? null
      : (categories.find((category) => category.slug === active)?.label ??
        null);

  const visible =
    active === ALL_TAB
      ? posts.slice(0, MAX_ALL_POSTS)
      : posts.filter((post) => post.category === active);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-5">
        <h2 id="marketing-blog-heading" className={marketingSectionTitle}>
          {activeLabel ? `${activeLabel}.` : "Blog."}
        </h2>
      </div>
      {categories.length > 0 ? (
        <div className="mt-8">
          <PillSelector
            items={[
              { value: ALL_TAB, label: "All" },
              ...categories.map((category) => ({
                value: category.slug,
                label: category.label,
              })),
            ]}
            value={active}
            onValueChange={setActive}
            label="Filter posts by category"
          />
        </div>
      ) : null}
      {visible.length > 0 ? (
        <div className="mt-10" key={active}>
          <div className="relative">
            <Carousel
              setApi={setApi}
              plugins={plugins}
              tabIndex={0}
              opts={{ align: "start", dragFree: true }}
              className="capability-carousel"
              aria-label="Blog posts"
            >
              <CarouselContent
                className="-ml-6 touch-pan-y touch-pinch-zoom"
                viewportClassName="overflow-visible"
              >
                {visible.map((post) => (
                  <CarouselItem
                    key={post.slug}
                    className="basis-[86%] pl-6 sm:basis-[380px] lg:basis-[420px]"
                  >
                    <BlogCard
                      author={authorBySlug?.[post.slug] ?? author}
                      post={post}
                      featured
                    />
                  </CarouselItem>
                ))}
              </CarouselContent>
            </Carousel>
            <MarketingCarouselEdgeFades
              api={api}
              defaultRightFade={visible.length > 3}
            />
          </div>
          <div className="mt-8">
            <Link
              href="/blog"
              className={marketingButton({ variant: "outline" })}
            >
              Read the blog
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
