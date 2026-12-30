import type { ReactNode } from "react";
import { BlogAuthor } from "@/features/blog/ui/components/BlogAuthor";
import { getRelatedBlogPosts } from "@/features/blog/lib/blogHelpers";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import { getBlogPost, getBlogPosts } from "@/features/blog/lib/blogPosts";
import { blogPostMetadata } from "@/features/blog/lib/blogMetadata";
import { BlogArticle } from "@/features/blog/ui/components/BlogArticle";
type Props = { params: Promise<{ slug: string }> };

// Blog posts prerender every published slug via generateStaticParams and "use cache".
// Resolving params directly avoids flashing a blank or skeleton shell on client navigation.
export const instant = false;

export async function generateStaticParams() {
  return (await getBlogPosts()).map(({ slug }) => ({ slug }));
}
export async function generateMetadata({ params }: Props) {
  const article = await getBlogArticleData((await params).slug);
  if (!article) notFound();
  return blogPostMetadata(article.post);
}
export default function BlogPostPage({ params }: Props) {
  return <BlogPostContent params={params} />;
}

async function BlogPostContent({ params }: Props) {
  const article = await getBlogArticleData((await params).slug);
  if (!article) notFound();
  const { post, related } = article;
  const defaultAuthor = <BlogAuthor />;
  const author = post.authors ? (
    <BlogAuthor authors={post.authors} />
  ) : (
    defaultAuthor
  );
  const relatedAuthorBySlug: Record<string, ReactNode> = Object.fromEntries(
    related.map((item) => [
      item.slug,
      item.authors ? (
        <BlogAuthor key={item.slug} authors={item.authors} compact />
      ) : (
        defaultAuthor
      ),
    ])
  );
  // Load MDX outside the cache so restored data never references client modules
  // that have not been registered in a fresh server process.
  const { default: Content } = await import(`@/content/blog/${post.slug}.mdx`);
  return (
    <BlogArticle
      author={author}
      relatedAuthorBySlug={relatedAuthorBySlug}
      post={post}
      related={related}
    >
      <Content />
    </BlogArticle>
  );
}

// Article data comes from local MDX files that only change on deploy, and
// each deployment gets a fresh ISR cache. A daily refresh keeps draft and
// future-dated posts from staying invisible after their publish date.
async function getBlogArticleData(slug: string) {
  "use cache";
  cacheLife("days");
  cacheTag("blog-posts");
  const post = await getBlogPost(slug);
  if (!post) return null;
  return { post, related: getRelatedBlogPosts(post, await getBlogPosts()) };
}
