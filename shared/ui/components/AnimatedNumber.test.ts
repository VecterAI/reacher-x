// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import AnimatedNumber from "./AnimatedNumber";
import { AnimationActivityProvider } from "@/shared/contexts/AnimationActivityProvider";

const seenFlowValues: number[] = [];

vi.mock("@number-flow/react", () => ({
  default: ({ value, willChange }: { value: number; willChange?: boolean }) => {
    seenFlowValues.push(value);
    return h(
      "number-flow-react",
      { "data-will-change": String(willChange) },
      value
    );
  },
  useIsSupported: () => true,
  useCanAnimate: () => true,
}));

test("inactive initial numbers show their value even when mount animation is requested", () => {
  const html = renderToStaticMarkup(
    h(AnimationActivityProvider, {
      active: false,
      children: h(AnimatedNumber, { value: 42, animateOnMount: true }),
    })
  );
  expect(html).toContain(">42<");
  expect(html).not.toContain(">0<");
});
test("the normal active surface retains its requested mount animation start", () => {
  const html = renderToStaticMarkup(
    h(AnimatedNumber, { value: 42, animateOnMount: true })
  );
  expect(html).toContain(">0<");
});

test("static numbers with animateOnMount=false skip NumberFlow until value changes and default willChange to false", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  seenFlowValues.length = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(h(AnimatedNumber, { value: 42 })));
    expect(host.querySelector("number-flow-react")).toBeNull();
    expect(seenFlowValues).toEqual([]);
    expect(host.textContent).toBe("42");

    await act(async () => root.render(h(AnimatedNumber, { value: 45 })));
    const flow = host.querySelector("number-flow-react");
    expect(flow).not.toBeNull();
    expect(flow?.getAttribute("data-will-change")).toBe("false");
    expect(seenFlowValues).toEqual([42, 45]);
    expect(flow?.textContent).toBe("45");

    await act(async () =>
      root.render(h(AnimatedNumber, { value: 45, animate: false }))
    );
    expect(host.querySelector("number-flow-react")).toBeNull();
    await act(async () =>
      root.render(h(AnimatedNumber, { value: 50, animate: false }))
    );
    expect(host.textContent).toBe("50");

    await act(async () =>
      root.render(
        h(AnimatedNumber, { value: 50, animateOnMount: true, willChange: true })
      )
    );
    expect(
      host.querySelector("number-flow-react")?.getAttribute("data-will-change")
    ).toBe("true");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("re-enabling animate on initialRounded after changing static value resyncs displayed text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  seenFlowValues.length = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(h(AnimatedNumber, { value: 42, animate: false }))
    );
    expect(host.textContent).toBe("42");

    await act(async () =>
      root.render(h(AnimatedNumber, { value: 45, animate: false }))
    );
    expect(host.textContent).toBe("45");

    await act(async () =>
      root.render(h(AnimatedNumber, { value: 42, animate: true }))
    );
    expect(host.querySelector("number-flow-react")).toBeNull();
    expect(seenFlowValues).toEqual([]);
    expect(host.textContent).toBe("42");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
