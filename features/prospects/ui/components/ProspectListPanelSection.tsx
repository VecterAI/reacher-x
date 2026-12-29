import type { ReactNode } from "react";

import { Separator } from "@/shared/ui/components/Separator";

/** A titled block in the filter, sort and export panels. */
export function ProspectListPanelSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <section className="space-y-3 px-4 text-left">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-muted-foreground mt-1.5 text-xs">↳ {description}</p>
      </div>
      {children}
    </section>
  );
}

export function ProspectListPanelDivider() {
  return <Separator className="my-4" />;
}
