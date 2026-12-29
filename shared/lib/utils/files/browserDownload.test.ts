import { afterEach, expect, test, vi } from "vitest";

import { fetchFileParts, sanitizeDownloadFileName } from "./browserDownload";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("joins the parts in order, whichever one arrives first", async () => {
  const urls = Array.from({ length: 6 }, (_, index) => String(index));
  vi.stubGlobal("fetch", async (url: string) => {
    // Later parts answer sooner.
    await new Promise((resolve) => setTimeout(resolve, 12 - Number(url) * 2));
    return new Response(`${url};`);
  });

  const file = await fetchFileParts(urls, "text/csv");

  expect(await file.text()).toBe("0;1;2;3;4;5;");
  expect(file.type).toBe("text/csv");
});

test("fails instead of saving a file with a missing part", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    url === "1" ? new Response("", { status: 404 }) : new Response("ok")
  );

  await expect(fetchFileParts(["0", "1"], "text/csv")).rejects.toThrow("404");
});

test("file names can't hold path separators or control characters", () => {
  expect(sanitizeDownloadFileName(" a/b\\c\u0000.csv ")).toBe("a_b_c.csv");
  expect(sanitizeDownloadFileName("  ")).toBe("attachment");
});
