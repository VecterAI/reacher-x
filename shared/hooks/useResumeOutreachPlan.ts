"use client";

import { useCallback, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { captureClientErrorMessage } from "@/shared/lib/errors";

/** Shared resume call and error feedback for both plan interfaces. */
export function useResumeOutreachPlan() {
  const resume = useMutation(api.outreach.resumePlan);
  const pending = useRef(false);
  const [isResuming, setIsResuming] = useState(false);
  const resumePlan = useCallback(
    async (args: {
      planId: Id<"outreachPlans">;
      confirmUncertainOutcome?: boolean;
    }) => {
      if (pending.current) return;
      pending.current = true;
      setIsResuming(true);
      try {
        await resume(args);
      } catch (error) {
        toast.error(
          captureClientErrorMessage(
            error,
            "Could not resume the plan. Try again.",
            "ResumeOutreachPlan"
          )
        );
      } finally {
        pending.current = false;
        setIsResuming(false);
      }
    },
    [resume]
  );
  return { resumePlan, isResuming };
}
