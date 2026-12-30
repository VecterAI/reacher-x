// @vitest-environment node
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { BlogPostSummary } from "@/features/blog/lib/blogHelpers";

vi.mock("next/link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("embla-carousel-wheel-gestures", () => ({
  WheelGesturesPlugin: () => ({}),
}));
vi.mock("@/shared/ui/components/Carousel", () => ({
  Carousel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CarouselContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  CarouselItem: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("./MarketingCarouselEdgeFades", () => ({
  MarketingCarouselEdgeFades: () => null,
}));

import { MarketingBlogBrowser } from "./MarketingBlogBrowser";

const posts: BlogPostSummary[] = [
  {
    slug: "export-people-to-csv",
    title: "Export your people to CSV",
    description: "Download your list.",
    date: "2026-12-30",
    updated: "2026-12-30",
    category: "announcements",
    readingMinutes: 3,
    related: [],
    tags: [],
    draft: false,
    featured: false,
    authors: [
      {
        name: "Salman",
        role: "Founder, ReacherX",
        url: "https://x.com/ReacherXfounder",
      },
      {
        name: "Khalid Ahammed",
        role: "Contributor",
        url: "https://x.com/khalid999devs",
      },
    ],
  },
  {
    slug: "default-author-post",
    title: "Default author post",
    description: "Uses the shared author node.",
    date: "2026-12-01",
    updated: "2026-12-01",
    category: "announcements",
    readingMinutes: 2,
    related: [],
    tags: [],
    draft: false,
    featured: false,
  },
];

test("renders per-slug author overrides and falls back to the default author", () => {
  const html = renderToStaticMarkup(
    <MarketingBlogBrowser
      posts={posts}
      categories={[{ slug: "announcements", label: "Updates" }]}
      author={<span data-testid="default-author">Salman only</span>}
      authorBySlug={{
        "export-people-to-csv": (
          <span data-testid="multi-author">Salman, Khalid Ahammed</span>
        ),
      }}
    />
  );

  expect(html).toContain("Salman, Khalid Ahammed");
  expect(html).toContain("Salman only");
});
