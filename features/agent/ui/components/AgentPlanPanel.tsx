"use client";

import { useApproveOutreachPlan } from "@/shared/hooks/useApproveOutreachPlan";

import { PlanConnectButton } from "@/features/prospects/ui/components/outreach-plan/PlanAccountConnection";
import { useCallback } from "react";
import { useMutation } from "convex/react";
import { useRouter } from "next/navigation";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  useActiveUseCaseLabels,
  useConvexReady,
  useQueryWithStatus,
} from "@/shared/hooks";
import { Badge } from "@/shared/ui/components/Badge";
import { Button } from "@/shared/ui/components/Button";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";
import { Skeleton } from "@/shared/ui/components/Skeleton";
import {
  PageLayout,
  PageHeader,
  PageContent,
} from "@/features/webapp/ui/components";
import {
  OutreachPlanCard,
  PlanActionMenu,
  getOutreachPlanStatusLabel,
} from "@/features/prospects/ui/components/outreach-plan";
import { getProspectDisplayData } from "@/features/prospects/lib/getProspectDisplayData";
import { usePlanCollaboration } from "@/features/collaboration/lib/usePlanCollaboration";
import { PlanCollaborationBar } from "@/features/collaboration/ui";
import { cn } from "@/shared/lib/utils";
import type {
  TwitterPostRef,
  TwitterPostSummary,
} from "@/shared/lib/twitter/contracts";
import { toast } from "sonner";

export interface AgentPlanPanelProps {
  prospectId: string;
  currentThreadId?: string | null;
  onClose: () => void;
  onViewTask?: (payload: {
    taskId: string;
    targetTweetId?: string;
    kind?: "post" | "dm";
    panelMode: "approval" | "posted";
    fallbackPost?: {
      platform: "twitter" | "linkedin";
      postData?: unknown;
      postRef?: TwitterPostRef;
      postSummary?: TwitterPostSummary;
    };
  }) => void;
  className?: string;
}

export function AgentPlanPanel({
  prospectId,
  currentThreadId,
  onClose,
  onViewTask,
  className,
}: AgentPlanPanelProps) {
  const router = useRouter();
  const { entitySingular } = useActiveUseCaseLabels();
  const entitySingularLower = entitySingular.toLowerCase();
  const {
    isReady: isConvexReady,
    isLoading: isConvexReadyLoading,
    error: convexReadyError,
  } = useConvexReady();

  const planDataQuery = useQueryWithStatus(
    api.outreach.getProspectPlan,
    isConvexReady ? { prospectId: prospectId as Id<"prospects"> } : "skip"
  );
  const planData = planDataQuery.data;

  const prospectQuery = useQueryWithStatus(
    api.prospects.getProspect,
    isConvexReady ? { prospectId: prospectId as Id<"prospects"> } : "skip"
  );
  const prospectArchived = prospectQuery.data?.status === "archived";
  const { approvePlan, isApproving } = useApproveOutreachPlan();
  const headerPlanActionsDisabled =
    prospectQuery.isPending || prospectArchived || isApproving;

  const pausePlan = useMutation(api.outreach.pausePlan);
  const resumePlan = useMutation(api.outreach.resumePlan);
  const deletePlan = useMutation(api.outreach.deletePlan);
  const approveTask = useMutation(api.outreach.approveTask);

  const isPanelLoading =
    isConvexReadyLoading ||
    (isConvexReady && (planDataQuery.isPending || prospectQuery.isPending));

  const plan = planData?.plan;
  const tasks = planData?.tasks ?? [];
  const isDraft = plan?.status === "draft";
  const canStart = plan?.status === "approved" && !plan.workflowId;
  const isExecuting = plan?.status === "executing";
  const isResumable =
    plan?.status === "paused" || plan?.status === "blocked_auth";
  const resolvedThreadId = currentThreadId ?? plan?.threadId ?? null;
  const planPlatform =
    planData?.readiness?.requiredPlatforms?.[0] === "twitter" ||
    prospectQuery.data?.platform === "twitter"
      ? "twitter"
      : "linkedin";
  const prospectDisplay = prospectQuery.data
    ? getProspectDisplayData(prospectQuery.data)
    : undefined;
  const planCollab = usePlanCollaboration({
    planId: plan?._id,
    platform: planPlatform,
    prospectId,
    prospectName:
      prospectDisplay?.displayName || prospectQuery.data?.displayName,
    prospectHandle: prospectQuery.data?.socialProfiles?.twitter?.username
      ? `@${prospectQuery.data.socialProfiles.twitter.username}`
      : prospectQuery.data?.socialProfiles?.linkedin?.username
        ? `@${prospectQuery.data.socialProfiles.linkedin.username}`
        : undefined,
    prospectAvatarUrl: prospectDisplay?.avatarUrl,
  });
  const isEditorApprovalRequired =
    planCollab.active &&
    !planCollab.isViewer &&
    planCollab.sendBehavior.kind === "approval_required";

  const handleApprovePlan = useCallback(async () => {
    if (!plan) return;
    if (isEditorApprovalRequired) {
      planCollab.requestPlanApproval(plan.strategy.rationale);
      return;
    }
    if (planCollab.pendingPlanDraft && planCollab.canApprovePendingDraft) {
      planCollab.approvePendingPlanDraft();
    }
    await approvePlan({ planId: plan._id });
  }, [approvePlan, isEditorApprovalRequired, plan, planCollab]);

  const handlePausePlan = useCallback(async () => {
    if (!plan) return;
    await pausePlan({ planId: plan._id });
  }, [pausePlan, plan]);

  const handleResumePlan = useCallback(async () => {
    if (!plan) return;
    await resumePlan({ planId: plan._id });
  }, [plan, resumePlan]);

  const handleEditPlan = useCallback(() => {
    const url = resolvedThreadId
      ? `/agent?prospectId=${prospectId}&threadId=${resolvedThreadId}`
      : `/agent?prospectId=${prospectId}`;
    router.push(url);
  }, [prospectId, resolvedThreadId, router]);

  const handleDeletePlan = useCallback(async () => {
    if (!plan) return;
    await toast.promise(deletePlan({ planId: plan._id }), {
      loading: "Deleting plan...",
      success: "Plan deleted",
      error: "Failed to delete plan",
    });
    onClose();
  }, [deletePlan, onClose, plan]);

  const handleApproveTask = useCallback(
    async ({
      taskId,
      type,
    }: {
      taskId: string;
      type: "comment" | "dm" | "react";
    }) => {
      if (isEditorApprovalRequired) {
        const targetTask = tasks.find((item) => item._id === taskId);
        planCollab.requestTaskApproval({
          taskId,
          description: targetTask?.description ?? "Outreach task",
          content: targetTask?.content,
        });
        return;
      }
      await approveTask({
        taskId: taskId as Id<"outreachTasks">,
        expectedType: type,
      });
    },
    [approveTask, isEditorApprovalRequired, planCollab, tasks]
  );

  return (
    <aside
      className={cn(
        "flex h-full w-full max-w-lg flex-1 overflow-hidden md:min-w-0",
        className
      )}
    >
      <PageLayout className="flex flex-col md:w-full">
        <PageHeader
          title="Outreach plan"
          onBack={onClose}
          titleSuffix={
            plan ? (
              <Badge variant="outline" className="text-xs font-normal">
                {planCollab.pendingPlanDraft && isDraft
                  ? planCollab.approverFirstName
                    ? `Waiting for ${planCollab.approverFirstName}`
                    : "Waiting approval"
                  : getOutreachPlanStatusLabel(plan.status, canStart)}
              </Badge>
            ) : null
          }
          actions={
            plan && !planCollab.isViewer ? (
              <div className="flex items-center gap-1">
                {(isDraft || canStart || isResumable) &&
                planData?.readiness.missingPlatforms.length ? (
                  <PlanConnectButton
                    platform={planData.readiness.missingPlatforms[0]}
                    disabled={headerPlanActionsDisabled}
                  />
                ) : (
                  (isDraft || canStart) &&
                  !(
                    isEditorApprovalRequired &&
                    Boolean(planCollab.pendingPlanDraft)
                  ) && (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={handleApprovePlan}
                      disabled={headerPlanActionsDisabled}
                    >
                      {isEditorApprovalRequired
                        ? "Request approval"
                        : planCollab.pendingPlanDraft &&
                            planCollab.canApprovePendingDraft
                          ? "Approve plan"
                          : canStart
                            ? "Start"
                            : "Approve"}
                    </Button>
                  )
                )}
                {isExecuting && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={handlePausePlan}
                    disabled={headerPlanActionsDisabled}
                  >
                    Pause
                  </Button>
                )}
                {isResumable &&
                  !planData?.readiness.missingPlatforms.length && (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={handleResumePlan}
                      disabled={headerPlanActionsDisabled}
                    >
                      Resume
                    </Button>
                  )}
                <PlanActionMenu
                  onEdit={handleEditPlan}
                  onDelete={handleDeletePlan}
                  disabled={headerPlanActionsDisabled}
                  ariaLabel="Outreach plan actions"
                />
              </div>
            ) : null
          }
        />

        <ScrollArea className="min-h-0 flex-1" viewportClassName="pb-8">
          <PageContent className="py-0">
            {isPanelLoading ? (
              <div className="space-y-3 px-4 py-4">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : convexReadyError || planDataQuery.isError ? (
              <div className="px-4 py-4">
                <p className="text-sm font-medium">
                  Could not load outreach plan
                </p>
                <p className="text-muted-foreground mt-1 text-sm">
                  {convexReadyError?.message ||
                    planDataQuery.error?.message ||
                    "Please try again."}
                </p>
              </div>
            ) : !plan ? (
              <div className="px-4 py-4">
                <p className="text-muted-foreground text-sm">
                  No outreach plan is available for this {entitySingularLower}{" "}
                  yet.
                </p>
              </div>
            ) : (
              <OutreachPlanCard
                variant="panel"
                showHeader={false}
                status={plan.status}
                readiness={planData?.readiness}
                canStart={canStart}
                rationale={plan.strategy.rationale}
                strategyLabel="Strategy"
                tasksLabel="Tasks"
                tasks={tasks}
                prospectId={prospectId}
                threadId={plan.threadId}
                taskMode={planCollab.isViewer ? "readonly" : undefined}
                showTaskActions={!planCollab.isViewer}
                onApproveTask={
                  planCollab.isViewer ? undefined : handleApproveTask
                }
                onViewTask={planCollab.isViewer ? undefined : onViewTask}
                actionsDisabled={prospectArchived}
                collaborationSlot={
                  planCollab.showAccountControls ||
                  planCollab.pendingPlanDraft ? (
                    <PlanCollaborationBar
                      accounts={planCollab.platformAccounts}
                      selectedAccountId={planCollab.selectedAccount?.id}
                      onSelectAccount={planCollab.onSelectAccount}
                      currentMember={planCollab.currentMember}
                      members={planCollab.members}
                      sendBehavior={planCollab.sendBehavior}
                      pendingPlanDraft={planCollab.pendingPlanDraft}
                      isPendingDraftAuthor={planCollab.isPendingDraftAuthor}
                      onWithdrawPlanApproval={planCollab.withdrawPlanApproval}
                    />
                  ) : undefined
                }
                className="mt-4 rounded-none border-none"
              />
            )}
          </PageContent>
        </ScrollArea>
      </PageLayout>
    </aside>
  );
}
