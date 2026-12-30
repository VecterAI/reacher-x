"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { getClientErrorMessage } from "@/shared/lib/errors";
import { useConvex, useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  useActiveUseCaseLabels,
  useNotificationWorkspace,
} from "@/shared/hooks";
import { CSV_MIME_TYPE } from "@/shared/lib/csv/csv";
import {
  formatExportCount,
  PROSPECT_EXPORT_TOAST_COPY,
} from "@/shared/lib/prospectExportToast";
import {
  downloadBlob,
  fetchFileParts,
} from "@/shared/lib/utils/files/browserDownload";
import {
  PageContent,
  PageHeader,
  PageLayout,
  PageScrollArea,
} from "@/features/webapp/ui/components";
import { NotificationsInbox } from "@/features/webapp/ui/components/notifications/NotificationsInbox";
import type { NotificationItem } from "@/features/webapp/ui/components/notifications/NotificationsInbox";
import { Button } from "@/shared/ui/components/Button";

const NOTIFICATIONS_BODY_COLUMN_CLASS_NAME =
  "w-full min-w-0 md:w-[min(32rem,100%)] md:max-w-lg";
const NOTIFICATIONS_PAGE_SIZE = 20;

export default function NotificationsPage() {
  const router = useRouter();
  const convex = useConvex();
  const {
    error: notificationWorkspaceError,
    isLoading: isNotificationWorkspaceLoading,
    isReady: isNotificationWorkspaceReady,
    workspaceId,
    shellStateQuery,
  } = useNotificationWorkspace();

  const notificationsQuery = usePaginatedQuery(
    api.outreach.listNotifications,
    isNotificationWorkspaceReady && workspaceId
      ? { workspaceId: workspaceId as Id<"workspaces"> }
      : "skip",
    { initialNumItems: NOTIFICATIONS_PAGE_SIZE }
  );
  const notifications = notificationsQuery.results as NotificationItem[];
  const markSeen = useMutation(api.outreach.markNotificationSeen);
  const dismissNotification = useMutation(api.outreach.dismissNotification);
  const dismissExport = useMutation(api.prospectExports.dismissProspectExport);
  const retryExport = useMutation(api.prospectExports.retryProspectExport);
  const { entityPlural, entitySingular } = useActiveUseCaseLabels();

  const isLoading =
    isNotificationWorkspaceLoading ||
    (workspaceId !== null && notificationsQuery.status === "LoadingFirstPage");
  const notificationQueryError =
    "error" in notificationsQuery && notificationsQuery.error instanceof Error
      ? notificationsQuery.error
      : null;

  const handleSelect = async (
    notification: NotificationItem,
    rowNotifications: NotificationItem[]
  ) => {
    if (!workspaceId) {
      return;
    }

    const pendingNotifications = rowNotifications.filter(
      (item) => item.status === "pending"
    );

    for (const item of pendingNotifications) {
      await markSeen({
        notificationId: item._id as Id<"outreachNotifications">,
        workspaceId: workspaceId as Id<"workspaces">,
      });
    }

    if (
      notification.type === "prospect_export_ready" &&
      notification.exportId
    ) {
      const exportData = await convex.query(
        api.prospectExports.getProspectExportDownload,
        { exportId: notification.exportId as Id<"prospectExports"> }
      );
      if (!exportData) {
        toast.info("This export is no longer available.");
        await dismissNotification({
          notificationId: notification._id as Id<"outreachNotifications">,
          workspaceId: workspaceId as Id<"workspaces">,
        });
        return;
      }
      const loadingToastId = toast.loading(
        PROSPECT_EXPORT_TOAST_COPY.downloading,
        {
          description: formatExportCount(exportData.rowCount, {
            entityPlural,
            entitySingular,
          }),
        }
      );
      try {
        downloadBlob(
          await fetchFileParts(exportData.downloadUrls, CSV_MIME_TYPE),
          exportData.fileName
        );
        const count = formatExportCount(exportData.rowCount, {
          entityPlural,
          entitySingular,
        });
        toast.success(`Exported ${count}`, {
          id: loadingToastId,
          duration: 4000,
          description: exportData.fileName,
        });
        dismissExport({ exportId: exportData.exportId }).catch(() => {
          // Hourly cleanup deletes it if this didn't.
        });
      } catch {
        toast.error(PROSPECT_EXPORT_TOAST_COPY.downloadFailed, {
          id: loadingToastId,
        });
      }
      return;
    }

    if (
      notification.type === "prospect_export_failed" &&
      notification.exportId
    ) {
      try {
        await retryExport({
          exportId: notification.exportId as Id<"prospectExports">,
        });
      } catch {
        toast.error(PROSPECT_EXPORT_TOAST_COPY.failed, {
          description: PROSPECT_EXPORT_TOAST_COPY.failedDescription,
        });
      }
      return;
    }

    const resolvedTargetHref = await convex.query(
      api.outreach.resolveNotificationTarget,
      {
        notificationId: notification._id as Id<"outreachNotifications">,
        workspaceId: workspaceId as Id<"workspaces">,
      }
    );

    if (resolvedTargetHref) {
      router.push(resolvedTargetHref);
      return;
    }

    if (!notification.actionLabel) {
      return;
    }

    if (!notification.prospectId) {
      return;
    }

    const params = new URLSearchParams();
    params.set("prospectId", notification.prospectId);

    if (notification.threadId) {
      params.set("threadId", notification.threadId);
    }

    if (notification.taskId) {
      params.set("taskId", notification.taskId);
      params.set("panel", "approval");
    }

    if (notification.actionRequestId) {
      params.set("actionRequestId", notification.actionRequestId);
      params.set("panel", "approval");
    }

    router.push(`/agent?${params.toString()}`);
  };

  const handleDismiss = async (notificationId: string) => {
    if (!workspaceId) {
      return;
    }

    await dismissNotification({
      notificationId: notificationId as Id<"outreachNotifications">,
      workspaceId: workspaceId as Id<"workspaces">,
    });
  };

  return (
    <div className="flex h-full min-h-0 w-full">
      <PageLayout className="flex h-full min-h-0 max-w-none flex-col overflow-hidden border-r-0 md:border-r-0">
        <PageHeader title="Notifications" onBack={() => router.back()} />
        <PageScrollArea>
          <PageContent
            className={`${NOTIFICATIONS_BODY_COLUMN_CLASS_NAME} pt-4 pb-6`}
          >
            {(notificationWorkspaceError ||
              shellStateQuery.isError ||
              notificationQueryError) && (
              <div className="mx-4 mb-4 rounded-lg border border-dashed p-4 text-sm">
                <p className="font-medium">Could not load notifications</p>
                <p className="text-muted-foreground mt-1">
                  {getClientErrorMessage(
                    notificationWorkspaceError ??
                      shellStateQuery.error ??
                      notificationQueryError,
                    "Please try again."
                  )}
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  className="mt-3"
                  onClick={() => router.refresh()}
                >
                  Retry
                </Button>
              </div>
            )}
            <NotificationsInbox
              notifications={notifications}
              isLoading={isLoading}
              hasMore={notificationsQuery.status === "CanLoadMore"}
              isLoadingMore={notificationsQuery.status === "LoadingMore"}
              onLoadMore={() =>
                notificationsQuery.loadMore(NOTIFICATIONS_PAGE_SIZE)
              }
              onSelect={handleSelect}
              onDismiss={handleDismiss}
            />
          </PageContent>
        </PageScrollArea>
      </PageLayout>
    </div>
  );
}
