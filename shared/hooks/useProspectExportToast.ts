"use client";

import { useEffect, useRef } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CSV_MIME_TYPE } from "@/shared/lib/csv/csv";
import {
  formatExportCount,
  getProspectExportToastId,
  PROSPECT_EXPORT_TOAST_COPY,
} from "@/shared/lib/prospectExportToast";
import {
  downloadBlob,
  fetchFileParts,
} from "@/shared/lib/utils/files/browserDownload";
import { useActiveUseCaseLabels } from "./useActiveUseCaseLabels";
import { useNotificationWorkspace } from "./useNotificationWorkspace";
import { useQueryWithStatus } from "./useQueryWithStatus";

/** A bit longer than Sonner's exit, which would remove a toast shown sooner. */
const TOAST_EXIT_MS = 300;

type LatestExport = NonNullable<
  FunctionReturnType<typeof api.prospectExports.getLatestProspectExport>
>;

/**
 * Follows the background export of the active workspace: progress, then a
 * download, or a retry. It lives in the app shell, so it survives moving
 * between pages and reloads.
 */
export function useProspectExportToast() {
  const { workspaceId } = useNotificationWorkspace();
  const { entityPlural, entitySingular } = useActiveUseCaseLabels();
  const dismissExport = useMutation(api.prospectExports.dismissProspectExport);
  const retryExport = useMutation(api.prospectExports.retryProspectExport);
  const { data: latest, isSuccess } = useQueryWithStatus(
    api.prospectExports.getLatestProspectExport,
    workspaceId ? { workspaceId: workspaceId as Id<"workspaces"> } : "skip"
  );
  const shownToastIdRef = useRef<string | null>(null);
  const showLatestRef = useRef<() => void>(() => undefined);

  // Another workspace's export must not stay on screen while this one loads.
  useEffect(
    () => () => {
      if (shownToastIdRef.current) toast.dismiss(shownToastIdRef.current);
      shownToastIdRef.current = null;
    },
    [workspaceId]
  );

  useEffect(() => {
    if (workspaceId && !isSuccess) return;

    const toastId = latest ? getProspectExportToastId(latest.exportId) : null;
    if (shownToastIdRef.current && shownToastIdRef.current !== toastId) {
      toast.dismiss(shownToastIdRef.current);
    }
    shownToastIdRef.current = toastId;
    if (!latest || !toastId) return;

    const labels = { entityPlural, entitySingular };
    const count = formatExportCount(latest.rowCount, labels);
    const remove = () => dismissExport({ exportId: latest.exportId });
    const discard = () => {
      remove().catch(() => {
        // The click closes the toast; once it is gone, bring its buttons back.
        window.setTimeout(() => {
          if (shownToastIdRef.current === toastId) showLatestRef.current();
        }, TOAST_EXIT_MS);
        toast.error(PROSPECT_EXPORT_TOAST_COPY.discardFailed, {
          description: PROSPECT_EXPORT_TOAST_COPY.failedDescription,
        });
      });
    };

    const download = async (job: LatestExport) => {
      toast.loading(PROSPECT_EXPORT_TOAST_COPY.downloading, {
        id: toastId,
        description: count,
        action: undefined,
        cancel: undefined,
      });
      try {
        downloadBlob(
          await fetchFileParts(job.downloadUrls, CSV_MIME_TYPE),
          job.fileName
        );
      } catch {
        if (shownToastIdRef.current === toastId) {
          showReady(PROSPECT_EXPORT_TOAST_COPY.downloadFailed);
        } else {
          // Another export or workspace took over, so there is no retry here.
          toast.error(PROSPECT_EXPORT_TOAST_COPY.downloadFailed);
        }
        return;
      }
      // Done with this toast: let it close by itself, even if cleanup fails.
      if (shownToastIdRef.current === toastId) {
        shownToastIdRef.current = null;
        toast.success(`Exported ${count}`, {
          id: toastId,
          duration: 4000,
          description: job.fileName,
        });
      }
      remove().catch(() => {
        // The hourly cleanup deletes it if this didn't.
      });
    };

    const showReady = (errorTitle?: string) => {
      const show = errorTitle ? toast.error : toast.success;
      show(errorTitle ?? PROSPECT_EXPORT_TOAST_COPY.ready, {
        id: toastId,
        duration: Infinity,
        description: latest.truncated
          ? `The first ${count}. Use filters to export the rest.`
          : count,
        action: {
          label: PROSPECT_EXPORT_TOAST_COPY.download,
          onClick: (event) => {
            // Keep the toast open to show the download.
            event.preventDefault();
            void download(latest);
          },
        },
        cancel: { label: PROSPECT_EXPORT_TOAST_COPY.discard, onClick: discard },
      });
    };

    const showFailed = () => {
      toast.error(PROSPECT_EXPORT_TOAST_COPY.failed, {
        id: toastId,
        duration: Infinity,
        description: PROSPECT_EXPORT_TOAST_COPY.stoppedDescription,
        action: {
          label: PROSPECT_EXPORT_TOAST_COPY.retry,
          onClick: (event) => {
            event.preventDefault();
            retryExport({ exportId: latest.exportId }).catch(() => {
              toast.error(PROSPECT_EXPORT_TOAST_COPY.failed, {
                description: PROSPECT_EXPORT_TOAST_COPY.failedDescription,
              });
            });
          },
        },
        cancel: { label: PROSPECT_EXPORT_TOAST_COPY.discard, onClick: discard },
      });
    };

    const showRunning = () => {
      toast.loading(PROSPECT_EXPORT_TOAST_COPY.running, {
        id: toastId,
        description: `${count} so far. You can keep working.`,
        action: undefined,
        cancel: { label: PROSPECT_EXPORT_TOAST_COPY.cancel, onClick: discard },
      });
    };

    showLatestRef.current =
      latest.status === "ready"
        ? showReady
        : latest.status === "failed"
          ? showFailed
          : showRunning;
    showLatestRef.current();
  }, [
    dismissExport,
    entityPlural,
    entitySingular,
    isSuccess,
    latest,
    retryExport,
    workspaceId,
  ]);
}
