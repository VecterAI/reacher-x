// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ScrollArea } from "./ScrollArea";
import { VirtualList } from "./VirtualList";

class FakeResizeObserver {
  static observedElements = new Set<Element>();
  observe(element: Element) {
    FakeResizeObserver.observedElements.add(element);
  }
  unobserve(element: Element) {
    FakeResizeObserver.observedElements.delete(element);
  }
  disconnect() {
    FakeResizeObserver.observedElements.clear();
  }
}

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

describe("VirtualList", () => {
  test("mounts only a bounded window of items inside a ScrollArea", () => {
    const items = Array.from({ length: 100 }, (_, index) => `item-${index}`);

    act(() => {
      root.render(<ScrollArea>{null}</ScrollArea>);
    });

    const viewport = host.querySelector('[data-slot="scroll-area-viewport"]');
    if (!viewport) throw new Error("Expected scroll-area-viewport");
    Object.defineProperty(viewport, "clientHeight", {
      value: 400,
      configurable: true,
    });

    act(() => {
      root.render(
        <ScrollArea>
          <VirtualList
            items={items}
            getKey={(item) => item}
            renderItem={(item) => <div>{item}</div>}
            estimateSize={100}
            overscan={2}
          />
        </ScrollArea>
      );
    });

    const mountedRows = host.querySelectorAll('[role="listitem"]');
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(items.length);
  });

  test("resolves a PageScrollArea ancestor when not inside a ScrollArea", () => {
    const items = Array.from({ length: 60 }, (_, index) => `row-${index}`);

    act(() => {
      root.render(<div data-slot="page-scroll-area" />);
    });

    const pageScroll = host.querySelector('[data-slot="page-scroll-area"]');
    if (!pageScroll) throw new Error("Expected page-scroll-area");
    Object.defineProperty(pageScroll, "clientHeight", {
      value: 320,
      configurable: true,
    });

    act(() => {
      root.render(
        <div data-slot="page-scroll-area">
          <VirtualList
            items={items}
            getKey={(item) => item}
            renderItem={(item) => <div>{item}</div>}
            estimateSize={80}
            overscan={2}
          />
        </div>
      );
    });

    const mountedRows = host.querySelectorAll('[role="listitem"]');
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(items.length);
  });

  test("observes the scroll content wrapper so preceding content resizes refresh scrollMargin", () => {
    act(() => {
      root.render(
        <div data-slot="page-scroll-area">
          <div data-testid="scroll-content">
            <div data-testid="preceding-section" />
            <VirtualList
              items={["a", "b"]}
              getKey={(item) => item}
              renderItem={(item) => <div>{item}</div>}
            />
          </div>
        </div>
      );
    });

    const scrollContent = host.querySelector('[data-testid="scroll-content"]');
    expect(scrollContent).not.toBeNull();
    expect(
      scrollContent
        ? FakeResizeObserver.observedElements.has(scrollContent)
        : false
    ).toBe(true);
  });

  test("resolves the ScrollArea viewport when ScrollArea and VirtualList mount in the same render", () => {
    const items = Array.from(
      { length: 40 },
      (_, index) => `same-render-${index}`
    );

    act(() => {
      root.render(
        <ScrollArea>
          <VirtualList
            items={items}
            getKey={(item) => item}
            renderItem={(item) => <div>{item}</div>}
            estimateSize={100}
            overscan={2}
          />
        </ScrollArea>
      );
    });

    const viewport = host.querySelector('[data-slot="scroll-area-viewport"]');
    expect(viewport).not.toBeNull();
    const list = host.querySelector('[role="list"]');
    expect(list).not.toBeNull();
    expect(list ? FakeResizeObserver.observedElements.has(list) : false).toBe(
      true
    );
  });
});
