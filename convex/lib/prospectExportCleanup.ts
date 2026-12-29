import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** Deletes an export's chunk files, then its row. Safe if files are already gone. */
export async function deleteProspectExportWithFiles(
  ctx: MutationCtx,
  job: Doc<"prospectExports">
): Promise<void> {
  for (const storageId of job.chunkStorageIds) {
    if (await ctx.db.system.get("_storage", storageId)) {
      await ctx.storage.delete(storageId);
    }
  }
  await ctx.db.delete(job._id);
}
