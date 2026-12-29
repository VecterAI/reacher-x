const OBJECT_URL_REVOKE_DELAY_MS = 30_000;
const PARALLEL_PART_DOWNLOADS = 4;

export function sanitizeDownloadFileName(value: string): string {
  const normalized = value
    .trim()
    .replaceAll("\\", "_")
    .replaceAll("/", "_")
    .split("")
    .filter((character) => {
      const codePoint = character.codePointAt(0);
      return codePoint !== undefined && codePoint > 31 && codePoint !== 127;
    })
    .join("")
    .slice(0, 255);
  return normalized || "attachment";
}

export function triggerBrowserDownload(
  sourceUrl: string,
  fileName: string
): void {
  const link = document.createElement("a");
  link.href = sourceUrl;
  link.download = sanitizeDownloadFileName(fileName);
  link.rel = "noopener noreferrer";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
}

/** Saves a blob, keeping its URL alive long enough for the browser to read it. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  try {
    triggerBrowserDownload(objectUrl, fileName);
  } finally {
    window.setTimeout(
      () => URL.revokeObjectURL(objectUrl),
      OBJECT_URL_REVOKE_DELAY_MS
    );
  }
}

/** Fetches the parts of 1 file and joins them in order. Fails if any part does. */
export async function fetchFileParts(
  urls: readonly string[],
  mimeType: string
): Promise<Blob> {
  const parts: Blob[] = [];
  for (let start = 0; start < urls.length; start += PARALLEL_PART_DOWNLOADS) {
    const batch = await Promise.all(
      urls.slice(start, start + PARALLEL_PART_DOWNLOADS).map(async (url) => {
        const response = await fetch(url, { credentials: "omit" });
        if (!response.ok) {
          throw new Error(`File part failed with status ${response.status}`);
        }
        return await response.blob();
      })
    );
    parts.push(...batch);
  }
  return new Blob(parts, { type: mimeType });
}
