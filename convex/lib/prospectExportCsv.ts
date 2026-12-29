import type { Doc } from "../_generated/dataModel";
import {
  CSV_LINE_ENDING,
  CSV_UTF8_BOM,
  toCsvRow,
  type CsvCellValue,
} from "../../shared/lib/csv/csv";
import { getWorkspaceStageLabel } from "../../shared/lib/workspaceUseCases";

export const PROSPECT_EXPORT_HEADER = [
  "Name",
  "Title",
  "Location",
  "Platform",
  "Type",
  "Profile URL",
  "LinkedIn username",
  "X username",
  "Website",
  "Fit score",
  "Why they match",
  "Stage",
  "Added",
  "Email",
  "Phone",
] as const;

const PLATFORM_LABELS: Record<Doc<"prospectSummaries">["platform"], string> = {
  linkedin: "LinkedIn",
  twitter: "X",
};

const PROSPECT_TYPE_LABELS: Record<
  NonNullable<Doc<"prospectSummaries">["prospectType"]>,
  string
> = {
  individual: "Person",
  organization: "Organization",
  unknown: "",
};

type ProspectExportSummary = Pick<
  Doc<"prospectSummaries">,
  | "displayName"
  | "title"
  | "location"
  | "platform"
  | "prospectType"
  | "profileUrl"
  | "linkedInUsername"
  | "twitterUsername"
  | "websiteHref"
  | "websiteUrl"
  | "qualificationScore"
  | "qualificationReasoning"
  | "status"
  | "prospectCreatedAt"
>;

type ProspectExportContact = Pick<Doc<"prospects">, "email" | "phone"> | null;

/** One CSV line (no line ending) for a person, in `PROSPECT_EXPORT_HEADER` order. */
export function toProspectExportCsvLine(
  summary: ProspectExportSummary,
  contact: ProspectExportContact,
  useCaseKey: Doc<"workspaces">["useCaseKey"]
): string {
  const cells: CsvCellValue[] = [
    summary.displayName,
    summary.title,
    summary.location,
    PLATFORM_LABELS[summary.platform],
    summary.prospectType ? PROSPECT_TYPE_LABELS[summary.prospectType] : "",
    summary.profileUrl,
    summary.linkedInUsername,
    summary.twitterUsername,
    summary.websiteHref ?? summary.websiteUrl,
    summary.qualificationScore,
    summary.qualificationReasoning,
    getWorkspaceStageLabel(useCaseKey, summary.status),
    new Date(summary.prospectCreatedAt).toISOString().slice(0, 10),
    contact?.email,
    // Spreadsheets would work out "+1-555-010" as a sum; spaces are safe.
    contact?.phone?.replaceAll("-", " "),
  ];
  return toCsvRow(cells);
}

/**
 * Joins lines into a CSV chunk. Only the first chunk of a file carries the
 * BOM and header, so chunks can be concatenated byte for byte.
 */
export function renderProspectExportChunk(
  lines: readonly string[],
  options: { isFirstChunk: boolean }
): string {
  const body = lines.map((line) => `${line}${CSV_LINE_ENDING}`).join("");
  if (!options.isFirstChunk) {
    return body;
  }
  return `${CSV_UTF8_BOM}${toCsvRow(PROSPECT_EXPORT_HEADER)}${CSV_LINE_ENDING}${body}`;
}

/** Keeps letters of every script, so names outside Latin survive. */
function toFileNamePart(value: string): string {
  const cleaned = value
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-");
  return Array.from(cleaned)
    .slice(0, 40)
    .join("")
    .replace(/^-+|-+$/g, "");
}

/** e.g. `acme-contacted-2026-12-30.csv`; `stageLabel` is null for several stages. */
export function buildProspectExportFileName(args: {
  workspaceName: string;
  stageLabel: string | null;
  exportedAtMs: number;
}): string {
  const parts = [
    toFileNamePart(args.workspaceName),
    toFileNamePart(args.stageLabel ?? ""),
  ].filter((part) => part.length > 0);
  const date = new Date(args.exportedAtMs).toISOString().slice(0, 10);
  return `${parts.length > 0 ? parts.join("-") : "people"}-${date}.csv`;
}

/** e.g. `ada-lovelace.csv` for an export of 1 person. */
export function buildPersonExportFileName(displayName: string): string {
  return `${toFileNamePart(displayName) || "person"}.csv`;
}
