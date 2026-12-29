"use client";

import { useCallback } from "react";
import { useConvex } from "convex/react";
import { toast } from "sonner";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CSV_MIME_TYPE } from "@/shared/lib/csv/csv";
import { PROSPECT_EXPORT_TOAST_COPY } from "@/shared/lib/prospectExportToast";
import { downloadBlob } from "@/shared/lib/utils/files/browserDownload";

/** Downloads 1 person as a CSV, for the card and profile menus. */
export function useExportProspect() {
  const convex = useConvex();

  return useCallback(
    (prospectId: string) => {
      const exportFile = async () => {
        const file = await convex.query(api.prospectExports.exportProspect, {
          prospectId: prospectId as Id<"prospects">,
        });
        downloadBlob(
          new Blob([file.csv], { type: CSV_MIME_TYPE }),
          file.fileName
        );
        return file.fileName;
      };
      toast.promise(exportFile, {
        loading: PROSPECT_EXPORT_TOAST_COPY.preparing,
        success: (fileName) => ({
          message: "Exported",
          description: fileName,
        }),
        error: {
          message: PROSPECT_EXPORT_TOAST_COPY.failed,
          description: PROSPECT_EXPORT_TOAST_COPY.failedDescription,
        },
      });
    },
    [convex]
  );
}
