"use client";
/**
 * SidebarSearchHeader Component
 *
 * Handles the search functionality in the sidebar header.
 * Adapts its UI based on the sidebar's collapsed/expanded state.
 *
 * References:
 * - Responsive Design Patterns: https://web.dev/responsive-web-design-basics/
 * - Accessibility in React: https://react.dev/reference/react-dom/components/common#accessibility-attributes
 */

import {
  SidebarHeader,
  SidebarInput,
  useSidebar,
} from "@/shared/ui/components/Sidebar";
import { Search } from "lucide-react";

export function SidebarSearchHeader() {
  const { state } = useSidebar();
  const isCollapsed = state === "collapsed";

  // Collapsed view - no search input
  if (isCollapsed) {
    return <SidebarHeader />;
  }

  // Expanded view with search input (placeholder for v4)
  return (
    <SidebarHeader>
      <div className="relative">
        <Search className="text-muted-foreground absolute top-1/2 left-2 size-4 -translate-y-1/2" />
        <SidebarInput
          type="text"
          placeholder="Search..."
          className="h-9 pl-8"
          aria-label="Search"
        />
      </div>
    </SidebarHeader>
  );
}
