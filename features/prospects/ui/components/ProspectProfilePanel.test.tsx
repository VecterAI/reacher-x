// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ProspectProfilePanel,
  type ProspectProfileData,
} from "./ProspectProfilePanel";

vi.mock("convex/react", () => ({ useAction: () => vi.fn() }));
vi.mock("@/shared/hooks", () => ({
  useActiveUseCaseLabels: () => ({ entitySingular: "Person" }),
}));
vi.mock("../../contexts/PanelStackContext", () => ({
  usePanelStack: () => ({ popPanel: vi.fn(), pushPanel: vi.fn() }),
}));
vi.mock(
  "@/features/webapp/ui/components/tweet/useTwitterProfileNavigation",
  () => ({ useTwitterProfileNavigation: () => ({ openProfile: vi.fn() }) })
);
vi.mock("@/features/webapp/ui/components", () => {
  const Shell = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return { PageLayout: Shell, PageHeader: Shell, PageContent: Shell };
});
vi.mock("./tabs/RelevantActivityTab", () => ({
  RelevantActivityTab: () => null,
}));
vi.mock("./tabs/YourInteractionsTab", () => ({
  YourInteractionsTab: () => null,
}));
vi.mock("./tabs/ActivityLogTab", () => ({ ActivityLogTab: () => null }));
vi.mock("./ProspectProfileHeader", () => ({
  ProspectProfileHeader: () => null,
}));
vi.mock("./PipelineTimeline", () => ({ PipelineTimeline: () => null }));
vi.mock("./ProspectDetailsCard", () => ({ ProspectDetailsCard: () => null }));
vi.mock("./SocialProfileLinks", () => ({ SocialProfileLinks: () => null }));
vi.mock("./OutreachPlanSection", () => ({ OutreachPlanSection: () => null }));

// Under the old 150 character limit for the toggle.
const bio =
  "I ran a bakery for 10 years.\nNow I help others open theirs.\nBread, coffee, books.\nBased in a small town.";
const CLAMPED_HEIGHT = 60;

let host: HTMLDivElement;
let root: Root;
let fullHeight: number;

const intro = () =>
  [...host.querySelectorAll("p")].find((p) => p.textContent === bio)!;
const toggle = () =>
  [...host.querySelectorAll("button")].find((button) =>
    /^Show (more|less)$/.test(button.textContent ?? "")
  );

const render = (
  prospect: Partial<ProspectProfileData> = {},
  preview?: {
    useCaseKey?: "customer_prospecting" | "recruiting" | "investor_outreach";
  }
) =>
  act(async () =>
    root.render(
      <ProspectProfilePanel
        mode="ui_preview"
        preview={preview}
        disableMobileDrawer
        prospect={{ id: "demo-1", briefIntro: bio, ...prospect }}
      />
    )
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom has no layout, so the text height is set by each test.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => fullHeight
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => CLAMPED_HEIGHT
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("a short bio that does not fit can be opened and closed", async () => {
  fullHeight = CLAMPED_HEIGHT + 20;
  await render();

  expect(intro().className).toContain("line-clamp-3");
  expect(toggle()?.textContent).toBe("Show more");

  await act(async () => toggle()!.click());
  expect(intro().className).not.toContain("line-clamp-3");
  expect(toggle()?.textContent).toBe("Show less");

  await act(async () => toggle()!.click());
  expect(intro().className).toContain("line-clamp-3");
});

test("a bio that fits has no toggle, however long it is", async () => {
  fullHeight = CLAMPED_HEIGHT;
  await render({ briefIntro: "Baker and coffee fan. ".repeat(8) });

  expect(toggle()).toBeUndefined();
});

test("the next prospect starts with a closed bio", async () => {
  fullHeight = CLAMPED_HEIGHT + 20;
  await render();
  await act(async () => toggle()!.click());

  await render({ id: "demo-2" });

  expect(intro().className).toContain("line-clamp-3");
  expect(toggle()?.textContent).toBe("Show more");
});

const sampleSignals = [
  {
    pain: "Scaled paid acquisition across Meta and Google",
    solution: "Matches the open growth lead role",
    evidencePosts: [],
  },
];

test.each([
  [undefined, "What they need", "How you can help"],
  ["customer_prospecting" as const, "What they need", "How you can help"],
  ["recruiting" as const, "Experience & skills", "Why they fit"],
  ["investor_outreach" as const, "Investment focus", "Why you fit"],
])(
  "renders adaptive profile signal column labels for %s",
  async (useCaseKey, expectedSignalLabel, expectedFitLabel) => {
    fullHeight = CLAMPED_HEIGHT;
    await render(
      { painPoints: sampleSignals },
      useCaseKey ? { useCaseKey } : undefined
    );

    expect(host.textContent).toContain(expectedSignalLabel);
    expect(host.textContent).toContain(expectedFitLabel);
  }
);
