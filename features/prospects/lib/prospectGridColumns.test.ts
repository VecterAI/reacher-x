import { describe, expect, it } from "vitest";
import { getGridColumnCount } from "./prospectGridColumns";

describe("getGridColumnCount", () => {
  it("fits as many min-width columns as the width allows, counting gaps", () => {
    expect(getGridColumnCount(320, 320, 12)).toBe(1);
    expect(getGridColumnCount(651, 320, 12)).toBe(1);
    expect(getGridColumnCount(652, 320, 12)).toBe(2);
    expect(getGridColumnCount(1316, 320, 12)).toBe(4);
  });

  it("never drops below one column", () => {
    expect(getGridColumnCount(0, 320, 12)).toBe(1);
    expect(getGridColumnCount(200, 320, 12)).toBe(1);
  });
});
