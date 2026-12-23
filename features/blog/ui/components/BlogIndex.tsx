"use client";

import type { ReactNode } from "react";

import { parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { useCallback, useEffect, useState, useTransition } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/shared/lib/utils";
import { marketingPageWidth } from "@/features/landing/ui/components/marketing/MarketingLayout";
import { BlogToolbar } from "./BlogToolbar";
import { InfiniteScrollTrigger } from "@/shared/ui/components/InfiniteScrollTrigger";
import {
  BLOG_PAGE_SIZE,
  blogCategoryHref,
  filterBlogPosts,
  getBlogCategory,
  type BlogCategory,
  type BlogPostSummary,
} from "../../lib/blogHelpers";
import { BlogCard } from "./BlogCard";

function parseCategoryFromPathname(
  pathname: string,
  categories: readonly BlogCategory[]
): BlogCategory | undefined {
  const match = /^\/blog\/category\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) {
    return undefined;
  }

  const candidate = getBlogCategory(decodeURIComponent(match[1]))?.slug;
  return candidate && categories.includes(candidate) ? candidate : undefined;
}

export function BlogIndex({
  author,
  posts,
  categories,
  category,
}: {
  author?: ReactNode;
  posts: BlogPostSummary[];
  categories: readonly BlogCategory[];
  category?: BlogCategory;
}) {
  const [activeCategory, setActiveCategory] = useState<
    BlogCategory | undefined
  >(category);
  const [{ q, page }, setQuery] = useQueryStates(
    { q: parseAsString.withDefault(""), page: parseAsInteger.withDefault(1) },
    { history: "replace", shallow: true }
  );

  useEffect(() => {
    setActiveCategory(category);
  }, [category]);

  useEffect(() => {
    const syncCategoryFromLocation = () => {
      const nextCategory = parseCategoryFromPathname(
        window.location.pathname,
        categories
      );
      setActiveCategory(nextCategory);
      const label = nextCategory ? getBlogCategory(nextCategory)?.label : null;
      document.title = label ?? "Blog";
    };

    window.addEventListener("popstate", syncCategoryFromLocation);
    return () => {
      window.removeEventListener("popstate", syncCategoryFromLocation);
    };
  }, [categories]);

  const handleSelectCategory = useCallback(
    (nextCategory: BlogCategory | undefined) => {
      if (nextCategory === activeCategory) {
        return;
      }

      setActiveCategory(nextCategory);
      const nextHref = `${blogCategoryHref(nextCategory)}${q ? `?q=${encodeURIComponent(q)}` : ""}`;
      window.history.pushState(null, "", nextHref);
      const label = nextCategory ? getBlogCategory(nextCategory)?.label : null;
      document.title = label ?? "Blog";
      if (page !== 1) {
        void setQuery({ page: 1 });
      }
    },
    [activeCategory, page, q, setQuery]
  );

  const categoryPosts = activeCategory
    ? posts.filter((post) => post.category === activeCategory)
    : posts;
  const filtered = filterBlogPosts(categoryPosts, q);
  const [isLoadingMore, startTransition] = useTransition();
  const pageCount = Math.max(1, Math.ceil(filtered.length / BLOG_PAGE_SIZE));
  const currentPage = Math.min(Math.max(page, 1), pageCount);
  const visiblePosts = filtered.slice(0, currentPage * BLOG_PAGE_SIZE);
  const reducedMotion = useReducedMotion();
  const showSummary = Boolean(q.trim() || !filtered.length);
  const summary = (
    <>
      <span className="font-mono tabular-nums">{filtered.length}</span>{" "}
      {filtered.length === 1 ? "post" : "posts"}
      {q.trim() ? ` matching “${q}”` : ""}
    </>
  );
  const transition = {
    duration: reducedMotion ? 0 : 0.2,
    ease: [0.22, 1, 0.36, 1] as const,
  };
  return (
    <div className={cn(marketingPageWidth, "py-12 md:py-16")}>
      <h1 className="mb-8 text-4xl font-medium text-balance md:text-5xl">
        {activeCategory ? getBlogCategory(activeCategory)?.label : "Blog"}
      </h1>
      <BlogToolbar
        categories={categories}
        category={activeCategory}
        query={q}
        onSearch={(query) => void setQuery({ q: query, page: 1 })}
        onSelectCategory={handleSelectCategory}
      />
      <section
        aria-label="Blog posts"
        aria-busy={isLoadingMore}
        className="relative"
      >
        <p role="status" className="sr-only">
          {summary}
        </p>
        <AnimatePresence initial={false} mode="popLayout">
          {showSummary && (
            <motion.p
              key="search-summary"
              aria-hidden="true"
              className="text-foreground mb-4 text-sm"
              initial={{ opacity: 0, y: reducedMotion ? 0 : -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reducedMotion ? 0 : -4 }}
              transition={transition}
            >
              {summary}
            </motion.p>
          )}
        </AnimatePresence>
        <motion.div
          layout={reducedMotion ? false : "position"}
          layoutDependency={showSummary}
          transition={{ layout: transition }}
          className="grid gap-x-8 gap-y-8 md:grid-cols-2 lg:grid-cols-3"
        >
          {visiblePosts.map((post) => (
            <BlogCard author={author} key={post.slug} post={post} featured />
          ))}
        </motion.div>
        <InfiniteScrollTrigger
          hasMore={currentPage < pageCount}
          isLoading={isLoadingMore}
          resultCount={visiblePosts.length}
          loadingLabel="Loading more posts"
          loadMoreLabel="Load more posts"
          onLoadMore={() => {
            if (isLoadingMore || currentPage >= pageCount) return;
            // Summaries are local MDX data already loaded with the page. The
            // transition keeps input responsive while the next batch renders.
            startTransition(async () => {
              await setQuery({ page: currentPage + 1 });
            });
          }}
        />
      </section>
    </div>
  );
}
