/**
 * CSV building shared by browser downloads and server-side exports.
 *
 * Output follows RFC 4180: comma separated, CRLF line endings, and fields
 * quoted when they contain a quote, comma or line break.
 */

export type CsvCellValue = string | number | boolean | null | undefined;

/** Lets Excel detect UTF-8, so names with accents or emoji open correctly. */
export const CSV_UTF8_BOM = "\uFEFF";

export const CSV_LINE_ENDING = "\r\n";

export const CSV_MIME_TYPE = "text/csv;charset=utf-8";

// Spreadsheet apps run a cell as a formula when it starts with one of these.
const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r\n]/;

// Signed numbers and phone numbers such as "-12.5" or "+1 (555) 010 2000"
// start with a trigger but calculate nothing, so they stay as written. A sign
// further in ("+1-555-010") would be a sum, so it is not exempt.
const PLAIN_NUMBER_PATTERN = /^[+-]?[\d\s().]+$/;

const NEEDS_QUOTES_PATTERN = /[",\r\n]/;

/**
 * Stops a text cell from running as a formula when the file is opened in
 * Excel, Numbers or Google Sheets (CSV injection), by prefixing a quote mark.
 */
export function neutralizeCsvFormula(text: string): string {
  if (!FORMULA_TRIGGER_PATTERN.test(text)) {
    return text;
  }
  if (PLAIN_NUMBER_PATTERN.test(text)) {
    return text;
  }
  return `'${text}`;
}

export function toCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  const text = neutralizeCsvFormula(value);
  if (!NEEDS_QUOTES_PATTERN.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsvRow(values: readonly CsvCellValue[]): string {
  return values.map(toCsvCell).join(",");
}

/** Builds a whole file. Each line, the last one included, ends with CRLF. */
export function buildCsv(
  header: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
  options: { includeBom?: boolean } = {}
): string {
  const lines = [toCsvRow(header), ...rows.map(toCsvRow)];
  const body = lines.join(CSV_LINE_ENDING) + CSV_LINE_ENDING;
  return options.includeBom === false ? body : CSV_UTF8_BOM + body;
}
