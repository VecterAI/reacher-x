"use client";

import { useState } from "react";
import { Bar, BarChart, LabelList, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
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
  rate: { label: "Verified", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

const ROW_HEIGHT = 40;

/** Verified hit rate per provider, switchable by contact type and group of people. */
export function ContactHitRateChart() {
  const [kind, setKind] = useState<ContactKind>("email");
  const [group, setGroup] = useState<PeopleGroup>("all");
  const { rates, missing } = getProviderRates(kind, group);
  const contact = kind === "email" ? "work email" : "live mobile number";

  return (
    <figure className="not-prose my-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <ContactKindTabs value={kind} onChange={setKind} />
        <Select
          value={group}
          onValueChange={(value) => {
            const match = PEOPLE_GROUPS.find((item) => item.id === value);
            if (match) setGroup(match.id);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-48"
            aria-label="Group of people"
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
      </div>

      <ChartContainer
        config={chartConfig}
        className="min-h-0 w-full"
        style={{ height: rates.length * ROW_HEIGHT }}
      >
        <BarChart
          data={rates}
          layout="vertical"
          margin={{ top: 0, right: 40, bottom: 0, left: 0 }}
          barSize={20}
        >
          <XAxis type="number" domain={[0, 100]} hide />
          <YAxis
            type="category"
            dataKey="provider"
            tickLine={false}
            axisLine={false}
            width={88}
            fontSize={13}
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                hideIndicator
                formatter={(_value, _name, item) => {
                  const row = item.payload as (typeof rates)[number];
                  return (
                    <span className="tabular-nums">
                      {row.found} of {row.eligible} people
                    </span>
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
      </ChartContainer>

      <figcaption className="text-muted-foreground mt-3 text-sm leading-6">
        Share of people with a verified {contact}, out of the people each
        provider could look up.
        {missing.length > 0 &&
          ` ${listFormat.format(missing)} ${missing.length === 1 ? "isn't" : "aren't"} shown because ${missing.length === 1 ? "it" : "they"} can't look up this group or weren't tested on it.`}
      </figcaption>
    </figure>
  );
}
