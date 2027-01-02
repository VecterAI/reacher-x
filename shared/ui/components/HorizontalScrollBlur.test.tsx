// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HorizontalScrollBlur } from "./HorizontalScrollBlur";

let host: HTMLDivElement;
let root: Root;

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

test("updates edge blur data attributes on overflow and scroll without tabIndex", () => {
  const scrollRef = { current: null as HTMLDivElement | null };

  act(() => {
    root.render(
      <HorizontalScrollBlur ref={scrollRef}>
        <div style={{ width: "600px" }}>wide row</div>
      </HorizontalScrollBlur>
    );
  });

  const wrapper = host.querySelector<HTMLDivElement>(
    '[data-slot="horizontal-scroll-blur"]'
  );
  const scroller = scrollRef.current;
  expect(wrapper).not.toBeNull();
  expect(scroller).not.toBeNull();
  expect(scroller?.hasAttribute("tabindex")).toBe(false);

  Object.defineProperty(scroller!, "clientWidth", {
    value: 200,
    configurable: true,
  });
  Object.defineProperty(scroller!, "scrollWidth", {
    value: 600,
    configurable: true,
  });
  Object.defineProperty(scroller!, "scrollLeft", {
    value: 0,
    writable: true,
    configurable: true,
  });

  act(() => {
    scroller!.dispatchEvent(new Event("scroll"));
  });
  expect(wrapper?.dataset.scrollBlurLeft).toBe("false");
  expect(wrapper?.dataset.scrollBlurRight).toBe("true");

  act(() => {
    scroller!.scrollLeft = 100;
    scroller!.dispatchEvent(new Event("scroll"));
  });
  expect(wrapper?.dataset.scrollBlurLeft).toBe("true");
  expect(wrapper?.dataset.scrollBlurRight).toBe("true");

  act(() => {
    scroller!.scrollLeft = 400;
    scroller!.dispatchEvent(new Event("scroll"));
  });
  expect(wrapper?.dataset.scrollBlurLeft).toBe("true");
  expect(wrapper?.dataset.scrollBlurRight).toBe("false");
});
