// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";
import { VirtualProspectGrid } from "./VirtualProspectGrid";

// happy-dom has no layout or ResizeObserver: the test gives the viewport a
// height, and this records which elements are being observed.
class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>();
  callback: ResizeObserverCallback;
  observed = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.all.add(this);
  }
  observe(element: Element) {
    this.observed.add(element);
  }
  unobserve(element: Element) {
    this.observed.delete(element);
  }
  disconnect() {
    this.observed.clear();
  }
  trigger(element: Element, width: number, height = 400) {
    this.callback(
      [
        {
          target: element,
          contentRect: { width, height } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this
    );
  }
}

const isObserved = (element: Element) =>
  [...FakeResizeObserver.all].some((observer) =>
    observer.observed.has(element)
  );

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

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
  FakeResizeObserver.all.clear();
  vi.unstubAllGlobals();
});

// The feed mounts the grid inside an existing ScrollArea, as here.
const render = (items: string[]) =>
  act(() => {
    root.render(
      <ScrollArea>
        {items.length > 0 && (
          <VirtualProspectGrid
            items={items}
            getKey={(item) => item}
            renderItem={(item) => <span>{item}</span>}
          />
        )}
      </ScrollArea>
    );
  });

const unobservedCards = () =>
  [...host.querySelectorAll('[role="listitem"]')]
    .filter((card) => !isObserved(card))
    .map((card) => card.textContent);

test("cards that move to another row stay observed for measuring", () => {
  render([]);
  Object.defineProperty(
    host.querySelector('[data-slot="scroll-area-viewport"]'),
    "clientHeight",
    { value: 800 }
  );
  render(["a", "b", "c", "d"]);

  // One column here, and each row's first card is the one that measures it.
  // Removing the first card moves every card up a row...
  render(["b", "c", "d"]);
  expect(unobservedCards()).toEqual([]);

  // ...and adding one above moves every card down a row.
  render(["a", "b", "c", "d"]);
  expect(unobservedCards()).toEqual([]);
});

test("column count updates immediately when width crosses a column threshold", () => {
  render([]);
  Object.defineProperty(
    host.querySelector('[data-slot="scroll-area-viewport"]'),
    "clientHeight",
    { value: 800 }
  );
  render(["a", "b", "c", "d"]);

  const grid = host.querySelector<HTMLDivElement>('[role="list"]');
  expect(grid).not.toBeNull();
  expect(grid?.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");

  const gridObserver = [...FakeResizeObserver.all].find((observer) =>
    observer.observed.has(grid!)
  );
  expect(gridObserver).toBeDefined();

  // First measurement establishes baseline width (1 column).
  act(() => gridObserver!.trigger(grid!, 360));
  expect(grid?.style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");

  // Crossing threshold to 2 columns updates immediately without waiting for debounce.
  act(() => gridObserver!.trigger(grid!, 720));
  expect(grid?.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
});
