"use client";

import Link from "next/link";
import { Crown } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { SourceLegend, SourceTable, percent } from "@/components/source-table";
import {
  computeMemberSources,
  computeMemberTemperatures,
  sourceKey,
  temperatureKey,
  type MemberSource,
} from "@/lib/member-sources";
import type { CooBucket, CooFunnelStats, CooStatsRow } from "@/lib/marketing-stats";

interface Member {
  id: string;
  name: string;
  stats: CooFunnelStats;
  rows: Record<CooBucket, CooStatsRow[]>;
}

// Narrows a member's bucket to one source or temperature row of their card.
export interface MemberFilter {
  label: string;
  matches: (row: CooStatsRow) => boolean;
}

const TEMPERATURE_DOT: Record<string, string> = {
  HOT: "bg-destructive",
  WARM: "bg-warning",
  COLD: "bg-primary",
};

export function MemberConversion({
  staff,
  rangeQuery,
  onSelect,
}: {
  staff: Member[];
  rangeQuery: string;
  onSelect: (memberName: string, bucket: CooBucket, filter: MemberFilter) => void;
}) {
  const rate = (m: Member) => m.stats.admissionCompleted / Math.max(1, m.stats.enquiries);
  const active = staff
    .filter((m) => m.stats.enquiries > 0)
    // Equal rates fall back to who handled more enquiries.
    .sort((a, b) => rate(b) - rate(a) || b.stats.enquiries - a.stats.enquiries);
  const idle = staff.filter((m) => m.stats.enquiries === 0);
  const topRate = Math.max(0, ...active.map(rate));
  const href = (m: Member) => `/admin/team/${m.id}${rangeQuery ? `?${rangeQuery}` : ""}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Conversion rate by team member</CardTitle>
        <CardDescription>
          Admission completed ÷ total enquiries handled, with each person&apos;s own leads by source and by lead temperature,
          for the selected range. Click a number to see the students behind it.
        </CardDescription>
        {active.length > 0 && <SourceLegend convertedLabel="Admitted" whose="that person's" />}
      </CardHeader>
      <CardContent className="space-y-4">
        {staff.length === 0 && <p className="text-sm text-muted-foreground">No marketing staff yet.</p>}
        {staff.length > 0 && active.length === 0 && (
          <p className="text-sm text-muted-foreground">No enquiries yet for this range.</p>
        )}
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {active.map((m) => {
            const { enquiries, admissionCompleted } = m.stats;
            const isTop = topRate > 0 && rate(m) === topRate;
            const select = (kind: "leads" | "admitted", filter: MemberFilter) =>
              onSelect(m.name, kind === "leads" ? "enquiries" : "admissionCompleted", filter);
            return (
              <section key={m.id} aria-label={m.name} className="min-w-0 rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isTop && (
                      <Crown className="size-4 shrink-0 fill-amber-400 text-amber-500" aria-label="Top performer" />
                    )}
                    <Link href={href(m)} className="truncate font-semibold underline-offset-2 hover:underline">
                      {m.name}
                    </Link>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-xl font-semibold leading-tight">{percent(admissionCompleted, enquiries)}</div>
                    <div className="text-xs text-muted-foreground">
                      {admissionCompleted} of {enquiries} admitted
                    </div>
                  </div>
                </div>

                <div className="mt-3 space-y-4">
                  <SourceTable
                    sources={computeMemberSources(m.rows.enquiries, m.rows.admissionCompleted)}
                    convertedLabel="Admitted"
                    owner={m.name}
                    onSelect={(kind, s) =>
                      select(kind, { label: s.label, matches: (r) => sourceKey(r.lead_source) === s.source })
                    }
                  />
                  <SourceTable
                    sources={computeMemberTemperatures(m.rows.enquiries, m.rows.admissionCompleted)}
                    heading="Temperature"
                    renderIcon={(t: MemberSource) => (
                      <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
                        <span className={`size-2.5 rounded-full ${TEMPERATURE_DOT[t.source] ?? "bg-border"}`} />
                      </span>
                    )}
                    convertedLabel="Admitted"
                    owner={m.name}
                    onSelect={(kind, t) =>
                      select(kind, { label: t.label, matches: (r) => temperatureKey(r) === t.source })
                    }
                  />
                </div>
              </section>
            );
          })}
        </div>
        {active.length > 0 && idle.length > 0 && (
          <p className="text-sm text-muted-foreground">
            No enquiries in this range: {idle.map((m) => m.name).join(", ")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
