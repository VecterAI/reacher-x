import assert from "node:assert/strict";
import { test } from "node:test";
import { getPublishedBlogCategories } from "../features/blog/lib/blogHelpers";
import { getBlogPosts } from "../features/blog/lib/blogPosts";

if (!process.env.BLOG_TEST_URL) {
  throw new Error(
    "Start a production preview (pnpm start --port 3107), then run BLOG_TEST_URL=http://127.0.0.1:3107 pnpm test:blog:http"
  );
}
const testUrl = new URL(process.env.BLOG_TEST_URL);
if (
  !["http:", "https:"].includes(testUrl.protocol) ||
  testUrl.pathname !== "/" ||
  testUrl.search ||
  testUrl.hash ||
  testUrl.username ||
  testUrl.password
) {
  throw new Error(
    "BLOG_TEST_URL must be an HTTP(S) origin without credentials, a path, query, or fragment"
  );
}
const origin = testUrl.origin;
async function request(path: string, headers?: HeadersInit) {
  return fetch(`${origin}${path}`, { headers, redirect: "manual" });
}

// Run this first against a freshly started production server. HTTP 200 alone
// can hide a streamed RSC error after the static article shell was sent.
test("demo article cold loads and repeated RSC requests have no render errors", async () => {
  const path = "/blog/reach-out-and-get-replies";
  for (const headers of [{ RSC: "1" }, { RSC: "1" }, undefined]) {
    const response = await request(path, headers);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.doesNotMatch(body, /\b[0-9a-f]+:E\{"digest":/);
    assert.doesNotMatch(body, /data-dgst="[^"]+"/);
    assert.ok(body.includes("reach-out-unicode-formatting"));
    assert.ok(body.includes("reach-out-message-bubbles"));
    if (headers) {
      assert.match(
        response.headers.get("content-type") ?? "",
        /text\/x-component/
      );
    } else {
      assert.match(body, /data-demo-scenario="reach-out-unicode-formatting"/);
      assert.match(body, /data-demo-scenario="reach-out-message-bubbles"/);
    }
  }
});

test("anonymous blog index and all category pages return readable HTML", async () => {
  for (const path of [
    "/blog",
    "/blog/category/announcements",
    "/blog/category/perspectives",
    "/blog/category/tutorials",
    "/blog/category/engineering",
    "/blog/category/use-cases",
    "/blog/category/comparisons",
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type")!, /text\/html/);
    const html = await response.text();
    assert.match(html, /<h1/);
    assert.match(html, /id="blog-content" tabindex="-1"/);
    assert.doesNotMatch(html, /Authoring example — not published/);
    assert.ok(html.includes('href="/blog/'), path);
    if (path === "/blog") assert.match(html, /<title>Blog<\/title>/);
  }
});

test("all published articles expose content, metadata, JSON-LD and unique PNG images", async () => {
  const images = new Set<string>();
  for (const post of await getBlogPosts()) {
    const response = await request(`/blog/${post.slug}`);
    assert.equal(response.status, 200, post.slug);
    const html = await response.text();
    assert.ok(html.includes(post.title.replace(/&/g, "&amp;")), post.slug);
    assert.match(html, /property="og:type" content="article"/);
    assert.ok(html.includes(`https://reacherx.com/blog/${post.slug}`));
    assert.match(html, /name="twitter:card" content="summary_large_image"/);
    const json = html.match(
      /<script type="application\/ld\+json">([^<]+)<\/script>/
    )?.[1];
    assert.ok(json, post.slug);
    assert.equal(JSON.parse(json)["@type"], "BlogPosting");
    for (const heading of post.headings)
      assert.ok(html.includes(`id="${heading.id}"`), heading.id);
    const image = await request(`/blog/${post.slug}/opengraph-image`);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type")!, /image\/png/);
    const bytes = Buffer.from(await image.arrayBuffer());
    assert.equal(bytes.readUInt32BE(16), 1200);
    assert.equal(bytes.readUInt32BE(20), 630);
    images.add(bytes.toString("base64"));
  }
  assert.equal(images.size, (await getBlogPosts()).length);
});

test("marketing, blog listing, and category pages expose unique generated social images", async () => {
  const posts = await getBlogPosts();
  const categories = getPublishedBlogCategories(posts);
  const paths = [
    "/blog/opengraph-image",
    "/home/opengraph-image",
    "/pricing/opengraph-image",
    ...categories.map(
      (category) => `/blog/category/${category.slug}/opengraph-image`
    ),
  ];
  const images = new Set<string>();
  for (const path of paths) {
    const image = await request(path);
    assert.equal(image.status, 200, path);
    assert.match(image.headers.get("content-type")!, /image\/png/);
    const bytes = Buffer.from(await image.arrayBuffer());
    assert.equal(bytes.readUInt32BE(16), 1200);
    assert.equal(bytes.readUInt32BE(20), 630);
    images.add(bytes.toString("base64"));
  }
  assert.equal(images.size, paths.length);

  const pricingHtml = await (await request("/pricing")).text();
  assert.match(
    pricingHtml,
    /<meta property="og:image" content="https:\/\/reacherx\.com\/pricing\/opengraph-image"/
  );
  const engineeringHtml = await (
    await request("/blog/category/engineering")
  ).text();
  assert.match(
    engineeringHtml,
    /https:\/\/reacherx\.com\/blog\/category\/engineering\/opengraph-image/
  );
});

test("draft, unknown, malformed and invalid category URLs return actual HTTP 404", async () => {
  for (const path of [
    "/blog/authoring-example",
    "/blog/authoring-example/markdown",
    "/blog/authoring-example/opengraph-image",
    "/blog/not-a-post",
    "/blog/category/no-such-category",
    "/blog/category/no-such-category/opengraph-image",
    "/blog/category/demo-content",
    "/blog/category/demo-content/opengraph-image",
    "/blog/example-context-before-reply",
    "/blog/example-field-note",
    "/blog/example-product-walkthrough",
    "/blog/example-release-note",
    "/blog/example-review-queue",
    "/blog/example-targeting-brief",
    "/blog/example-weekly-review",
    "/blog/explore-the-reacherx-codebase",
    "/blog/welcome-to-the-reacherx-blog",
    "/blog/write-a-better-targeting-brief",
    "/blog/a/b/c",
    "/blog/UPPERCASE",
    "/blog/not-a-post.png",
    "/blog/not-a-post.html",
  ]) {
    const response = await request(path);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(await response.text(), /private draft demonstrating/);
  }
});

test("Markdown stays at its dedicated URL while HTML URLs never vary by Accept", async () => {
  const slug = "reach-out-and-get-replies";
  const direct = await request(`/blog/${slug}/markdown`);
  assert.equal(direct.status, 200);
  const markdown = await direct.text();
  assert.match(markdown, /^# /);
  assert.doesNotMatch(markdown, /<BlogImage|<BlogCallout/);
  assert.match(
    direct.headers.get("cache-control")!,
    /s-maxage=\d+/,
    "markdown must stay CDN-cacheable"
  );
  for (const accept of [
    "text/markdown, text/html",
    "text/markdown;q=0, text/html",
    "text/markdown;q=0.5,*/*;q=1",
    undefined,
  ]) {
    const html = await request(
      `/blog/${slug}`,
      accept ? { Accept: accept } : undefined
    );
    assert.match(html.headers.get("content-type")!, /text\/html/);
    const varyDirectives = (html.headers.get("vary") ?? "")
      .split(",")
      .map((directive) => directive.trim().split(";")[0].toLowerCase());
    assert.ok(
      !varyDirectives.includes("accept"),
      `HTML must not vary by Accept: ${accept}`
    );
  }
  assert.match(
    (await request(`/blog/${slug}`)).headers.get("link") ?? "",
    /rel="alternate"; type="text\/markdown"/
  );
});

test("feeds and sitemap contain published URLs and exclude drafts", async () => {
  for (const path of [
    "/blog/feed.xml",
    "/blog/sitemap.md",
    "/sitemap.xml",
    "/llms.txt",
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    const content = await response.text();
    assert.match(content, /reach-out-and-get-replies/);
    assert.doesNotMatch(content, /authoring-example|example-|demo-content/);
  }
  const robots = await request("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Allow: \//);
  const search = await request("/blog?q=targeting");
  assert.equal(search.headers.get("x-robots-tag"), "noindex, follow");
});

test("existing private routes still redirect anonymous requests to authentication", async () => {
  const response = await request("/agent/setup");
  assert.ok([302, 303, 307, 308].includes(response.status));
  assert.ok(response.headers.get("location"));
});

test("wide tables preserve column headers, numeric alignment, and keyboard access", async () => {
  const response = await request("/blog/examples/content");
  assert.equal(response.status, 200);
  const html = await response.text();
  const tables = [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)];
  assert.equal(tables.length, 2);
  assert.match(
    html,
    /role="region" aria-label="Scrollable table" tabindex="0"/
  );
  const headers = [...tables[1][1].matchAll(/<th\b([^>]*)>/g)];
  assert.equal(headers.length, 6);
  assert.ok(
    headers.every(([, attributes]) => attributes.includes('scope="col"'))
  );
  assert.match(tables[1][1], /text-align:right[^>]*blog-table-number/);
  assert.match(tables[1][1], /1,280/);
  assert.match(tables[1][1], /No conversations collected yet/);
});

test("footnotes have valid reference and return targets", async () => {
  const html = await (await request("/blog/examples/content")).text();
  const reference = html.match(
    /<a href="#([^"]+)" id="([^"]+)" data-footnote-ref/
  );
  assert.ok(reference);
  assert.ok(html.includes(`id="${reference[1]}"`));
  assert.ok(html.includes(`href="#${reference[2]}" data-footnote-backref`));
  assert.match(html, /data-footnotes/);
});

test("the public preview has media, is noindex, and stays out of discovery", async () => {
  const response = await request("/blog/examples/content");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /reading-demo.mp4/);
  assert.match(html, /reading-demo.vtt/);
  assert.match(html, /Play animation/);
  assert.match(html, /media-theme/);
  assert.doesNotMatch(html, /href="\/blog\/category\/engineering"/);
  assert.match(html, />audience\.ts<\/span>/);
  for (const asset of ["png", "gif", "mp4", "vtt"]) {
    const media = await request(`/blog-media/reading-demo.${asset}`);
    assert.equal(media.status, 200, asset);
    assert.ok((await media.arrayBuffer()).byteLength > 0);
  }
  const videoRange = await request("/blog-media/reading-demo.mp4", {
    Range: "bytes=0-99",
  });
  assert.equal(videoRange.status, 206);
  assert.equal((await videoRange.arrayBuffer()).byteLength, 100);
  for (const path of [
    "/blog/feed.xml",
    "/blog/sitemap.md",
    "/sitemap.xml",
    "/llms.txt",
  ]) {
    assert.doesNotMatch(
      await (await request(path)).text(),
      /examples\/content|content-preview/
    );
  }
  for (const path of [
    "/blog/examples/secret",
    "/blog/examples/content/markdown",
  ])
    assert.equal((await request(path)).status, 404);
});

test("article task checkboxes have visible native labels", async () => {
  const response = await request("/blog/examples/content");
  assert.equal(response.status, 200);
  const html = await response.text();
  const labels = [
    ...html.matchAll(/<label><input type="checkbox"[^>]*>(.*?)<\/label>/g),
  ];
  assert.equal(labels.length, 4);
  assert.ok(labels[0][1].includes("The heading is visible."));
  assert.ok(labels[3][1].includes("The layout works on a phone."));
});

test("all real articles render their curated Explore paths and equivalent readable Markdown", async () => {
  const posts = await getBlogPosts();
  for (const post of posts) {
    const html = await (await request(`/blog/${post.slug}`)).text();
    const explore = html.match(
      /<section aria-labelledby="related-posts"[\s\S]*?<\/section>/
    )?.[0];
    assert.ok(explore, post.slug);
    const targets = [...explore.matchAll(/href="\/blog\/([a-z0-9-]+)"/g)].map(
      (match) => match[1]
    );
    assert.deepEqual(targets, post.related, post.slug);
    assert.doesNotMatch(explore, /example-|demo-content/);
    const response = await request(`/blog/${post.slug}/markdown`);
    assert.equal(response.status, 200, post.slug);
    const markdown = await response.text();
    assert.ok(markdown.startsWith(`# ${post.title}`), post.slug);
    for (const heading of post.headings)
      assert.ok(
        markdown.includes(heading.text),
        `${post.slug}: ${heading.text}`
      );
    if (post.content.includes("BlogMediaPlaceholder")) {
      assert.match(markdown, /Media placeholder:/);
      assert.match(html, /<figure[^>]*data-media-placeholder/);
      assert.match(html, /bg-amber-100/);
      assert.match(html, /<figcaption[^>]*>[\s\S]*?<\/figcaption>/);
    }
    assert.doesNotMatch(
      markdown,
      /<BlogCallout|<BlogVideo|<BlogImage|<BlogMediaPlaceholder/
    );
    const data = JSON.parse(
      html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)![1]
    );
    assert.equal(data.datePublished, `${post.date}T00:00:00Z`);
    assert.equal(data.dateModified, `${post.updated ?? post.date}T00:00:00Z`);
  }
});

test("invalid pagination and special search input still return accessible listing HTML", async () => {
  for (const query of [
    "page=-1",
    "page=0",
    "page=99999",
    "page=banana",
    "q=%3Cscript%3E",
    "q=%E6%97%A5%E6%9C%AC",
    "q=%20%20",
  ]) {
    const response = await request(`/blog?${query}`);
    assert.equal(response.status, 200, query);
    assert.match(await response.text(), /id="blog-content"/);
  }
});
