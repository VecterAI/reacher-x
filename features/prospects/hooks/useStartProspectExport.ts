"use client";

import { useCallback } from "react";
import { useAction } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { toast } from "sonner";

import { api } from "@/convex/_generated/api";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import { CSV_MIME_TYPE } from "@/shared/lib/csv/csv";
import {
  formatExportCount,
  PROSPECT_EXPORT_TOAST_COPY,
} from "@/shared/lib/prospectExportToast";
import { downloadBlob } from "@/shared/lib/utils/files/browserDownload";

export type ProspectExportRequest = FunctionArgs<
  typeof api.prospectExports.exportProspects
> & { searchQuery?: string };

/**
 * Starts an export. Small lists download right away; for big ones the
 * background toast (`useProspectExportToast`) takes over.
 */
export function useStartProspectExport() {
  const exportList = useAction(api.prospectExports.exportProspects);
  const exportSearch = useAction(
    api.prospectSearchUnified.exportProspectSearchResults
  );
  const { entityPlural, entitySingular } = useActiveUseCaseLabels();

  return useCallback(
    async (request: ProspectExportRequest) => {
      const { searchQuery, ...listArgs } = request;
      const run = async () => {
        const id = toast.loading(PROSPECT_EXPORT_TOAST_COPY.preparing);
        try {
          const result = searchQuery
            ? await exportSearch({ ...listArgs, searchQuery })
            : await exportList(listArgs);
          if (result.kind === "background") {
            toast.dismiss(id);
            return;
          }
          if (result.kind === "busy") {
            toast.info(PROSPECT_EXPORT_TOAST_COPY.busy, {
              id,
              description: PROSPECT_EXPORT_TOAST_COPY.busyDescription,
            });
            return;
          }
          downloadBlob(
            new Blob([result.csv], { type: CSV_MIME_TYPE }),
            result.fileName
          );
          const count = formatExportCount(result.rowCount, {
            entityPlural,
            entitySingular,
          });
          toast.success(`Exported ${count}`, {
            id,
            description: result.fileName,
          });
        } catch {
          toast.error(PROSPECT_EXPORT_TOAST_COPY.failed, {
            id,
            description: PROSPECT_EXPORT_TOAST_COPY.failedDescription,
            action: {
              label: PROSPECT_EXPORT_TOAST_COPY.retry,
              onClick: () => void run(),
            },
          });
        }
      };
      await run();
    },
    [entityPlural, entitySingular, exportList, exportSearch]
  );
}
