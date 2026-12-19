"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  XAxis,
  YAxis,
} from "recharts";
import { ChartCard } from "@/features/analytics/ui/components/ChartCard";
import {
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
      <ChartCard
        title="Waterfall coverage"
        config={chartConfig}
        chartHeight="h-[240px]"
        action={<ContactKindTabs value={kind} onChange={setKind} />}
      >
        <BarChart
          data={steps}
          margin={{ top: 20, right: 10, bottom: 0, left: 0 }}
          barSize={56}
        >
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="tick"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            fontSize={12}
            interval={0}
          />
          <YAxis
            domain={[0, 40]}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            fontSize={12}
            width={44}
            tickFormatter={(value: number) => `${value}%`}
          />
          <ChartTooltip
            cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }}
            content={
              <ChartTooltipContent
                indicator="dot"
                labelFormatter={(_label, payload) => {
                  const step = payload[0]?.payload as
                    | (typeof steps)[number]
                    | undefined;
                  return step?.chain.join(" → ") ?? "";
                }}
                formatter={(_value, _name, item) => {
                  const step = item.payload as (typeof steps)[number];
                  return (
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <div
                          className="h-2.5 w-2.5 shrink-0 rounded-[2px] border"
                          style={{
                            backgroundColor: "hsl(var(--chart-1))",
                            borderColor: "hsl(var(--chart-1))",
                          }}
                        />
                        <span className="text-muted-foreground">Coverage</span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {step.coverage}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pl-[18px]">
                        <span className="text-muted-foreground">Verified</span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {step.found} / {TOTAL_PEOPLE}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pl-[18px]">
                        <span className="text-muted-foreground">
                          Cash per hit
                        </span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {usd.format(step.cashPerFound)}
                        </span>
                      </div>
                    </div>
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
      </ChartCard>

      <figcaption className="text-muted-foreground mt-3 text-center text-sm leading-5">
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
