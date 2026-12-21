"use client";
/**
 * SidebarResources Component
 *
 * Renders the resources section of the sidebar with helpful links and guides.
 * Uses collapsible patterns for better organization of content.
 *
 * References:
 * - Component Composition: https://react.dev/learn/passing-props-to-a-component
 * - Semantic HTML: https://developer.mozilla.org/en-US/docs/Learn/Accessibility/HTML
 */

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from "@/shared/ui/components/Sidebar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/shared/ui/components/Collapsible";
import { BookOpen, ChevronRight } from "lucide-react";

export function SidebarResources() {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Resources.</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          <SidebarMenuItem>
            <Collapsible className="group/collapsible [&[data-state=open]>button>svg:last-child]:rotate-90">
              <CollapsibleTrigger asChild>
                <SidebarMenuButton tooltip="Get started">
                  <BookOpen className="text-sidebar-foreground size-4" />
                  <span className="truncate">Get started</span>
                  <ChevronRight className="text-sidebar-foreground ml-auto size-4 transition-transform" />
                </SidebarMenuButton>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <SidebarMenuSub>
                  <SidebarMenuItem>
                    <SidebarMenuButton tooltip="Thread">
                      <span className="truncate">🧵 Thread</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenuSub>
              </CollapsibleContent>
            </Collapsible>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
