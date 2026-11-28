"use client";

import { useApproveOutreachPlan } from "@/shared/hooks/useApproveOutreachPlan";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useQueryWithStatus } from "@/shared/hooks";
import { Button } from "@/shared/ui/components/Button";
import { InlineCode } from "@/shared/ui/components/InlineCode";
import { Skeleton } from "@/shared/ui/components/Skeleton";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { ProgressActivityIcon } from "@/shared/ui/components/icons";
import type {
  TwitterPostRef,
  TwitterPostSummary,
} from "@/shared/lib/twitter/contracts";
import { OutreachPlanCard } from "./outreach-plan/OutreachPlanCard";
import { usePanelStack } from "../../contexts/PanelStackContext";
import { getProspectDisplayData } from "../../lib/getProspectDisplayData";
import { usePlanCollaboration } from "@/features/collaboration/lib/usePlanCollaboration";
import { PlanCollaborationBar } from "@/features/collaboration/ui";

// ============================================================================
// OutreachPlanSection — data-fetching wrapper around OutreachPlanCard
// ============================================================================

export interface OutreachPlanSectionProps {
  prospectId: string;
  onGeneratePlan?: () => void;
}

export function OutreachPlanSection({
  prospectId,
  onGeneratePlan: _onGeneratePlan,
}: OutreachPlanSectionProps) {
  const router = useRouter();
  const { pushPanel } = usePanelStack();

  const planDataQuery = useQueryWithStatus(api.outreach.getProspectPlan, {
    prospectId: prospectId as Id<"prospects">,
  });
  const planData = planDataQuery.data;
  const activeThread = useQuery(api.chat.getActiveThreadForProspect, {
    prospectId: prospectId as Id<"prospects">,
  });

  const prospectQuery = useQueryWithStatus(api.prospects.getProspect, {
    prospectId: prospectId as Id<"prospects">,
  });
  const prospect = prospectQuery.data;
  const isArchived = prospect?.status === "archived";

  const { approvePlan, isApproving } = useApproveOutreachPlan();
  const resumePlan = useMutation(api.outreach.resumePlan);
  const pausePlan = useMutation(api.outreach.pausePlan);
  const deletePlan = useMutation(api.outreach.deletePlan);
  const approveTask = useMutation(api.outreach.approveTask);
  const planPlatform =
    planData?.readiness?.requiredPlatforms?.[0] === "twitter" ||
    prospect?.platform === "twitter"
      ? "twitter"
      : "linkedin";
  const prospectDisplay = prospect
    ? getProspectDisplayData(prospect)
    : undefined;
  const planCollab = usePlanCollaboration({
    planId: planData?.plan._id,
    platform: planPlatform,
    prospectId,
    prospectName: prospectDisplay?.displayName || prospect?.displayName,
    prospectHandle: prospect?.socialProfiles?.twitter?.username
      ? `@${prospect.socialProfiles.twitter.username}`
      : prospect?.socialProfiles?.linkedin?.username
        ? `@${prospect.socialProfiles.linkedin.username}`
        : undefined,
    prospectAvatarUrl: prospectDisplay?.avatarUrl,
  });

  if (planDataQuery.isPending || prospectQuery.isPending) {
    return <PlanSkeleton />;
  }

  if (planDataQuery.isError || prospectQuery.isError) {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <p className="text-sm font-medium">Could not load outreach plan</p>
        <p className="text-muted-foreground mt-1 text-sm">
          {planDataQuery.error?.message ||
            prospectQuery.error?.message ||
            "Please try again."}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => router.refresh()}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (!planData && prospect?.planGenerationStatus === "generating") {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <ProgressActivityIcon className="text-primary mx-auto size-6 animate-spin" />
        <p className="mt-2 text-sm font-medium">
          <InlineCode variant="mark">△</InlineCode> Agent is creating the
          plan&hellip;
        </p>
        <p className="text-muted-foreground mt-1 text-xs">
          Reviewing their profile to find the right way to reach out.
        </p>
      </div>
    );
  }

  if (!planData) {
    if (planCollab.isViewer) {
      return (
        <div className="rounded-xl border border-dashed p-5 text-center">
          <p className="text-muted-foreground text-sm">
            No outreach plan yet for this profile.
          </p>
        </div>
      );
    }
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <p className="text-muted-foreground text-sm">
          Use <InlineCode>△ Agent</InlineCode> to plan and chat, or use{" "}
          <InlineCode>Generate plan</InlineCode> to create your first outreach
          plan draft.
        </p>
        <Button
          variant="outline"
          size="xs"
          className="mt-3"
          disabled={isArchived}
          title={
            isArchived ? "Unarchive this profile to generate a plan" : undefined
          }
          onClick={() => {
            router.push(`/agent?prospectId=${prospectId}&action=generatePlan`);
          }}
        >
          Generate plan
        </Button>
      </div>
    );
  }

  const { plan, tasks } = planData;
  const resolvedThreadId = activeThread?.threadId ?? plan.threadId;
  const isDraft = plan.status === "draft";
  const canStart = plan.status === "approved" && !plan.workflowId;
  const isExecuting = plan.status === "executing";
  const isResumable =
    plan.status === "paused" || plan.status === "blocked_auth";
  const isEditorApprovalRequired =
    planCollab.active &&
    !planCollab.isViewer &&
    planCollab.sendBehavior.kind === "approval_required";

  const handleApprovePlan = async () => {
    if (isEditorApprovalRequired) {
      planCollab.requestPlanApproval(plan.strategy.rationale);
      return;
    }
    if (planCollab.pendingPlanDraft && planCollab.canApprovePendingDraft) {
      planCollab.approvePendingPlanDraft();
    }
    await approvePlan({ planId: plan._id });
  };

  const handlePause = async () => {
    await pausePlan({ planId: plan._id });
  };

  const handleResume = async () => {
    await resumePlan({ planId: plan._id });
  };

  const handleDeletePlan = async () => {
    await toast.promise(deletePlan({ planId: plan._id }), {
      loading: "Deleting plan...",
      success: "Plan deleted",
      error: "Failed to delete plan",
    });
  };

  const handleEdit = () => {
    const url = resolvedThreadId
      ? `/agent?prospectId=${prospectId}&threadId=${resolvedThreadId}`
      : `/agent?prospectId=${prospectId}`;
    router.push(url);
  };

  const handleApproveTask = async ({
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
  };

  const handleTaskClick = () => {
    const url = resolvedThreadId
      ? `/agent?prospectId=${prospectId}&threadId=${resolvedThreadId}`
      : `/agent?prospectId=${prospectId}`;
    router.push(url);
  };

  const handleViewTask = ({
    taskId,
    targetTweetId,
    kind,
    panelMode,
    fallbackPost,
  }: {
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
  }) => {
    pushPanel("task-compose", {
      prospectId,
      taskId,
      targetTweetId,
      requestedKind: kind ?? "post",
      panelMode,
      fallbackPost,
    });
  };

  const statusLabelOverride =
    planCollab.pendingPlanDraft && isDraft
      ? planCollab.approverFirstName
        ? `Waiting for ${planCollab.approverFirstName}`
        : "Waiting approval"
      : undefined;

  const approveButtonLabel = isEditorApprovalRequired
    ? "Request approval"
    : planCollab.pendingPlanDraft && planCollab.canApprovePendingDraft
      ? "Approve plan"
      : undefined;

  const hideApproveButton =
    planCollab.isViewer ||
    (isEditorApprovalRequired && Boolean(planCollab.pendingPlanDraft));

  return (
    <OutreachPlanCard
      variant="current"
      status={plan.status}
      statusLabelOverride={statusLabelOverride}
      approveButtonLabel={approveButtonLabel}
      readiness={planData?.readiness}
      canStart={canStart}
      rationale={plan.strategy.rationale}
      tasks={tasks}
      prospectId={prospectId}
      threadId={resolvedThreadId}
      taskMode={planCollab.isViewer ? "readonly" : undefined}
      showTaskActions={!planCollab.isViewer}
      onEdit={planCollab.isViewer ? undefined : handleEdit}
      onDeletePlan={planCollab.isViewer ? undefined : handleDeletePlan}
      onApprove={
        !hideApproveButton && (isDraft || canStart)
          ? handleApprovePlan
          : undefined
      }
      onPause={!planCollab.isViewer && isExecuting ? handlePause : undefined}
      onResume={!planCollab.isViewer && isResumable ? handleResume : undefined}
      onApproveTask={planCollab.isViewer ? undefined : handleApproveTask}
      onViewTask={planCollab.isViewer ? undefined : handleViewTask}
      onTaskClick={planCollab.isViewer ? undefined : handleTaskClick}
      actionsDisabled={isArchived || isApproving}
      collaborationSlot={
        planCollab.showAccountControls || planCollab.pendingPlanDraft ? (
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
    />
  );
}

function PlanSkeleton() {
  return (
    <div className="rounded-xl border">
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-5 w-28 rounded-full" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-6 w-12" />
          <Skeleton className="h-6 w-16" />
        </div>
      </div>
      <div className="space-y-1 px-4 pb-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <div className="border-t px-4 py-3">
        <div className="flex items-start gap-3">
          <Skeleton className="mt-0.5 size-4 rounded" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
      <div className="border-t px-4 py-3">
        <div className="flex items-start gap-3">
          <Skeleton className="mt-0.5 size-4 rounded" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    </div>
  );
}
