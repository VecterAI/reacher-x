import type { Metadata } from "next";
import {
  BLOG_DESCRIPTION,
  BLOG_ORIGIN,
  blogHref,
  blogImageUrl,
  getBlogPostAuthors,
  type BlogPostSummary,
} from "./blogHelpers";

export function blogListingMetadata(
  title = "Blog",
  pathname = "/blog",
  description = BLOG_DESCRIPTION
): Metadata {
  const image = `${BLOG_ORIGIN}${pathname}/opengraph-image`;
  return {
    metadataBase: new URL(BLOG_ORIGIN),
    title,
    description,
    alternates: {
      canonical: `${BLOG_ORIGIN}${pathname}`,
      types: {
        "application/rss+xml": `${BLOG_ORIGIN}/blog/feed.xml`,
        "text/markdown": `${BLOG_ORIGIN}/markdown${pathname}`,
      },
    },
    openGraph: {
      title,
      description,
      url: `${BLOG_ORIGIN}${pathname}`,
      siteName: "ReacherX",
      type: "website",
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: image, alt: title }],
    },
  };
}

export function blogPostMetadata(post: BlogPostSummary): Metadata {
  const url = `${BLOG_ORIGIN}${blogHref(post.slug)}`;
  const authors = getBlogPostAuthors(post);
  return {
    metadataBase: new URL(BLOG_ORIGIN),
    title: post.title,
    description: post.description,
    authors: authors.map((author) => ({ name: author.name, url: author.url })),
    alternates: {
      canonical: url,
      types: {
        "text/markdown": `${url}/markdown`,
        "application/rss+xml": `${BLOG_ORIGIN}/blog/feed.xml`,
      },
    },
    openGraph: {
      type: "article",
      title: post.title,
      description: post.description,
      url,
      siteName: "ReacherX",
      publishedTime: `${post.date}T00:00:00Z`,
      modifiedTime: `${post.updated ?? post.date}T00:00:00Z`,
      authors: authors.map((author) => author.url),
      tags: post.tags,
      images: [
        { url: blogImageUrl(post), width: 1200, height: 630, alt: post.title },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.description,
      images: [{ url: blogImageUrl(post), alt: post.title }],
    },
  };
}

export function blogPostStructuredData(post: BlogPostSummary) {
  const url = `${BLOG_ORIGIN}${blogHref(post.slug)}`;
  const authors = getBlogPostAuthors(post).map((author) => ({
    "@type": "Person" as const,
    name: author.name,
    url: author.url,
  }));
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    image: [blogImageUrl(post)],
    datePublished: `${post.date}T00:00:00Z`,
    dateModified: `${post.updated ?? post.date}T00:00:00Z`,
    mainEntityOfPage: url,
    url,
    author: authors.length === 1 ? authors[0] : authors,
    publisher: { "@type": "Organization", name: "ReacherX", url: BLOG_ORIGIN },
  };
}
