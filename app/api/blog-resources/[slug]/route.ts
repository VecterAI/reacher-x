import { NextResponse } from "next/server";
import { getBlogPost, summarizeBlogPost } from "@/features/blog/lib/blogPosts";
import { getBlogAuthors } from "@/features/blog/lib/getBlogAuthor";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  const post = await getBlogPost((await params).slug);
  if (!post) {
    return NextResponse.json({ error: "Blog post not found" }, { status: 404 });
  }

  const authors = await getBlogAuthors(post.authors);

  return NextResponse.json(
    {
      post: summarizeBlogPost(post),
      author: authors[0],
      authors,
    },
    {
      headers: {
        "Cache-Control": "private, max-age=60",
      },
    }
  );
}
