"use client";

import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/components/Tabs";
import type { ContactKind } from "@/features/blog/lib/contactEnrichmentBenchmark";

/** Email or phone switch shared by the contact benchmark charts. */
export function ContactKindTabs({
  value,
  onChange,
}: {
  value: ContactKind;
  onChange: (kind: ContactKind) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        if (next === "email" || next === "phone") onChange(next);
      }}
    >
      <TabsList size="sm" aria-label="Contact type">
        <TabsTrigger size="sm" value="email">
          Email
        </TabsTrigger>
        <TabsTrigger size="sm" value="phone">
          Phone
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
