import { describe, expect, test } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { assertOutreachMediaCapability } from "../../convex/lib/mediaCapabilityCore";
import { CSV_UTF8_BOM } from "./csv/csv";
import {
  buildDogfoodingOutreachDraft,
  buildDogfoodingSampleCsv,
  mapChannelToMediaTarget,
  scanDogfoodingContentForLeaks,
  selectDemoScenarioForBuyerGoal,
  type DogfoodingProspectSampleRow,
} from "./dogfoodingToolkitCore";
import { SAMPLE_OUTREACH_EXPORT_COLUMNS } from "./prospectExportColumns";

const SYNTHETIC_PROSPECTS: DogfoodingProspectSampleRow[] = [
  {
    displayName: "Zoë Müller, PhD",
    title: 'VP "Platform" Engineering',
    location: "Berlin, Germany",
    platform: "linkedin",
    profileUrl: "https://www.linkedin.com/in/zoe-muller-example",
    website: "https://example.test/zoe",
    fitScore: 95,
    whyTheyMatch:
      "Line 1\nLine 2: actively scaling distributed TypeScript teams",
  },
  {
    displayName: "=CMD|' /C calc'!A0",
    title: "+SUM(1,2) Founder",
    location: "-Austin, TX",
    platform: "twitter",
    profileUrl: "https://x.com/formula_test_demo",
    website: '@HYPERLINK("https://evil.example")',
    fitScore: 89,
    whyTheyMatch: "\t=1+1 posted about outbound bottlenecks",
  },
  {
    displayName: "Kenji Sato 🚀",
    title: "CTO",
    location: "Tokyo",
    platform: "twitter",
    profileUrl: "https://x.com/kenji_demo",
    fitScore: 72,
    whyTheyMatch: "Asked for developer recruiting referrals",
  },
];

describe("Dogfooding outreach toolkit (#304)", () => {
  test("exports UTF-8 BOM, RFC 4180 escaping, formula-injection neutralization, and best-first ranking", () => {
    const result = buildDogfoodingSampleCsv({
      buyerName: "Alex Rivera",
      prospects: SYNTHETIC_PROSPECTS,
      sampleLimit: 2,
      dateStamp: "2027-01-02",
    });

    expect(result.isEmpty).toBe(false);
    expect(result.rowCount).toBe(2);
    expect(result.fileName).toBe("reacherx-sample-alex-rivera-2027-01-02.csv");
    expect(result.columns).toEqual([...SAMPLE_OUTREACH_EXPORT_COLUMNS]);
    expect(result.csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(result.csv.endsWith("\r\n")).toBe(true);

    // UTF-8 accents, commas, doubled quotes, and embedded newline properly quoted
    expect(result.csv).toContain('"Zoë Müller, PhD"');
    expect(result.csv).toContain('"VP ""Platform"" Engineering"');
    expect(result.csv).toContain(
      '"Line 1\nLine 2: actively scaling distributed TypeScript teams"'
    );

    // Spreadsheet formula injection triggers neutralized with leading apostrophe
    expect(result.csv).toContain("'=CMD|' /C calc'!A0");
    expect(result.csv).toContain('"\'+SUM(1,2) Founder"');
    expect(result.csv).toContain('"\'-Austin, TX"');
    expect(result.csv).toContain(`"'@HYPERLINK(""https://evil.example"")"`);
    expect(result.csv).toContain("'\t=1+1 posted about outbound bottlenecks");

    // Ranked by fitScore descending (95, 89 kept; 72 truncated by sampleLimit=2)
    expect(result.csv).not.toContain("Kenji Sato");
  });

  test("handles empty results cleanly with header-only CSV and honest operator warning", () => {
    const empty = buildDogfoodingSampleCsv({
      buyerName: "Empty Test",
      prospects: [],
      dateStamp: "2027-01-02",
    });

    expect(empty.isEmpty).toBe(true);
    expect(empty.rowCount).toBe(0);
    expect(empty.warning).toMatch(/No qualified matches/i);
    expect(empty.csv).toBe(
      `${CSV_UTF8_BOM}Name,Title,Location,Platform,Profile URL,Website,Fit score,Why they match\r\n`
    );
  });

  test("validates sample CSV and clip attachments against real platform media capabilities", () => {
    const csvAttachment = {
      uploadId: "up_csv" as Id<"mediaUploads">,
      url: "https://storage.example.test/sample.csv",
      fileName: "sample.csv",
      mimeType: "text/csv",
      size: 12_000,
      kind: "file" as const,
    };
    const clipAttachment = {
      uploadId: "up_mp4" as Id<"mediaUploads">,
      url: "https://storage.example.test/demo.mp4",
      fileName: "demo.mp4",
      mimeType: "video/mp4",
      size: 3_500_000,
      kind: "video" as const,
    };

    // LinkedIn DM allows CSV + MP4 together
    const liDm = mapChannelToMediaTarget("linkedin_dm");
    expect(() =>
      assertOutreachMediaCapability({
        ...liDm,
        media: [csvAttachment, clipAttachment],
      })
    ).not.toThrow();

    // X/Twitter DM rejects CSV file attachments, accepts MP4 clip
    const xDm = mapChannelToMediaTarget("twitter_dm");
    expect(() =>
      assertOutreachMediaCapability({
        ...xDm,
        media: [csvAttachment],
      })
    ).toThrow(/cannot be attached to X\/Twitter/i);
    expect(() =>
      assertOutreachMediaCapability({
        ...xDm,
        media: [clipAttachment],
      })
    ).not.toThrow();

    // LinkedIn comment rejects video and CSV
    const liComment = mapChannelToMediaTarget("linkedin_comment");
    expect(() =>
      assertOutreachMediaCapability({
        ...liComment,
        media: [clipAttachment],
      })
    ).toThrow(/do not support video/i);
  });

  test("blocks accidental API keys, session cookies, and unintended personal emails or phones", () => {
    const cleanScan = scanDogfoodingContentForLeaks({
      artifacts: [
        {
          source: "sample.csv",
          content: "Maya Chen,maya@example.test,https://x.com/maya_demo",
        },
      ],
    });
    expect(cleanScan.clean).toBe(true);

    const dirtyScan = scanDogfoodingContentForLeaks({
      artifacts: [
        {
          source: "capture.json",
          content:
            "TREG_API_KEY=treg_secret1234567890 Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig real.person@acme.io +1 (415) 555-0199",
        },
      ],
    });
    expect(dirtyScan.clean).toBe(false);
    expect(dirtyScan.findings.map((f) => f.kind)).toEqual(
      expect.arrayContaining([
        "credential",
        "cookie_or_token",
        "unexpected_email",
        "unexpected_phone",
      ])
    );
  });

  test("generates approval-first drafts tailored to channel capabilities and maps demos/app scenarios", () => {
    expect(selectDemoScenarioForBuyerGoal("recruiting")).toBe(
      "find-candidates"
    );
    expect(selectDemoScenarioForBuyerGoal("investor_outreach")).toBe(
      "find-investors"
    );

    const liDraft = buildDogfoodingOutreachDraft({
      buyer: { name: "Alex Rivera", channel: "linkedin_dm" },
      desiredAudience: "Series A CTOs",
      sampleRows: SYNTHETIC_PROSPECTS.slice(0, 2),
      hasClipAttachment: true,
      csvFileName: "sample.csv",
    });
    expect(liDraft).toContain("Hey Alex,");
    expect(liDraft).toContain("sample.csv");
    expect(liDraft).not.toContain("—"); // No em dashes

    const xDraft = buildDogfoodingOutreachDraft({
      buyer: { name: "Sam Lee", channel: "twitter_dm" },
      desiredAudience: "Series A CTOs",
      sampleRows: SYNTHETIC_PROSPECTS.slice(0, 2),
      hasClipAttachment: true,
    });
    expect(xDraft).toContain("Zoë Müller, PhD");
    expect(xDraft).not.toContain("sample.csv");
  });
});
