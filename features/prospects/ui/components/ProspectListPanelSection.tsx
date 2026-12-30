import type { ReactNode } from "react";

import { Separator } from "@/shared/ui/components/Separator";

/** A titled block in the filter, sort and export panels. */
export function ProspectListPanelSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="space-y-3 px-4 text-left">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-muted-foreground mt-1.5 text-xs">
            ↳ {description}
          </p>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function ProspectListPanelDivider() {
  return <Separator className="my-4" />;
}
