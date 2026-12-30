import { describe, expect, it } from "vitest";
import {
  CSV_UTF8_BOM,
  buildCsv,
  neutralizeCsvFormula,
  toCsvCell,
  toCsvRow,
} from "./csv";

describe("toCsvCell", () => {
  it("leaves plain text as written", () => {
    expect(toCsvCell("Ada Lovelace")).toBe("Ada Lovelace");
  });

  it("writes empty cells for missing values", () => {
    expect(toCsvCell(null)).toBe("");
    expect(toCsvCell(undefined)).toBe("");
  });

  it("writes numbers and booleans as text", () => {
    expect(toCsvCell(87)).toBe("87");
    expect(toCsvCell(-3.5)).toBe("-3.5");
    expect(toCsvCell(Number.NaN)).toBe("");
    expect(toCsvCell(true)).toBe("true");
  });

  it("quotes cells with commas, quotes and line breaks", () => {
    expect(toCsvCell("Berlin, Germany")).toBe('"Berlin, Germany"');
    expect(toCsvCell('Says "hi"')).toBe('"Says ""hi"""');
    expect(toCsvCell("line 1\nline 2")).toBe('"line 1\nline 2"');
    expect(toCsvCell("line 1\r\nline 2")).toBe('"line 1\r\nline 2"');
  });

  it("keeps accents and emoji", () => {
    expect(toCsvCell("José 🚀")).toBe("José 🚀");
  });
});

describe("neutralizeCsvFormula", () => {
  it.each([
    ['=HYPERLINK("http://x","y")'],
    ["+SUM(A1:A2)"],
    ["-2+3+cmd|' /C calc'!A0"],
    ["@SUM(A1)"],
    ["\t=1+1"],
    ["-1-2"],
    ["+1-555-010-2000"],
    ["\r=1+1"],
  ])("prefixes %j so it is not run as a formula", (text) => {
    expect(neutralizeCsvFormula(text)).toBe(`'${text}`);
  });

  it.each([["+1 (555) 010 2000"], ["-12.5"], ["+44 20 7946 0958"]])(
    "leaves the number %j as written",
    (text) => {
      expect(neutralizeCsvFormula(text)).toBe(text);
    }
  );

  it("leaves text that only contains a trigger later on", () => {
    expect(neutralizeCsvFormula("a=b")).toBe("a=b");
  });

  it("is applied before quoting", () => {
    expect(toCsvCell('=1,"2"')).toBe('"\'=1,""2"""');
  });
});

describe("buildCsv", () => {
  it("joins rows with CRLF, ends with CRLF and starts with a BOM", () => {
    const csv = buildCsv(
      ["Name", "Score"],
      [
        ["Ada", 91],
        ["Grace, Admiral", null],
      ]
    );
    expect(csv).toBe(
      `${CSV_UTF8_BOM}Name,Score\r\nAda,91\r\n"Grace, Admiral",\r\n`
    );
  });

  it("can leave the BOM out", () => {
    expect(buildCsv(["A"], [], { includeBom: false })).toBe("A\r\n");
  });

  it("builds a single row the same way", () => {
    expect(toCsvRow(["a", 1, null, "b,c"])).toBe('a,1,,"b,c"');
  });
});
