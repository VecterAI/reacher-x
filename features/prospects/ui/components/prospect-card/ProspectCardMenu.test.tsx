// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ProspectCardMenu,
  type ProspectCardMenuActions,
} from "./ProspectCardMenu";

// Only the local (actions) menu renders here; stub the live menu's imports.
vi.mock("@/shared/hooks", () => ({}));
vi.mock("@/features/prospects/contexts/PanelStackContext", () => ({}));
vi.mock("@/features/prospects/contexts/ProspectProfileContext", () => ({}));
vi.mock("@/features/prospects/hooks/useProspectDmState", () => ({}));
vi.mock(
  "@/features/webapp/ui/components/tweet/useTwitterProfileNavigation",
  () => ({})
);
vi.mock(
  "@/features/webapp/ui/components/linkedin/useLinkedInProfileNavigation",
  () => ({})
);

const actions: ProspectCardMenuActions = {
  useCaseKey: "customer_prospecting",
  onStatusChange: vi.fn(),
  onOpenConversation: vi.fn(),
  onOpenAgent: vi.fn(),
  onViewPlatformProfile: vi.fn(),
  onShareProfile: vi.fn(),
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function renderMenu(onCardClick = vi.fn()) {
  act(() => {
    root.render(
      <div onClick={onCardClick}>
        <ProspectCardMenu
          actions={actions}
          prospectId={"prospects:1" as Id<"prospects">}
          platform="twitter"
          status="new"
          onViewProfile={vi.fn()}
        />
      </div>
    );
  });
  return host.querySelector("button")!;
}

const press = (target: Element, key: string) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });

test("the menu mounts open on the first click without clicking the card", () => {
  const onCardClick = vi.fn();
  const button = renderMenu(onCardClick);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });

  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(onCardClick).not.toHaveBeenCalled();
});

test("ArrowDown opens the menu on its first item, so Enter selects it", () => {
  press(renderMenu(), "ArrowDown");

  const focused = document.activeElement!;
  expect(focused.getAttribute("role")).toBe("menuitem");
  expect(focused.textContent).toBe("Agent");

  press(focused, "Enter");
  expect(actions.onOpenAgent).toHaveBeenCalledOnce();
});
