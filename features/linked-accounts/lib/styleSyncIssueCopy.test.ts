// @vitest-environment node

import { describe, expect, test } from "vitest";
import {
  getStyleSyncIssueDescription,
  getStyleSyncIssueInlineMessage,
} from "./styleSyncIssueCopy";

describe("styleSyncIssueCopy", () => {
  test("only references an existing writing style when one exists", () => {
    for (const platform of ["twitter", "linkedin"] as const) {
      const noStyleInline = getStyleSyncIssueInlineMessage(platform, false);
      const noStyleDescription = getStyleSyncIssueDescription(platform, false);
      expect(noStyleInline).not.toMatch(/existing/i);
      expect(noStyleDescription).not.toMatch(/existing/i);
      expect(noStyleInline).not.toContain("\u2014");
      expect(noStyleDescription).not.toContain("\u2014");

      const withStyleInline = getStyleSyncIssueInlineMessage(platform, true);
      const withStyleDescription = getStyleSyncIssueDescription(platform, true);
      expect(withStyleInline).toMatch(/existing/i);
      expect(withStyleDescription).toMatch(/existing/i);
      expect(withStyleInline).not.toContain("\u2014");
      expect(withStyleDescription).not.toContain("\u2014");
    }
  });
});
