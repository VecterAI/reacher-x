// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { BlogToolbar } from "./BlogToolbar";

test("stale category props cannot crash the toolbar after a category is deleted", () => {
  const html = renderToStaticMarkup(
    createElement(BlogToolbar, {
      categories: JSON.parse(
        '["engineering","demo-content","removed-category"]'
      ),
    })
  );
  expect(html).toContain('href="/blog/category/engineering"');
  expect(html).toContain(">Engineering<");
  expect(html).toContain(">All<");
  expect(html).not.toMatch(/demo-content|removed-category/);
});

test("the toolbar keeps All and search when every cached category has been deleted", () => {
  const html = renderToStaticMarkup(
    createElement(BlogToolbar, {
      categories: JSON.parse('["demo-content"]'),
    })
  );
  expect(html).toContain('href="/blog"');
  expect(html).toContain('aria-label="Search blog posts"');
  expect(html).not.toContain("/blog/category/");
});

test("category tabs switch client-side on primary click while allowing modifier clicks", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSelectCategory = vi.fn();

  try {
    await act(async () => {
      root.render(
        createElement(BlogToolbar, {
          categories: ["engineering", "tutorials"],
          onSelectCategory,
        })
      );
    });

    const engineeringLink = host.querySelector(
      'a[href="/blog/category/engineering"]'
    ) as HTMLAnchorElement;
    expect(engineeringLink).not.toBeNull();

    let primaryDefaultPrevented = false;
    await act(async () => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      engineeringLink.dispatchEvent(event);
      primaryDefaultPrevented = event.defaultPrevented;
    });
    expect(primaryDefaultPrevented).toBe(true);
    expect(onSelectCategory).toHaveBeenCalledWith("engineering");

    onSelectCategory.mockClear();
    let metaDefaultPrevented = false;
    await act(async () => {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: true,
      });
      engineeringLink.dispatchEvent(event);
      metaDefaultPrevented = event.defaultPrevented;
    });
    expect(metaDefaultPrevented).toBe(false);
    expect(onSelectCategory).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
