// @vitest-environment node
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("next/link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@workos-inc/authkit-nextjs/components", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
}));
vi.mock("@/shared/hooks/useAuth", () => ({
  useAuth: () => ({ workspace: null }),
}));
vi.mock("@/shared/hooks", () => ({
  usePreferredShellQueryArgs: () => ({}),
  useQueryWithStatus: () => ({ data: undefined, isPending: false }),
}));
vi.mock("@/features/webapp/hooks/useNewWorkspaceDraftFlow", () => ({
  useNewWorkspaceDraftFlow: () => ({
    modal: null,
    requestNewWorkspace: vi.fn(),
  }),
}));
vi.mock("./marketing/MarketingNavigation", () => ({
  MarketingNavigation: () => null,
}));
vi.mock("@/shared/ui/components/AnimatedNumber", () => ({
  default: ({ value }: { value: number }) => <span>{value}</span>,
}));

import { GitHubButton } from "./Header";

test("renders formatted count and accessible label when starsCount is positive", () => {
  const html = renderToStaticMarkup(<GitHubButton starsCount={65} />);
  expect(html).toContain('aria-label="View ReacherX on GitHub (65 stars)"');
  expect(html).toContain("<span>65</span>");
});

test("hides count and omits zero label when starsCount is 0", () => {
  const html = renderToStaticMarkup(<GitHubButton starsCount={0} />);
  expect(html).toContain('aria-label="View ReacherX on GitHub"');
  expect(html).not.toContain(">0<");
  expect(html).not.toContain("0 stars");
});
