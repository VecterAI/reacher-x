export type ProspectExportColumnGroupKey =
  | "profile"
  | "links"
  | "match"
  | "contact";

export interface ProspectExportColumnGroup {
  key: ProspectExportColumnGroupKey;
  label: string;
  description?: string;
}

export const PROSPECT_EXPORT_COLUMN_GROUPS: readonly ProspectExportColumnGroup[] =
  [
    { key: "profile", label: "Profile" },
    { key: "links", label: "Links & handles" },
    { key: "match", label: "Match & pipeline" },
    {
      key: "contact",
      label: "Contact info",
      description: "Email and phone are included when already found.",
    },
  ];

export const PROSPECT_EXPORT_COLUMNS = [
  { key: "name", label: "Name", group: "profile" },
  { key: "title", label: "Title", group: "profile" },
  { key: "location", label: "Location", group: "profile" },
  { key: "platform", label: "Platform", group: "profile" },
  { key: "type", label: "Type", group: "profile" },
  { key: "profileUrl", label: "Profile URL", group: "links" },
  { key: "linkedInUsername", label: "LinkedIn username", group: "links" },
  { key: "xUsername", label: "X username", group: "links" },
  { key: "website", label: "Website", group: "links" },
  { key: "fitScore", label: "Fit score", group: "match" },
  { key: "whyTheyMatch", label: "Why they match", group: "match" },
  { key: "stage", label: "Stage", group: "match" },
  { key: "added", label: "Added", group: "match" },
  { key: "email", label: "Email", group: "contact" },
  { key: "phone", label: "Phone", group: "contact" },
] as const;

export type ProspectExportColumnKey =
  (typeof PROSPECT_EXPORT_COLUMNS)[number]["key"];

export const DEFAULT_PROSPECT_EXPORT_COLUMNS: ProspectExportColumnKey[] =
  PROSPECT_EXPORT_COLUMNS.map((column) => column.key);

/**
 * Crisp buyer-facing subset for dogfooding sample packs (#304): profile,
 * public links, fit score, and qualification reason without internal stage
 * metadata or unrequested contact fields.
 */
export const SAMPLE_OUTREACH_EXPORT_COLUMNS: readonly ProspectExportColumnKey[] =
  [
    "name",
    "title",
    "location",
    "platform",
    "profileUrl",
    "website",
    "fitScore",
    "whyTheyMatch",
  ];

const COLUMN_LABEL_BY_KEY: Record<ProspectExportColumnKey, string> =
  Object.fromEntries(
    PROSPECT_EXPORT_COLUMNS.map((column) => [column.key, column.label])
  ) as Record<ProspectExportColumnKey, string>;

export function getProspectExportColumnLabel(
  key: ProspectExportColumnKey
): string {
  return COLUMN_LABEL_BY_KEY[key];
}

/** Deduplicates and orders columns to match the canonical CSV column order. */
export function normalizeProspectExportColumns(
  columns?: readonly ProspectExportColumnKey[]
): ProspectExportColumnKey[] {
  if (!columns) {
    return [...DEFAULT_PROSPECT_EXPORT_COLUMNS];
  }
  const selected = new Set(columns);
  return DEFAULT_PROSPECT_EXPORT_COLUMNS.filter((key) => selected.has(key));
}

/** True when exporting the chosen columns needs each full prospect document. */
export function needsProspectContactRead(
  columns: readonly ProspectExportColumnKey[]
): boolean {
  return columns.includes("email") || columns.includes("phone");
}
