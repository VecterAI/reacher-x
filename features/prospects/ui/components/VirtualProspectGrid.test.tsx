// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { VirtualProspectGrid } from "./VirtualProspectGrid";

const measureElement = vi.hoisted(() => vi.fn());

// Every row is "visible", so the test exercises how cards register for measuring.
vi.mock("@tanstack/react-virtual", () => ({
  observeElementRect: vi.fn(),
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 110,
        end: index * 110 + 110,
      })),
    getTotalSize: () => count * 110,
    measure: vi.fn(),
    scrollToIndex: vi.fn(),
    range: { startIndex: 0, endIndex: count - 1 },
    measureElement,
  }),
}));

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
  measureElement.mockClear();
});

const render = (items: string[]) =>
  act(() => {
    root.render(
      <VirtualProspectGrid
        items={items}
        getKey={(item) => item}
        renderItem={(item) => <span>{item}</span>}
      />
    );
  });

test("re-registers a card for measuring when its row changes", () => {
  render(["b", "c"]);
  measureElement.mockClear();

  // Prepending shifts every row; "b" stays first in its row but moves to row 1.
  render(["a", "b", "c"]);

  const registered = measureElement.mock.calls
    .map(([node]) => node as HTMLElement | null)
    .filter((node): node is HTMLElement => node !== null)
    .map((node) => `${node.textContent}@${node.getAttribute("data-index")}`);
  expect(registered).toEqual(expect.arrayContaining(["b@1", "c@2"]));
});
