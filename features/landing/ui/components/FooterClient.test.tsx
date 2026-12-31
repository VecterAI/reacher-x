// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "system", setTheme: vi.fn() }),
}));
vi.mock("./LandingBookDemoCta", () => ({
  LandingBookDemoLink: ({ className }: { className?: string }) => (
    <a href="#book-demo" className={className}>
      Book a demo
    </a>
  ),
}));

import { FooterClient } from "./FooterClient";

const container = document.createElement("div");
let root = createRoot(container);

afterEach(async () => {
  await act(() => root.unmount());
  root = createRoot(container);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function renderFooter(currentYear: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => root.render(<FooterClient currentYear={currentYear} />));
  return container.querySelector("small")?.textContent ?? "";
}

test("SSR uses the provided server year without reading the clock", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T00:05:00"));

  const html = renderToStaticMarkup(<FooterClient currentYear={2026} />);
  expect(html).toContain("Copyright © 2026");
});

test("client render advances to the visitor's local year", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T00:05:00"));

  const text = await renderFooter(2026);
  expect(text).toContain("Copyright © 2027");
});

test("client render does not regress behind the server year", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T23:55:00"));

  const text = await renderFooter(2027);
  expect(text).toContain("Copyright © 2027");
});
