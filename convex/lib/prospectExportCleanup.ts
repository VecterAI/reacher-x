import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { getProspectExportToastId } from "../../shared/lib/prospectExportToast";
import { dismissNotificationsByKey } from "./notificationHelpers";

/**
 * Deletes an export's chunk files, its row, and any matching inbox
 * notification. Safe if files or notifications are already gone.
 */
export async function deleteProspectExportWithFiles(
  ctx: MutationCtx,
  job: Doc<"prospectExports">
): Promise<void> {
  for (const storageId of job.chunkStorageIds) {
    if (await ctx.db.system.get("_storage", storageId)) {
      await ctx.storage.delete(storageId);
    }
  }
  await dismissNotificationsByKey(ctx, {
    userId: job.userId,
    workspaceId: job.workspaceId,
    notificationKey: getProspectExportToastId(job._id),
  });
  await ctx.db.delete(job._id);
}
