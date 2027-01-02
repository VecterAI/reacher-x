// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { UIMessage } from "../hooks/useAgentChat";

const mocks = vi.hoisted(() => ({
  useSmoothText: vi.fn((text: string) => [text]),
}));

vi.mock("@convex-dev/agent/react", () => ({
  useSmoothText: mocks.useSmoothText,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/agent",
}));
vi.mock("convex/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("convex/react")>();
  return {
    ...actual,
    useAction: () => vi.fn(),
    useMutation: () => vi.fn(),
    useQuery: () => null,
  };
});
vi.mock("@workos-inc/authkit-nextjs/components", () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock("@/shared/ui/components/Markdown", () => ({
  Markdown: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import { ChatMessage } from "./AgentChat";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.useSmoothText.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("ChatMessage memoization and smooth-text gating", () => {
  test("skips useSmoothText for settled historical messages and uses it when streaming", () => {
    const settledAssistant = {
      key: "msg-1",
      role: "assistant",
      status: "success",
      text: "Here are the profiles I found.",
      parts: [{ type: "text", text: "Here are the profiles I found." }],
    } as unknown as UIMessage;

    act(() => {
      root.render(<ChatMessage message={settledAssistant} />);
    });

    expect(host.textContent).toContain("Here are the profiles I found.");
    expect(mocks.useSmoothText).not.toHaveBeenCalled();

    const streamingAssistant = {
      key: "msg-2",
      role: "assistant",
      status: "streaming",
      text: "Searching profiles...",
      parts: [{ type: "text", text: "Searching profiles..." }],
    } as unknown as UIMessage;

    act(() => {
      root.render(<ChatMessage key="msg-2" message={streamingAssistant} />);
    });

    expect(host.textContent).toContain("Searching profiles...");
    expect(mocks.useSmoothText).toHaveBeenCalledWith("Searching profiles...", {
      startStreaming: true,
    });
  });

  test("keeps the same message body mounted when status transitions from streaming to success", () => {
    const streamingMessage = {
      key: "msg-live",
      role: "assistant",
      status: "streaming",
      text: "Drafting response...",
      parts: [{ type: "text", text: "Drafting response..." }],
    } as unknown as UIMessage;

    act(() => {
      root.render(<ChatMessage key="msg-live" message={streamingMessage} />);
    });

    const initialNode = host.firstElementChild;
    expect(initialNode).not.toBeNull();

    const completedMessage = {
      key: "msg-live",
      role: "assistant",
      status: "success",
      text: "Drafting response... done.",
      parts: [{ type: "text", text: "Drafting response... done." }],
    } as unknown as UIMessage;

    act(() => {
      root.render(<ChatMessage key="msg-live" message={completedMessage} />);
    });

    expect(host.firstElementChild).toBe(initialNode);
    expect(host.textContent).toContain("Drafting response... done.");
  });
});
