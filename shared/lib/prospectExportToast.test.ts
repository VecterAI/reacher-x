import { expect, test } from "vitest";

import { formatExportCount } from "./prospectExportToast";

const labels = { entitySingular: "Person", entityPlural: "People" };

test("counts use the right word, and partial counts say there are more", () => {
  expect(formatExportCount(0, labels)).toBe("0 people");
  expect(formatExportCount(1, labels)).toBe("1 person");
  expect(formatExportCount(4050, labels)).toBe("4,050 people");
  expect(formatExportCount(5000, labels, true)).toBe("5,000+ people");
});
