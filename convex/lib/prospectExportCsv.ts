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
    contact?.phone,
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

function toFileNamePart(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** e.g. `acme-contacted-2026-12-30.csv`; falls back to `people` for empty names. */
export function buildProspectExportFileName(args: {
  workspaceName: string;
  stageLabel: string;
  exportedAtMs: number;
}): string {
  const parts = [
    toFileNamePart(args.workspaceName),
    toFileNamePart(args.stageLabel),
  ].filter((part) => part.length > 0);
  const date = new Date(args.exportedAtMs).toISOString().slice(0, 10);
  return `${parts.length > 0 ? parts.join("-") : "people"}-${date}.csv`;
}
