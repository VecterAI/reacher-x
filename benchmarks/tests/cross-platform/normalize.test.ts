import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyProfileUrl,
  normalizeEmail,
  normalizeProfileUrl,
  normalizeXHandle,
  parseCandidateUrl,
  urlsMatchForPlatform,
} from "../../cross-platform/validation/normalize";

test("normalizes X handles and profile URLs while rejecting tweets and reserved routes", () => {
  assert.equal(normalizeXHandle("@AliceDev"), "alicedev");
  assert.equal(
    normalizeXHandle("https://twitter.com/AliceDev?s=20"),
    "alicedev"
  );
  assert.equal(
    normalizeXHandle("https://mobile.twitter.com/AliceDev/"),
    "alicedev"
  );
  assert.equal(
    normalizeProfileUrl("x", "http://x.com/AliceDev")?.url,
    "https://x.com/alicedev"
  );
  assert.equal(normalizeXHandle("https://x.com/AliceDev/status/123456"), null);
  assert.equal(normalizeXHandle("https://x.com/home"), null);
  assert.equal(normalizeXHandle("n/a"), null);
});

test("enforces person vs company kind on LinkedIn URLs", () => {
  const person = normalizeProfileUrl(
    "linkedin",
    "https://uk.linkedin.com/in/Alex-Rivera%2DDev/?trk=public_profile",
    "person"
  );
  assert.equal(person?.url, "https://www.linkedin.com/in/alex-rivera-dev");
  assert.equal(person?.kindMismatch, false);

  const companyReturnedForPerson = normalizeProfileUrl(
    "linkedin",
    "https://www.linkedin.com/company/acme-labs/",
    "person"
  );
  assert.equal(companyReturnedForPerson?.kindMismatch, true);

  const company = normalizeProfileUrl(
    "linkedin",
    "https://www.linkedin.com/company/acme-labs/about/",
    "company"
  );
  assert.equal(company?.url, "https://www.linkedin.com/company/acme-labs");
  assert.equal(company?.kindMismatch, false);

  assert.equal(
    normalizeProfileUrl(
      "linkedin",
      "https://linkedin.com/in/example",
      "person"
    ),
    null
  );
});

test("normalizes GitHub, Instagram, YouTube, Threads, Bluesky, website, and blog URLs", () => {
  assert.equal(
    normalizeProfileUrl("github", "https://github.com/SynUser/")?.url,
    "https://github.com/synuser"
  );
  assert.equal(
    normalizeProfileUrl("github", "https://github.com/orgs/syn-org", "company")
      ?.url,
    "https://github.com/syn-org"
  );
  // Repository URLs are not profile URLs.
  assert.equal(
    normalizeProfileUrl("github", "https://github.com/synuser/some-repo"),
    null
  );

  assert.equal(
    normalizeProfileUrl(
      "instagram",
      "https://www.instagram.com/SynCreator/?hl=en"
    )?.url,
    "https://www.instagram.com/syncreator"
  );
  assert.equal(
    normalizeProfileUrl("instagram", "https://www.instagram.com/p/abc123/"),
    null
  );

  assert.equal(
    normalizeProfileUrl(
      "youtube",
      "https://youtube.com/@SynChannel?feature=share"
    )?.url,
    "https://www.youtube.com/@synchannel"
  );
  assert.equal(
    normalizeProfileUrl(
      "youtube",
      "https://www.youtube.com/channel/UCaBcDeFg123"
    )?.url,
    "https://www.youtube.com/channel/UCaBcDeFg123"
  );
  assert.equal(
    normalizeProfileUrl(
      "youtube",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    ),
    null
  );

  assert.equal(
    normalizeProfileUrl("threads", "https://www.threads.com/@SynThreads")?.url,
    "https://www.threads.net/@synthreads"
  );
  assert.equal(
    normalizeProfileUrl(
      "bluesky",
      "https://bsky.app/profile/synuser.bsky.social/"
    )?.url,
    "https://bsky.app/profile/synuser.bsky.social"
  );

  assert.equal(
    normalizeProfileUrl("website", "http://www.syn-site.invalid/?utm_source=x")
      ?.url,
    "https://syn-site.invalid"
  );
  // Social network domains are rejected from website/blog slots.
  assert.equal(normalizeProfileUrl("website", "https://x.com/synalpha1"), null);
  assert.equal(parseCandidateUrl("user@example.org"), null);
});

test("classifies untyped profile URLs and evaluates exact equivalence cleanly", () => {
  assert.equal(
    classifyProfileUrl("https://synuser.substack.com/")?.platform,
    "blog"
  );
  assert.equal(
    classifyProfileUrl("https://www.syn-personal.invalid/")?.platform,
    "website"
  );
  assert.equal(
    classifyProfileUrl("https://twitter.com/SynHandle")?.url,
    "https://x.com/synhandle"
  );

  assert.equal(
    urlsMatchForPlatform(
      "website",
      "http://www.synsite.invalid/en/?utm_medium=social",
      ["https://synsite.invalid"]
    ),
    true
  );
  assert.equal(
    urlsMatchForPlatform(
      "linkedin",
      "https://www.linkedin.com/company/syn-org",
      ["https://www.linkedin.com/in/syn-person"],
      "person"
    ),
    false
  );
  assert.equal(
    normalizeEmail("  User+Tag@SynDomain.INVALID "),
    "user+tag@syndomain.invalid"
  );
  assert.equal(normalizeEmail("not an email"), null);
});

test("keeps non-default ports on website and blog URLs, including the root fallback", () => {
  assert.equal(
    normalizeProfileUrl("website", "https://portfolio.invalid:8443/me/")?.url,
    "https://portfolio.invalid:8443/me"
  );
  assert.equal(
    normalizeProfileUrl("website", "https://portfolio.invalid:443/me")?.url,
    "https://portfolio.invalid/me"
  );
  assert.equal(
    urlsMatchForPlatform(
      "website",
      "https://portfolio.invalid:9443/me",
      ["https://portfolio.invalid:8443/me"],
      "person"
    ),
    false
  );
  assert.equal(
    urlsMatchForPlatform(
      "website",
      "https://portfolio.invalid:9443/",
      ["https://portfolio.invalid:8443"],
      "person"
    ),
    false
  );
  assert.equal(
    urlsMatchForPlatform(
      "website",
      "https://portfolio.invalid:8443/en",
      ["https://portfolio.invalid:8443"],
      "person"
    ),
    true
  );
  assert.equal(
    urlsMatchForPlatform(
      "blog",
      "https://blog.portfolio.invalid:8080/posts",
      ["https://blog.portfolio.invalid/posts"],
      "person"
    ),
    false
  );
});
