import { Suspense } from "react";
import type { BlogAuthorMetadata } from "../../lib/blogHelpers";
import { getBlogAuthor, getBlogAuthors } from "../../lib/getBlogAuthor";
import { BlogAuthorDetails } from "./BlogAuthorDetails";

async function CurrentBlogAuthor({
  authors,
  compact,
}: {
  authors?: readonly BlogAuthorMetadata[];
  compact?: boolean;
}) {
  if (authors && authors.length > 0) {
    const profiles = await getBlogAuthors(authors);
    return <BlogAuthorDetails profiles={profiles} compact={compact} />;
  }
  const profile = await getBlogAuthor();
  return <BlogAuthorDetails profile={profile} />;
}

export function BlogAuthor({
  authors,
  compact = false,
}: {
  authors?: readonly BlogAuthorMetadata[];
  compact?: boolean;
}) {
  const fallbackProfiles = authors?.map((author) => ({
    name: author.name,
    image: "",
    url: author.url,
    verified: false,
    role: author.role,
  }));
  return (
    <Suspense
      fallback={
        <BlogAuthorDetails profiles={fallbackProfiles} compact={compact} />
      }
    >
      <CurrentBlogAuthor authors={authors} compact={compact} />
    </Suspense>
  );
}
