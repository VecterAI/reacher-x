import { cacheLife, cacheTag } from "next/cache";
import { createBrandOgImageBytes } from "@/shared/lib/utils/opengraph/ogImageCore";
import { getBlogCategory } from "@/features/blog/lib/blogHelpers";
import { getBlogPosts } from "@/features/blog/lib/blogPosts";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ category: string }> }
) {
  const { category: slug } = await params;
  const category = getBlogCategory(slug);
  if (!category) return new Response("Category not found", { status: 404 });
  const posts = await getBlogPosts();
  if (!posts.some((post) => post.category === category.slug)) {
    return new Response("Category not found", { status: 404 });
  }
  const image = await cachedCategoryOgImage(category.label, category.slug);
  return new Response(image.bytes, {
    headers: {
      "Content-Type": image.contentType,
      "Cache-Control": image.cacheControl,
    },
  });
}

// Social images only change with a deploy, so one render per category per day
// is plenty. Lookups stay outside the cached section so unknown or empty
// categories keep returning dynamic 404s instead of a cached miss.
async function cachedCategoryOgImage(label: string, slug: string) {
  "use cache";
  cacheTag("og-images", `og-image:category:${slug}`);
  cacheLife({ stale: 300, revalidate: 86_400, expire: 604_800 });
  return createBrandOgImageBytes(label);
}
