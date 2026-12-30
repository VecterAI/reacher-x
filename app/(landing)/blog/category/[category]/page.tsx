import type { ReactNode } from "react";
import { BlogAuthor } from "@/features/blog/ui/components/BlogAuthor";
import { Suspense } from "react";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import {
  getPublishedBlogCategories,
  blogCategoryHref,
  getBlogCategory,
} from "@/features/blog/lib/blogHelpers";
import { blogListingMetadata } from "@/features/blog/lib/blogMetadata";
import { getBlogPosts, summarizeBlogPost } from "@/features/blog/lib/blogPosts";
import { BlogIndex } from "@/features/blog/ui/components/BlogIndex";
import { BlogIndexSkeleton } from "@/features/blog/ui/components/BlogIndexSkeleton";

type Props = { params: Promise<{ category: string }> };

// Category listings prerender every active category via generateStaticParams and "use cache".
// Resolving params directly avoids flashing a shell without the category's posts on navigation.
export const instant = false;

export async function generateStaticParams() {
  return getPublishedBlogCategories(await getBlogPosts()).map(({ slug }) => ({
    category: slug,
  }));
}
export async function generateMetadata({ params }: Props) {
  const category = getBlogCategory((await params).category);
  if (!category) notFound();
  return blogListingMetadata(
    category.label,
    blogCategoryHref(category.slug),
    category.description
  );
}
export default async function CategoryPage({ params }: Props) {
  const data = await getBlogCategoryData((await params).category);
  if (!data) notFound();
  const { category, categories, allPosts, categoryPosts } = data;
  const author = <BlogAuthor />;
  const authorBySlug: Record<string, ReactNode> = Object.fromEntries(
    allPosts
      .filter((post) => post.authors && post.authors.length > 0)
      .map((post) => [
        post.slug,
        <BlogAuthor key={post.slug} authors={post.authors} compact />,
      ])
  );
  // Resolve content first so the nuqs/useSearchParams fallback contains real
  // links for crawlers. Passing allPosts to BlogIndex lets category tab clicks
  // filter client-side in 0ms with zero extra network requests.
  return (
    <Suspense
      fallback={
        <BlogIndexSkeleton
          author={author}
          authorBySlug={authorBySlug}
          posts={categoryPosts}
          categories={categories}
          title={category.label}
        />
      }
    >
      <BlogIndex
        author={author}
        authorBySlug={authorBySlug}
        posts={allPosts}
        categories={categories}
        category={category.slug}
      />
    </Suspense>
  );
}

async function getBlogCategoryData(categorySlug: string) {
  "use cache";
  cacheLife("days");
  cacheTag("blog-posts");
  const category = getBlogCategory(categorySlug);
  if (!category) return null;
  const rawPosts = await getBlogPosts();
  const categories = getPublishedBlogCategories(rawPosts).map(
    ({ slug }) => slug
  );
  if (!categories.includes(category.slug)) return null;
  const allPosts = rawPosts.map(summarizeBlogPost);
  const categoryPosts = allPosts.filter(
    (post) => post.category === category.slug
  );
  return { category, categories, allPosts, categoryPosts };
}
