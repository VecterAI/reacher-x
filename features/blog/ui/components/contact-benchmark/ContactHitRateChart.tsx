"use client";

import { useState } from "react";
import { Bar, BarChart, LabelList, XAxis, YAxis } from "recharts";
import { ChartCard } from "@/features/analytics/ui/components/ChartCard";
import {
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/shared/ui/components/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/components/Select";
import {
  PEOPLE_GROUPS,
  getProviderRates,
  listFormat,
  type ContactKind,
  type PeopleGroup,
} from "@/features/blog/lib/contactEnrichmentBenchmark";
import { ContactKindTabs } from "./ContactKindTabs";

const chartConfig = {
  rate: { label: "Hit rate", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

function getChartHeightClass(rowCount: number) {
  if (rowCount <= 2) return "h-[130px] min-h-0";
  if (rowCount <= 4) return "h-[200px] min-h-0";
  return "h-[260px]";
}

/** Verified hit rate per provider, switchable by contact type and group of people. */
export function ContactHitRateChart() {
  const [kind, setKind] = useState<ContactKind>("email");
  const [group, setGroup] = useState<PeopleGroup>("all");
  const { rates, missing } = getProviderRates(kind, group);
  const contact = kind === "email" ? "work email" : "live mobile number";

  return (
    <figure className="not-prose my-8">
      <ChartCard
        title="Verified hit rate by provider"
        config={chartConfig}
        chartHeight={getChartHeightClass(rates.length)}
        action={
          <>
            <ContactKindTabs value={kind} onChange={setKind} />
            <Select
              value={group}
              onValueChange={(value) => {
                const match = PEOPLE_GROUPS.find((item) => item.id === value);
                if (match) setGroup(match.id);
              }}
            >
              <SelectTrigger
                size="xs"
                className="w-auto max-w-full"
                aria-label="Filter by source"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PEOPLE_GROUPS.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
      >
        <BarChart
          data={rates}
          layout="vertical"
          margin={{ top: 10, right: 36, bottom: 0, left: 10 }}
        >
          <XAxis
            type="number"
            domain={[0, 100]}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            fontSize={12}
            tickFormatter={(value: number) => `${value}%`}
          />
          <YAxis
            type="category"
            dataKey="provider"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            width={80}
            fontSize={12}
          />
          <ChartTooltip
            cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }}
            content={
              <ChartTooltipContent
                indicator="dot"
                labelFormatter={(_, payload) => {
                  const row = payload[0]?.payload as
                    | (typeof rates)[number]
                    | undefined;
                  return row?.provider ?? "";
                }}
                formatter={(_value, _name, item) => {
                  const row = item.payload as (typeof rates)[number];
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
                        <span className="text-muted-foreground">Hit rate</span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {row.rate}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pl-[18px]">
                        <span className="text-muted-foreground">Verified</span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {row.found} / {row.eligible}
                        </span>
                      </div>
                    </div>
                  );
                }}
              />
            }
          />
          <Bar
            dataKey="rate"
            fill="var(--color-rate)"
            radius={4}
            minPointSize={2}
          >
            <LabelList
              dataKey="rate"
              position="right"
              formatter={(value: unknown) => `${String(value)}%`}
              className="fill-foreground text-xs tabular-nums"
            />
          </Bar>
        </BarChart>
      </ChartCard>

      <figcaption className="text-muted-foreground mt-3 text-center text-sm leading-5">
        Share of people with a verified {contact}, out of the people each
        provider could look up.
        {missing.length > 0 &&
          ` ${listFormat.format(missing)} ${missing.length === 1 ? "isn't" : "aren't"} shown because ${missing.length === 1 ? "it" : "they"} can't look up this group or weren't tested on it.`}
      </figcaption>
    </figure>
  );
}
