"use client";
/**
 * SidebarNavigation Component
 *
 * Renders the main navigation section of the sidebar with four groups:
 * - People: Prospects, Contacts, Archive
 * - Agent: Agent, Agent observability
 * - Insights: Analytics
 * - Accounts: Plans, Usage, Settings (collapsible) → Connected accounts
 *
 * References:
 * - Compound Components: https://kentcdodds.com/blog/compound-components-with-react-hooks
 * - WAI-ARIA Authoring Practices: https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/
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
import {
  Activity,
  Archive,
  BarChart3,
  ChevronRight,
  CircleUserRound,
  CreditCard,
  PieChart,
  Settings,
  Triangle,
  UserCheck,
  UserSquare2,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStore } from "@nanostores/react";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import { $onboardingLock } from "@/shared/stores/onboarding";

export function SidebarNavigation() {
  const pathname = usePathname();
  const locked = useStore($onboardingLock);
  const { pageLabels, routes } = useActiveUseCaseLabels();
  const isAgentRoute = pathname === "/agent" || pathname.startsWith("/agent/");

  return (
    <>
      {/* People Group */}
      <SidebarGroup>
        <SidebarGroupLabel>People</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            {/* Prospects */}
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={pageLabels.entities}
                isActive={pathname === "/"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <UserSquare2 className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.entities}</span>
                  </>
                ) : (
                  <Link href="/">
                    <UserSquare2 className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.entities}</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>

            {/* Converts */}
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={pageLabels.converts}
                isActive={pathname === routes.successHref}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <UserCheck className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.converts}</span>
                  </>
                ) : (
                  <Link href={routes.successHref}>
                    <UserCheck className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.converts}</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>

            {/* Archives */}
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={pageLabels.archives}
                isActive={pathname === "/archives"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <Archive className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.archives}</span>
                  </>
                ) : (
                  <Link href="/archives">
                    <Archive className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.archives}</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>

      {/* Agent Group */}
      <SidebarGroup>
        <SidebarGroupLabel>Agent</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Agent"
                isActive={isAgentRoute}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <Triangle className="text-sidebar-foreground size-4" />
                    <span className="truncate">Agent</span>
                  </>
                ) : (
                  <Link href="/agent">
                    <Triangle className="text-sidebar-foreground size-4" />
                    <span className="truncate">Agent</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Agent observability"
                isActive={pathname === "/agent-ops"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <Activity className="text-sidebar-foreground size-4" />
                    <span className="truncate">Agent observability</span>
                  </>
                ) : (
                  <Link href="/agent-ops">
                    <Activity className="text-sidebar-foreground size-4" />
                    <span className="truncate">Agent observability</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>

      {/* Insights Group */}
      <SidebarGroup>
        <SidebarGroupLabel>Insights</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={pageLabels.analytics}
                isActive={pathname === "/analytics"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <BarChart3 className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.analytics}</span>
                  </>
                ) : (
                  <Link href="/analytics">
                    <BarChart3 className="text-sidebar-foreground size-4" />
                    <span className="truncate">{pageLabels.analytics}</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>

      {/* Accounts Group */}
      <SidebarGroup>
        <SidebarGroupLabel>Accounts</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Plans"
                isActive={pathname === "/plans"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <CreditCard className="text-sidebar-foreground size-4" />
                    <span className="truncate">Plans</span>
                  </>
                ) : (
                  <Link href="/plans">
                    <CreditCard className="text-sidebar-foreground size-4" />
                    <span className="truncate">Plans</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Usage"
                isActive={pathname === "/usage"}
                disabled={locked}
                asChild={!locked}
              >
                {locked ? (
                  <>
                    <PieChart className="text-sidebar-foreground size-4" />
                    <span className="truncate">Usage</span>
                  </>
                ) : (
                  <Link href="/usage">
                    <PieChart className="text-sidebar-foreground size-4" />
                    <span className="truncate">Usage</span>
                  </Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
            {/* Settings with sub-menu */}
            <SidebarMenuItem>
              <Collapsible
                defaultOpen={pathname.startsWith("/settings")}
                className="group/collapsible [&[data-state=open]>button>svg:last-child]:rotate-90"
              >
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton tooltip="Settings" disabled={locked}>
                    <Settings className="text-sidebar-foreground size-4" />
                    <span className="truncate">Settings</span>
                    <ChevronRight className="text-sidebar-foreground ml-auto size-4 transition-transform" />
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <SidebarMenuSub>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        tooltip="Connected accounts"
                        isActive={pathname === "/settings/connected-accounts"}
                        disabled={locked}
                        asChild={!locked}
                      >
                        {locked ? (
                          <>
                            <CircleUserRound className="text-sidebar-foreground size-4" />
                            <span className="truncate">Connected accounts</span>
                          </>
                        ) : (
                          <Link href="/settings/connected-accounts">
                            <CircleUserRound className="text-sidebar-foreground size-4" />
                            <span className="truncate">Connected accounts</span>
                          </Link>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenuSub>
                </CollapsibleContent>
              </Collapsible>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    </>
  );
}
