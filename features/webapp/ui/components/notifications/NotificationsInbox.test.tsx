// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  NotificationsInbox,
  type NotificationItem,
} from "./NotificationsInbox";

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/shared/hooks", () => ({
  useActiveUseCaseLabels: () => ({
    entitySingular: "Person",
    routes: { detailHref: (id: string) => `/prospects/${id}` },
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("NotificationsInbox", () => {
  test("shows pending indicator for ungrouped pending notifications", () => {
    const now = Date.now();
    const pendingSingle: NotificationItem = {
      _id: "notif-1",
      _creationTime: now,
      eventUpdatedAt: now,
      type: "prospects_found",
      title: "Found 5 new people",
      message: "Ready to review.",
      status: "pending",
    };

    act(() => {
      root.render(<div data-slot="page-scroll-area" />);
    });

    const pageScroll = host.querySelector('[data-slot="page-scroll-area"]');
    if (!pageScroll) throw new Error("Expected page-scroll-area");
    Object.defineProperty(pageScroll, "clientHeight", {
      value: 400,
      configurable: true,
    });

    const onSelect = vi.fn();
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        <div data-slot="page-scroll-area">
          <NotificationsInbox
            notifications={[pendingSingle]}
            onSelect={onSelect}
            onDismiss={onDismiss}
          />
        </div>
      );
    });

    expect(
      host.querySelector('[aria-label="Pending notification"]')
    ).not.toBeNull();
    expect(host.textContent).toContain("Found 5 new people");
  });
});
