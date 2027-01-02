import { buildCsv, type CsvCellValue } from "./csv/csv";
import {
  getProspectExportColumnLabel,
  normalizeProspectExportColumns,
  SAMPLE_OUTREACH_EXPORT_COLUMNS,
  type ProspectExportColumnKey,
} from "./prospectExportColumns";
import type { WorkspaceUseCaseKey } from "./workspaceUseCases";

export type DogfoodingOutreachChannel =
  | "linkedin_dm"
  | "linkedin_comment"
  | "twitter_dm"
  | "twitter_reply";

export interface DogfoodingTargetBuyer {
  name: string;
  role?: string;
  company?: string;
  channel: DogfoodingOutreachChannel;
  handleOrUrl?: string;
}

export interface DogfoodingProspectSampleRow {
  displayName: string;
  title?: string;
  location?: string;
  platform: "twitter" | "linkedin";
  profileUrl?: string;
  website?: string;
  fitScore?: number;
  whyTheyMatch?: string;
  linkedInUsername?: string;
  xUsername?: string;
  email?: string;
  phone?: string;
}

export interface DogfoodingSampleCsvResult {
  csv: string;
  fileName: string;
  rowCount: number;
  isEmpty: boolean;
  columns: ProspectExportColumnKey[];
  warning?: string;
}

export interface DogfoodingLeakFinding {
  kind:
    | "credential"
    | "cookie_or_token"
    | "unexpected_email"
    | "unexpected_phone";
  match: string;
  source: string;
}

export interface DogfoodingAttachmentDescriptor {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: "image" | "gif" | "video" | "file";
}

export const DEFAULT_DOGFOODING_SAMPLE_LIMIT = 15;
export const MAX_DOGFOODING_SAMPLE_LIMIT = 25;

const DEMO_SCENARIO_BY_USE_CASE: Record<WorkspaceUseCaseKey, string> = {
  customer_prospecting: "find-potential-customers",
  recruiting: "find-candidates",
  partnership_outreach: "find-partners",
  investor_outreach: "find-investors",
  user_research_recruitment: "find-research-participants",
  creator_outreach: "find-creators",
  community_growth: "find-community-members",
  podcast_speaker_sourcing: "find-podcast-guests",
  general_outreach: "find-potential-customers",
};

const CREDENTIAL_PATTERNS: ReadonlyArray<{
  kind: "credential" | "cookie_or_token";
  pattern: RegExp;
}> = [
  { kind: "credential", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "credential", pattern: /\btreg_[A-Za-z0-9_-]{12,}\b/g },
  { kind: "credential", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: "credential", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  {
    kind: "credential",
    pattern:
      /\b(?:OPENROUTER|SOCIALAPI|TREG|UNIPILE|CONVEX|WORKOS|RESEND|LINKDAPI)_[A-Z0-9_]*\s*=\s*\S+/g,
  },
  { kind: "cookie_or_token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi },
  {
    kind: "cookie_or_token",
    pattern:
      /\b(?:auth_token|ct0|li_at|wos-session|cookie)\s*[:=]\s*[^\s;]{8,}/gi,
  },
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /\+?\d[\d\s().-]{8,}\d/g;

export function selectDemoScenarioForBuyerGoal(
  useCaseKey: WorkspaceUseCaseKey = "customer_prospecting"
): string {
  return DEMO_SCENARIO_BY_USE_CASE[useCaseKey] ?? "find-potential-customers";
}

function slugifyFileSegment(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "sample"
  );
}

function getSampleCellValue(
  key: ProspectExportColumnKey,
  row: DogfoodingProspectSampleRow
): CsvCellValue {
  switch (key) {
    case "name":
      return row.displayName;
    case "title":
      return row.title;
    case "location":
      return row.location;
    case "platform":
      return row.platform === "twitter" ? "X" : "LinkedIn";
    case "type":
      return "Person";
    case "profileUrl":
      return row.profileUrl;
    case "linkedInUsername":
      return row.linkedInUsername;
    case "xUsername":
      return row.xUsername;
    case "website":
      return row.website;
    case "fitScore":
      return row.fitScore;
    case "whyTheyMatch":
      return row.whyTheyMatch;
    case "stage":
      return "New";
    case "added":
      return "";
    case "email":
      return row.email;
    case "phone":
      return row.phone?.replaceAll("-", " ");
  }
}

/**
 * Builds a clean, Excel/Sheets-safe buyer sample CSV reusing the canonical
 * RFC 4180 + formula-injection-protected builder from `shared/lib/csv/csv.ts`.
 */
export function buildDogfoodingSampleCsv(args: {
  buyerName: string;
  prospects: readonly DogfoodingProspectSampleRow[];
  sampleLimit?: number;
  columns?: readonly ProspectExportColumnKey[];
  dateStamp?: string;
}): DogfoodingSampleCsvResult {
  const columns = normalizeProspectExportColumns(
    args.columns ?? SAMPLE_OUTREACH_EXPORT_COLUMNS
  );
  const limit = Math.max(
    1,
    Math.min(
      MAX_DOGFOODING_SAMPLE_LIMIT,
      Math.floor(args.sampleLimit ?? DEFAULT_DOGFOODING_SAMPLE_LIMIT)
    )
  );
  const ranked = [...args.prospects]
    .sort((a, b) => (b.fitScore ?? -1) - (a.fitScore ?? -1))
    .slice(0, limit);

  const header = columns.map(getProspectExportColumnLabel);
  const rows = ranked.map((prospect) =>
    columns.map((key) => getSampleCellValue(key, prospect))
  );
  const csv = buildCsv(header, rows, { includeBom: true });
  const datePart = args.dateStamp ?? new Date().toISOString().slice(0, 10);
  const fileName = `reacherx-sample-${slugifyFileSegment(args.buyerName)}-${datePart}.csv`;

  return {
    csv,
    fileName,
    rowCount: ranked.length,
    isEmpty: ranked.length === 0,
    columns,
    ...(ranked.length === 0
      ? {
          warning:
            "No qualified matches were provided. Export contains headers only; wait for workspace discovery to finish or run against a synthetic demos/app scenario.",
        }
      : {}),
  };
}

/**
 * Scans exported sample CSVs, outreach drafts, and capture metadata to block
 * accidental secret, cookie, or unintended personal-data exposure before upload.
 */
export function scanDogfoodingContentForLeaks(args: {
  artifacts: ReadonlyArray<{ source: string; content: string }>;
  allowEmails?: boolean;
  allowPhones?: boolean;
  allowedEmails?: readonly string[];
}): { clean: boolean; findings: DogfoodingLeakFinding[] } {
  const findings: DogfoodingLeakFinding[] = [];
  const allowedEmailSet = new Set(
    (args.allowedEmails ?? []).map((email) => email.trim().toLowerCase())
  );

  for (const artifact of args.artifacts) {
    for (const { kind, pattern } of CREDENTIAL_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of artifact.content.matchAll(pattern)) {
        findings.push({
          kind,
          match: match[0].slice(0, 24),
          source: artifact.source,
        });
      }
    }

    if (!args.allowEmails) {
      EMAIL_PATTERN.lastIndex = 0;
      for (const match of artifact.content.matchAll(EMAIL_PATTERN)) {
        const normalized = match[0].toLowerCase();
        if (
          normalized.endsWith("@example.test") ||
          normalized.endsWith("@example.com") ||
          allowedEmailSet.has(normalized)
        ) {
          continue;
        }
        findings.push({
          kind: "unexpected_email",
          match: match[0],
          source: artifact.source,
        });
      }
    }

    if (!args.allowPhones) {
      PHONE_PATTERN.lastIndex = 0;
      for (const match of artifact.content.matchAll(PHONE_PATTERN)) {
        const digits = match[0].replace(/\D/g, "");
        if (digits.length < 10) continue;
        findings.push({
          kind: "unexpected_phone",
          match: match[0],
          source: artifact.source,
        });
      }
    }
  }

  return {
    clean: findings.length === 0,
    findings,
  };
}

export function mapChannelToMediaTarget(channel: DogfoodingOutreachChannel): {
  platform: "twitter" | "linkedin";
  surface: "dm" | "comment";
} {
  switch (channel) {
    case "linkedin_dm":
      return { platform: "linkedin", surface: "dm" };
    case "linkedin_comment":
      return { platform: "linkedin", surface: "comment" };
    case "twitter_dm":
      return { platform: "twitter", surface: "dm" };
    case "twitter_reply":
      return { platform: "twitter", surface: "comment" };
  }
}

/**
 * Generates a short, conversational, approval-first outreach draft tailored
 * to the channel's actual attachment support (CSV attaches natively on
 * LinkedIn DM; X uses clip + inline top-match summary).
 */
export function buildDogfoodingOutreachDraft(args: {
  buyer: DogfoodingTargetBuyer;
  desiredAudience: string;
  sampleRows: readonly DogfoodingProspectSampleRow[];
  hasClipAttachment: boolean;
  csvFileName?: string;
}): string {
  const firstName = args.buyer.name.trim().split(/\s+/)[0] || "there";
  const topHighlights = args.sampleRows.slice(0, 3).map((row) => {
    const rolePart = row.title ? ` (${row.title})` : "";
    const reasonPart = row.whyTheyMatch ? `: ${row.whyTheyMatch}` : "";
    return `- ${row.displayName}${rolePart}${reasonPart}`;
  });

  const canAttachCsv = args.buyer.channel === "linkedin_dm";
  const attachmentLine = canAttachCsv
    ? args.hasClipAttachment
      ? `Attached a short clip of how it runs plus a ${args.sampleRows.length}-person CSV sample (${args.csvFileName ?? "sample.csv"}) with profile links and reasons.`
      : `Attached a ${args.sampleRows.length}-person CSV sample (${args.csvFileName ?? "sample.csv"}) with profile links and reasons.`
    : args.hasClipAttachment
      ? `Attached a short clip showing the workflow. Here are a few of the ${args.sampleRows.length} matches from the sample:`
      : `Here are a few of the ${args.sampleRows.length} matches from the sample:`;

  const lines = [
    `Hey ${firstName},`,
    "",
    `Put together a quick sample of ${args.desiredAudience} using ReacherX so you can see real output instead of a pitch.`,
    "",
    attachmentLine,
  ];

  if (topHighlights.length > 0 && !canAttachCsv) {
    lines.push("", ...topHighlights);
  }

  lines.push(
    "",
    "Happy to send over the full list or adjust the targeting if you want to test it on another audience."
  );

  return lines.join("\n");
}
