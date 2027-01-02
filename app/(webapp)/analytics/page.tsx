// app/(webapp)/analytics/page.tsx
"use client";

import {
  PageLayout,
  PageHeader,
  PageContent,
} from "@/features/webapp/ui/components";
import { AnalyticsDashboard } from "@/features/analytics/ui/AnalyticsDashboard";
import { useActiveUseCaseLabels } from "@/shared/hooks";

export default function AnalyticsPage() {
  const { pageLabels } = useActiveUseCaseLabels();

  return (
    <PageLayout className="flex max-w-none flex-col overflow-hidden border-none">
      <PageHeader title={pageLabels.analytics} />
      <PageContent className="min-h-0 flex-1 scrollbar-thin overflow-y-auto p-4">
        <AnalyticsDashboard />
      </PageContent>
    </PageLayout>
  );
}
