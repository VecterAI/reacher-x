export const PROSPECT_EXPORT_TOAST_COPY = {
  preparing: "Preparing your export...",
  running: "Building your export...",
  ready: "Your export is ready",
  downloading: "Downloading your export...",
  failed: "Could not export",
  failedDescription: "Please try again.",
  stoppedDescription: "Try again to carry on where it stopped.",
  downloadFailed: "Could not download your export",
  busy: "An export is already running",
  busyDescription: "Wait for it to finish, or cancel it first.",
  download: "Download",
  retry: "Try again",
  cancel: "Cancel",
  discard: "Discard",
  discardFailed: "Could not remove your export",
} as const;

export function getProspectExportToastId(exportId: string): string {
  return `prospect-export:${exportId}`;
}

/** e.g. "1 person", "4,050 people", or "5,000+ people" for a partial count. */
export function formatExportCount(
  count: number,
  labels: { entitySingular: string; entityPlural: string },
  isPartial = false
): string {
  const label =
    count === 1 && !isPartial ? labels.entitySingular : labels.entityPlural;
  return `${count.toLocaleString()}${isPartial ? "+" : ""} ${label.toLowerCase()}`;
}
