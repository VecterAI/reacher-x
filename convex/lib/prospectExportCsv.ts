import type { Doc } from "../_generated/dataModel";
import {
  CSV_LINE_ENDING,
  CSV_UTF8_BOM,
  toCsvRow,
  type CsvCellValue,
} from "../../shared/lib/csv/csv";
import {
  getProspectExportColumnLabel,
  normalizeProspectExportColumns,
  PROSPECT_EXPORT_COLUMNS,
  type ProspectExportColumnKey,
} from "../../shared/lib/prospectExportColumns";
import { getWorkspaceStageLabel } from "../../shared/lib/workspaceUseCases";

export const PROSPECT_EXPORT_HEADER = PROSPECT_EXPORT_COLUMNS.map(
  (column) => column.label
);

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

function getProspectExportCellValue(
  key: ProspectExportColumnKey,
  summary: ProspectExportSummary,
  contact: ProspectExportContact,
  useCaseKey: Doc<"workspaces">["useCaseKey"]
): CsvCellValue {
  switch (key) {
    case "name":
      return summary.displayName;
    case "title":
      return summary.title;
    case "location":
      return summary.location;
    case "platform":
      return PLATFORM_LABELS[summary.platform];
    case "type":
      return summary.prospectType
        ? PROSPECT_TYPE_LABELS[summary.prospectType]
        : "";
    case "profileUrl":
      return summary.profileUrl;
    case "linkedInUsername":
      return summary.linkedInUsername;
    case "xUsername":
      return summary.twitterUsername;
    case "website":
      return summary.websiteHref ?? summary.websiteUrl;
    case "fitScore":
      return summary.qualificationScore;
    case "whyTheyMatch":
      return summary.qualificationReasoning;
    case "stage":
      return getWorkspaceStageLabel(useCaseKey, summary.status);
    case "added":
      return new Date(summary.prospectCreatedAt).toISOString().slice(0, 10);
    case "email":
      return contact?.email;
    case "phone":
      // Spreadsheets would work out "+1-555-010" as a sum; spaces are safe.
      return contact?.phone?.replaceAll("-", " ");
  }
}

/** One CSV line (no line ending) for a person, in canonical column order. */
export function toProspectExportCsvLine(
  summary: ProspectExportSummary,
  contact: ProspectExportContact,
  useCaseKey: Doc<"workspaces">["useCaseKey"],
  columns?: readonly ProspectExportColumnKey[]
): string {
  const selectedColumns = normalizeProspectExportColumns(columns);
  const cells = selectedColumns.map((key) =>
    getProspectExportCellValue(key, summary, contact, useCaseKey)
  );
  return toCsvRow(cells);
}

/**
 * Joins lines into a CSV chunk. Only the first chunk of a file carries the
 * BOM and header, so chunks can be concatenated byte for byte.
 */
export function renderProspectExportChunk(
  lines: readonly string[],
  options: {
    isFirstChunk: boolean;
    columns?: readonly ProspectExportColumnKey[];
  }
): string {
  const body = lines.map((line) => `${line}${CSV_LINE_ENDING}`).join("");
  if (!options.isFirstChunk) {
    return body;
  }
  const header = normalizeProspectExportColumns(options.columns).map(
    getProspectExportColumnLabel
  );
  return `${CSV_UTF8_BOM}${toCsvRow(header)}${CSV_LINE_ENDING}${body}`;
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
