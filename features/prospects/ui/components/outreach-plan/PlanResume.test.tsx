// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AgentPlanPanel } from "@/features/agent/ui/components/AgentPlanPanel";
import { resolveOutreachWriteFailure } from "@/convex/lib/outreachWriteRetryCore";
import { OutreachPlanSection } from "../OutreachPlanSection";

const mocks = vi.hoisted(() => ({
  resume: vi.fn(),
  toastError: vi.fn(),
  planData: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(reference) === "outreach:resumePlan"
      ? mocks.resume
      : vi.fn(),
  useQuery: () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, loading: vi.fn(), success: vi.fn() },
}));
vi.mock("@/shared/hooks", () => ({
  useActiveUseCaseLabels: () => ({ entitySingular: "Person" }),
  useConvexReady: () => ({ isReady: true, isLoading: false, error: null }),
  useQueryWithStatus: (reference: Parameters<typeof getFunctionName>[0]) => ({
    data:
      getFunctionName(reference) === "outreach:getProspectPlan"
        ? mocks.planData
        : { status: "in_progress" },
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/features/webapp/ui/components", () => ({
  PageLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PageHeader: ({ actions }: { actions: ReactNode }) => <div>{actions}</div>,
  PageContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../contexts/PanelStackContext", () => ({
  usePanelStack: () => ({ pushPanel: vi.fn() }),
}));
vi.mock("./TaskItem", () => ({ TaskItem: () => null }));

let root: Root;
let host: HTMLElement;

function pausedPlan(operation?: "task" | "connection_request") {
  const failure = {
    classification: "transient_network",
    message: "request timed out",
    retryable: true,
  };
  return {
    plan: {
      _id: "plan-1",
      status: "paused",
      strategy: { rationale: "Say hello." },
    },
    readiness: { missingPlatforms: [] },
    tasks: [
      {
        _id: "task-1",
        order: 1,
        type: "dm",
        description: "Send a message",
        status: "failed",
        resultData: {
          error: resolveOutreachWriteFailure(
            failure,
            operation !== undefined,
            operation
          ),
        },
      },
    ],
  };
}

const click = (label: string) =>
  act(async () => {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label
    );
    if (!button) throw new Error(`Missing button: ${label}`);
    button.click();
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.resume.mockReset().mockResolvedValue(null);
  mocks.toastError.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe.each([
  [
    "agent plan panel",
    <AgentPlanPanel key="agent" prospectId="prospect-1" onClose={() => {}} />,
  ],
  [
    "prospect plan section",
    <OutreachPlanSection key="prospect" prospectId="prospect-1" />,
  ],
])("%s resume", (_name, view) => {
  test("explains an unconfirmed connection request and resumes once confirmed", async () => {
    mocks.planData = pausedPlan("connection_request");
    await act(async () => root.render(view));

    await click("Resume");
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Was your connection request sent?"
    );
    expect(document.body.textContent).toContain("sent invitations on LinkedIn");

    await click("I checked, resume");
    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith({
      planId: "plan-1",
      confirmUncertainOutcome: true,
    });
  });

  test("explains an unconfirmed message and does nothing on cancel", async () => {
    mocks.planData = pausedPlan("task");
    await act(async () => root.render(view));

    await click("Resume");
    expect(document.body.textContent).toContain("Was your message sent?");
    await click("Cancel");
    expect(mocks.resume).not.toHaveBeenCalled();
  });

  test("resumes an ordinary failure without a dialog and shows errors", async () => {
    mocks.planData = pausedPlan();
    mocks.resume.mockRejectedValue(new Error("offline"));
    await act(async () => root.render(view));

    await click("Resume");
    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith({ planId: "plan-1" });
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Could not resume the plan. Try again."
    );
  });
});
