import type { ReactNode } from "react";
import { BlogAuthor } from "@/features/blog/ui/components/BlogAuthor";
import { getPublishedBlogCategories } from "@/features/blog/lib/blogHelpers";
import { Suspense } from "react";
import { cacheLife, cacheTag } from "next/cache";
import { BlogIndex } from "@/features/blog/ui/components/BlogIndex";
import { BlogIndexSkeleton } from "@/features/blog/ui/components/BlogIndexSkeleton";
import { getBlogPosts, summarizeBlogPost } from "@/features/blog/lib/blogPosts";
import { blogListingMetadata } from "@/features/blog/lib/blogMetadata";

export const metadata = {
  ...blogListingMetadata(),
  title: { absolute: "Blog" },
};
export default function BlogPage() {
  return <BlogPageContent author={<BlogAuthor />} />;
}

async function BlogPageContent({ author }: { author: ReactNode }) {
  "use cache";
  // The listing is built from local MDX files that only change on deploy. A
  // daily refresh keeps draft and future-dated posts discoverable right after
  // their publish date instead of up to 30 days later.
  cacheLife("days");
  cacheTag("blog-posts");
  const posts = (await getBlogPosts()).map(summarizeBlogPost);
  const categories = getPublishedBlogCategories(posts).map(({ slug }) => slug);
  const authorBySlug: Record<string, ReactNode> = Object.fromEntries(
    posts
      .filter((post) => post.authors && post.authors.length > 0)
      .map((post) => [
        post.slug,
        <BlogAuthor key={post.slug} authors={post.authors} compact />,
      ])
  );
  // This boundary handles nuqs/useSearchParams, not content I/O. Resolving the
  // local posts first keeps real article links in the prerendered fallback.
  return (
    <Suspense
      fallback={
        <BlogIndexSkeleton
          author={author}
          authorBySlug={authorBySlug}
          posts={posts}
          categories={categories}
        />
      }
    >
      <BlogIndex
        author={author}
        authorBySlug={authorBySlug}
        posts={posts}
        categories={categories}
      />
    </Suspense>
  );
}
