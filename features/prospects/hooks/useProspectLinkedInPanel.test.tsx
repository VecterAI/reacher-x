// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useProspectLinkedInPanel } from "./useProspectLinkedInPanel";

const getPanel = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({
  useAction: () => getPanel,
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
}));
vi.mock("./useOutboundMessageQueue", () => ({
  useOutboundMessageQueue: () => ({
    operations: [],
    enqueue: vi.fn(),
    enqueuePrepared: vi.fn(),
    retry: vi.fn(),
  }),
}));

type Panel = ReturnType<typeof useProspectLinkedInPanel>;
let panel: Panel;
let root: Root;
let visibility: DocumentVisibilityState;

function Harness({ prospectId }: { prospectId: string }) {
  panel = useProspectLinkedInPanel({ prospectId });
  return null;
}

const context = (
  enabled: boolean,
  reasonCode: string,
  warningCode?: string
) => ({
  platform: "linkedin",
  prospect: { prospectId: "prospect-1", displayName: "Prospect" },
  eligibility: { enabled, reasonCode, reasonLabel: reasonCode },
  messages: [],
  ...(warningCode
    ? { warning: { code: warningCode, message: warningCode } }
    : {}),
});

const render = (prospectId = "prospect-1") =>
  act(async () => root.render(<Harness prospectId={prospectId} />));
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const setVisibility = (state: DocumentVisibilityState) =>
  act(async () => {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility
  );
  getPanel.mockReset();
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("recovers in the open panel after eligibility could not be verified", async () => {
  getPanel.mockResolvedValue(context(false, "unknown", "rate_limited"));
  await render();
  expect(panel.data?.eligibility.enabled).toBe(false);
  expect(getPanel).toHaveBeenCalledTimes(1);

  getPanel.mockResolvedValue(context(true, "eligible"));
  await wait(29_999);
  expect(getPanel).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(getPanel).toHaveBeenCalledTimes(2);
  expect(panel.data?.eligibility.enabled).toBe(true);
});

test("does not poll while the tab is hidden and rechecks when it returns", async () => {
  getPanel.mockResolvedValue(context(false, "unknown"));
  await render();
  await setVisibility("hidden");
  await wait(120_000);
  expect(getPanel).toHaveBeenCalledTimes(1);

  await setVisibility("visible");
  expect(getPanel).toHaveBeenCalledTimes(2);
});

test("rechecks a known refusal only when the user returns to the tab", async () => {
  getPanel.mockResolvedValue(context(false, "not_allowed"));
  await render();
  await wait(120_000);
  expect(getPanel).toHaveBeenCalledTimes(1);

  await setVisibility("visible");
  expect(getPanel).toHaveBeenCalledTimes(2);
});

test("does not poll when the user has to reconnect the account", async () => {
  getPanel.mockResolvedValue(context(false, "unknown", "credentials_required"));
  await render();
  await wait(120_000);
  expect(getPanel).toHaveBeenCalledTimes(1);
});

test("ignores a late response from the previous prospect", async () => {
  let finishFirst: (value: unknown) => void = () => {};
  getPanel.mockReturnValueOnce(
    new Promise((resolve) => {
      finishFirst = resolve;
    })
  );
  await render("prospect-1");
  getPanel.mockResolvedValue(context(false, "unknown"));
  await render("prospect-2");
  await act(async () => finishFirst(context(true, "eligible")));

  expect(panel.data?.eligibility.enabled).toBe(false);
});

test("a refresh that joins a failing request does not leak the rejection", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  try {
    getPanel.mockResolvedValueOnce(context(false, "unknown"));
    await render();
    let failRequest: (error: Error) => void = () => {};
    getPanel.mockReturnValueOnce(
      new Promise((_, reject) => {
        failRequest = reject;
      })
    );
    await wait(30_000);
    await setVisibility("visible");
    expect(getPanel).toHaveBeenCalledTimes(2);

    await act(async () => failRequest(new Error("provider unavailable")));
    await wait(1);
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});
