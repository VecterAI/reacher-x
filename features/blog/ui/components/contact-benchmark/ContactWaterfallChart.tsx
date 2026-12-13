"use client";

import { useState } from "react";
import { Bar, BarChart, LabelList, XAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/shared/ui/components/chart";
import {
  CREDIT_PROVIDERS,
  TOTAL_PEOPLE,
  getWaterfallSteps,
  listFormat,
  type ContactKind,
} from "@/features/blog/lib/contactEnrichmentBenchmark";
import { ContactKindTabs } from "./ContactKindTabs";

const chartConfig = {
  coverage: { label: "Coverage", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/** Coverage as each extra provider joins the front of the waterfall. */
export function ContactWaterfallChart() {
  const [kind, setKind] = useState<ContactKind>("email");
  const steps = getWaterfallSteps(kind).map((step, index) => ({
    ...step,
    tick: index === 0 ? step.added : `+ ${step.added}`,
  }));
  const first = steps[0];
  const last = steps[steps.length - 1];
  const creditProviders = last.chain.filter((provider) =>
    CREDIT_PROVIDERS.includes(provider)
  );

  return (
    <figure className="not-prose my-8">
      <div className="mb-4">
        <ContactKindTabs value={kind} onChange={setKind} />
      </div>

      <ChartContainer config={chartConfig} className="h-56 min-h-0 w-full">
        <BarChart
          data={steps}
          margin={{ top: 24, right: 0, bottom: 0, left: 0 }}
          barSize={56}
        >
          <XAxis
            dataKey="tick"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            fontSize={13}
            interval={0}
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                hideIndicator
                labelFormatter={(_label, payload) => {
                  const step = payload[0]?.payload as
                    | (typeof steps)[number]
                    | undefined;
                  return step?.chain.join(" → ") ?? "";
                }}
                formatter={(_value, _name, item) => {
                  const step = item.payload as (typeof steps)[number];
                  return (
                    <span className="tabular-nums">
                      {step.found} of {TOTAL_PEOPLE} people,{" "}
                      {usd.format(step.cashPerFound)} each
                    </span>
                  );
                }}
              />
            }
          />
          <Bar dataKey="coverage" fill="var(--color-coverage)" radius={4}>
            <LabelList
              dataKey="coverage"
              position="top"
              formatter={(value: unknown) => `${String(value)}%`}
              className="fill-foreground text-xs tabular-nums"
            />
          </Bar>
        </BarChart>
      </ChartContainer>

      <figcaption className="text-muted-foreground mt-3 text-sm leading-6">
        Share of all {TOTAL_PEOPLE} people with a verified{" "}
        {kind === "email" ? "work email" : "live mobile number"}. Each bar puts
        one more provider in front, and later providers only run when earlier
        ones find nothing. Cash per verified contact drops from{" "}
        {usd.format(first.cashPerFound)} with {first.added} alone to{" "}
        {usd.format(last.cashPerFound)} with all three, not counting{" "}
        {listFormat.format(creditProviders)} credits.
      </figcaption>
    </figure>
  );
}
