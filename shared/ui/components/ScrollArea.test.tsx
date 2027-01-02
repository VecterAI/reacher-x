// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ScrollArea, useScrollAreaViewportRef } from "./ScrollArea";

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

describe("ScrollArea", () => {
  test("applies scroll-fade by default and omits it when scrollFade is false", () => {
    act(() => {
      root.render(
        <ScrollArea>
          <div>content</div>
        </ScrollArea>
      );
    });

    const defaultViewport = host.querySelector(
      '[data-slot="scroll-area-viewport"]'
    );
    expect(defaultViewport?.className).toContain("scroll-fade");

    act(() => {
      root.render(
        <ScrollArea scrollFade={false}>
          <div>content</div>
        </ScrollArea>
      );
    });

    const optOutViewport = host.querySelector(
      '[data-slot="scroll-area-viewport"]'
    );
    expect(optOutViewport?.className).not.toContain("scroll-fade");
  });

  test("native mode renders a native scroll container without Radix scrollbar and preserves viewport ref context", () => {
    let observedViewport: HTMLDivElement | null = null;

    function ViewportProbe() {
      const viewportRef = useScrollAreaViewportRef();
      observedViewport = viewportRef?.current ?? null;
      return <div>probe</div>;
    }

    act(() => {
      root.render(
        <ScrollArea native scrollFade={false}>
          <ViewportProbe />
        </ScrollArea>
      );
    });
    // Re-render once so ref is populated after commit.
    act(() => {
      root.render(
        <ScrollArea native scrollFade={false}>
          <ViewportProbe />
        </ScrollArea>
      );
    });

    const viewport = host.querySelector('[data-slot="scroll-area-viewport"]');
    const radixScrollbar = host.querySelector(
      '[data-slot="scroll-area-scrollbar"]'
    );

    expect(viewport).not.toBeNull();
    expect(viewport?.className).toContain("overflow-y-auto");
    expect(viewport?.className).toContain("overscroll-contain");
    expect(viewport?.className).toContain("scrollbar-thin");
    expect(viewport?.className).toContain("outline-none");
    expect(viewport?.className).not.toContain("scroll-fade");
    expect(radixScrollbar).toBeNull();
    expect(observedViewport).toBe(viewport);
  });

  test('native mode with scrollbar="none" keeps scrolling and hides scrollbar', () => {
    act(() => {
      root.render(
        <ScrollArea native scrollbar="none" scrollFade={false}>
          <div>content</div>
        </ScrollArea>
      );
    });

    const viewport = host.querySelector('[data-slot="scroll-area-viewport"]');
    expect(viewport).not.toBeNull();
    expect(viewport?.className).toContain("overflow-auto");
    expect(viewport?.className).not.toContain("overflow-hidden");
    expect(viewport?.className).not.toContain("scrollbar-thin");
    expect(viewport?.className).toContain("[scrollbar-width:none]");
    expect(viewport?.className).toContain("[&::-webkit-scrollbar]:hidden");
  });
});
