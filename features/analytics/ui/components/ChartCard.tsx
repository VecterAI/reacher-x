// features/analytics/ui/components/ChartCard.tsx
"use client";

import * as React from "react";
import { ChartContainer, type ChartConfig } from "@/shared/ui/components/chart";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/shared/ui/components/Card";
import { cn } from "@/shared/lib/utils";

// ============================================================================
// Types
// ============================================================================

type ChartChildren = React.ReactElement<{
  className?: string;
  responsive?: boolean;
  style?: React.CSSProperties;
}>;

export interface ChartCardProps {
  title: string;
  config: ChartConfig;
  children: ChartChildren;
  action?: React.ReactNode;
  className?: string;
  chartHeight?: string;
  chartMaxWidth?: string;
  centerChart?: boolean;
}

// ============================================================================
// ChartCard - Unified wrapper for analytics charts
// ============================================================================

export const ChartCard = React.memo(function ChartCard({
  title,
  config,
  children,
  action,
  className,
  chartHeight = "h-[250px]",
  chartMaxWidth,
  centerChart = false,
}: ChartCardProps) {
  return (
    <Card className={cn("shadow-none", className)}>
      <CardHeader
        className={cn(
          "p-4 pb-4",
          action &&
            "flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between"
        )}
      >
        <CardTitle className="text-lg font-medium">{title}</CardTitle>
        {action && (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
            {action}
          </div>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <ChartContainer
          config={config}
          className={cn(
            chartHeight,
            "w-full min-w-0",
            centerChart && "mx-auto",
            chartMaxWidth
          )}
        >
          {children}
        </ChartContainer>
      </CardContent>
    </Card>
  );
});
