"use client";

import * as React from "react";
import { getUncertainOutreachWriteOperation } from "@/convex/lib/outreachWriteRetryCore";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/components/AlertDialog";
import { Button } from "@/shared/ui/components/Button";

export interface ResumePlanOptions {
  confirmUncertainOutcome?: boolean;
}

interface PlanResumeButtonProps {
  tasks: { type: string; status: string; resultData?: unknown }[];
  onResume: (options?: ResumePlanOptions) => void;
  disabled?: boolean;
}

const TASK_NOUNS: Record<string, string> = {
  dm: "message",
  comment: "comment",
  react: "reaction",
};

/** What the owner has to check before an unconfirmed step can run again. */
function getUncertainStepCopy(tasks: PlanResumeButtonProps["tasks"]) {
  for (const task of tasks) {
    if (task.status !== "failed") continue;
    const operation = getUncertainOutreachWriteOperation(task.resultData);
    if (!operation) continue;
    if (operation === "connection_request") {
      return {
        title: "Was your connection request sent?",
        description:
          "We could not confirm it. Check your sent invitations on LinkedIn first. When you resume, ReacherX checks the connection again and sends a new request only if it does not find one.",
      };
    }
    const noun = TASK_NOUNS[task.type] ?? "message";
    return {
      title: `Was your ${noun} sent?`,
      description: `We could not confirm it. Check the conversation or post first. Resuming sends the ${noun} again, so resume only if it is not there. If it was sent, edit the plan to remove this step.`,
    };
  }
  return null;
}

/** Resume action that asks the owner to confirm an unconfirmed step first. */
export function PlanResumeButton({
  tasks,
  onResume,
  disabled = false,
}: PlanResumeButtonProps) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const uncertainStep = getUncertainStepCopy(tasks);

  return (
    <>
      <Button
        size="xs"
        variant="secondary"
        onClick={() => (uncertainStep ? setConfirmOpen(true) : onResume())}
        disabled={disabled}
      >
        Resume
      </Button>
      {uncertainStep && (
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{uncertainStep.title}</AlertDialogTitle>
              <AlertDialogDescription>
                {uncertainStep.description}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel size="xs">Cancel</AlertDialogCancel>
              <AlertDialogAction
                size="xs"
                disabled={disabled}
                onClick={() => onResume({ confirmUncertainOutcome: true })}
              >
                I checked, resume
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
