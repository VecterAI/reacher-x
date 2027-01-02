// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Tweet as TweetType } from "@/features/threads/types";
import { TweetMenu } from "./TweetMenu";

const openProfileMock = vi.fn();

vi.mock("./useTwitterProfileNavigation", () => ({
  useTwitterProfileNavigation: () => ({ openProfile: openProfileMock }),
}));

let host: HTMLDivElement;
let root: Root;

const sampleTweet = {
  id_str: "12345",
  full_text: "Hello world",
} as unknown as TweetType;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  openProfileMock.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("TweetMenu lazy mounting", () => {
  test("does not mount Radix dropdown content until first click and opens immediately", () => {
    act(() => {
      root.render(
        <TweetMenu
          tweetUrl="https://x.com/alice/status/12345"
          profileUrl="https://x.com/alice"
          screenName="alice"
          tweet={sampleTweet}
        />
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="More options"]'
    );
    expect(trigger).not.toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();

    act(() => {
      trigger?.click();
    });

    const menu = document.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("Open on X/Twitter");
    expect(menu?.textContent).toContain("Copy post text");
  });

  test("focuses the first enabled menu item on first keyboard activation", () => {
    act(() => {
      root.render(
        <TweetMenu
          tweetUrl="https://x.com/alice/status/12345"
          profileUrl="https://x.com/alice"
          screenName="alice"
          tweet={sampleTweet}
        />
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="More options"]'
    );
    expect(trigger).not.toBeNull();

    act(() => {
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });

    const firstItem = document.querySelector<HTMLElement>(
      '[role="menuitem"]:not([data-disabled])'
    );
    expect(firstItem).not.toBeNull();
    expect(document.activeElement).toBe(firstItem);
  });
});
