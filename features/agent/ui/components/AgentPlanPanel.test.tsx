// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AgentPlanPanel } from "./AgentPlanPanel";
import { OutreachPlanSection } from "@/features/prospects/ui/components/OutreachPlanSection";

const mocks = vi.hoisted(() => ({
  queryCalls: [] as Array<{ fn: string; args: unknown }>,
  planData: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
    promise: vi.fn(),
  },
}));
vi.mock("@/shared/hooks", () => ({
  useActiveUseCaseLabels: () => ({ entitySingular: "Person" }),
  useConvexReady: () => ({ isReady: true, isLoading: false, error: null }),
  useQueryWithStatus: (
    reference: Parameters<typeof getFunctionName>[0],
    args: unknown
  ) => {
    const fn = getFunctionName(reference);
    mocks.queryCalls.push({ fn, args });
    return {
      data:
        fn === "outreach:getProspectPlan"
          ? mocks.planData
          : { status: "contacted" },
      isPending: false,
      isError: false,
    };
  },
}));
vi.mock("@/features/webapp/ui/components", () => ({
  PageLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PageHeader: ({
    title,
    titleSuffix,
    actions,
  }: {
    title?: ReactNode;
    titleSuffix?: ReactNode;
    actions?: ReactNode;
  }) => (
    <div>
      <span>{title}</span>
      <span>{titleSuffix}</span>
      <div>{actions}</div>
    </div>
  ),
  PageContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/features/prospects/contexts/PanelStackContext", () => ({
  usePanelStack: () => ({ pushPanel: vi.fn() }),
}));
vi.mock("@/features/prospects/ui/components/outreach-plan/TaskItem", () => ({
  TaskItem: ({
    description,
    status,
  }: {
    description: string;
    status: string;
  }) => (
    <li data-status={status}>
      {description} ({status})
    </li>
  ),
}));

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.queryCalls = [];
  mocks.planData = undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("AgentPlanPanel completed plan rendering", () => {
  test("requests includeCompleted and renders completed plan tasks instead of empty state", async () => {
    mocks.planData = {
      plan: {
        _id: "plan-completed",
        status: "completed",
        strategy: { rationale: "Congratulate them on the launch." },
      },
      readiness: { missingPlatforms: [] },
      tasks: [
        {
          _id: "task-1",
          order: 1,
          type: "dm",
          description: "Send congratulatory DM",
          status: "completed",
        },
      ],
    };

    await act(async () =>
      root.render(<AgentPlanPanel prospectId="prospect-1" onClose={() => {}} />)
    );

    const planQueryCall = mocks.queryCalls.find(
      (call) => call.fn === "outreach:getProspectPlan"
    );
    expect(planQueryCall?.args).toEqual({
      prospectId: "prospect-1",
      includeCompleted: true,
    });

    expect(document.body.textContent).toContain("Completed");
    expect(document.body.textContent).toContain(
      "Congratulate them on the launch."
    );
    expect(document.body.textContent).toContain(
      "Send congratulatory DM (completed)"
    );
    expect(document.body.textContent).not.toContain(
      "No outreach plan is available"
    );
  });

  test("OutreachPlanSection continues omitting includeCompleted", async () => {
    mocks.planData = null;

    await act(async () =>
      root.render(<OutreachPlanSection prospectId="prospect-1" />)
    );

    const planQueryCall = mocks.queryCalls.find(
      (call) => call.fn === "outreach:getProspectPlan"
    );
    expect(planQueryCall?.args).toEqual({
      prospectId: "prospect-1",
    });
  });
});
