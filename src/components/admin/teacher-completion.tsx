"use client";

import Link from "next/link";
import { Crown } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { computeTeacherClasses, type TeacherClass } from "@/lib/teacher-classes";
import type { TeacherBucket, TeacherFunnelStats, TeacherSlotRow } from "@/lib/teacher-stats";

interface Teacher {
  id: string;
  name: string;
  stats: TeacherFunnelStats;
  slots: Record<TeacherBucket, TeacherSlotRow[]>;
}

const ELIGIBLE = "bg-primary";
const NOT_ELIGIBLE = "bg-warning";
const ON_HOLD = "bg-amber-300";
const NO_RESULT = "bg-primary/20";

function percent(part: number, whole: number): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";
}

function ResultBar({ row }: { row: TeacherClass }) {
  // A reassigned booking can leave more results than bookings; never overflow.
  const waiting = Math.max(0, row.booked - row.eligible - row.notEligible - row.onHold);
  const parts = [
    { count: row.eligible, color: ELIGIBLE },
    { count: row.notEligible, color: NOT_ELIGIBLE },
    { count: row.onHold, color: ON_HOLD },
    { count: waiting, color: NO_RESULT },
  ].filter((p) => p.count > 0);
  return (
    <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded" aria-hidden>
      {parts.map((p) => (
        <div key={p.color} className={p.color} style={{ flexGrow: p.count, flexBasis: 0 }} />
      ))}
    </div>
  );
}

export function TeacherCompletion({
  teachers,
  rangeQuery,
  onSelect,
}: {
  teachers: Teacher[];
  rangeQuery: string;
  onSelect: (teacherName: string, bucket: TeacherBucket, className: string) => void;
}) {
  const rate = (t: Teacher) => t.stats.completed / Math.max(1, t.stats.booked);
  const hasWork = (t: Teacher) => t.stats.booked > 0 || t.stats.completed > 0;
  const active = teachers
    .filter(hasWork)
    // Many teachers sit at 100%, so equal rates fall back to who completed more.
    .sort((a, b) => rate(b) - rate(a) || b.stats.completed - a.stats.completed || b.stats.booked - a.stats.booked);
  const idle = teachers.filter((t) => !hasWork(t));
  // Crown the best rate, and among those tied on it, whoever completed most.
  const top = active[0];
  const isTopTeacher = (t: Teacher) =>
    top.stats.completed > 0 && rate(t) === rate(top) && t.stats.completed === top.stats.completed;

  const count = (t: Teacher, bucket: TeacherBucket, className: string, value: number, label: string) =>
    value > 0 ? (
      <button
        type="button"
        className="-mr-1.5 rounded-md px-1.5 py-0.5 font-medium tabular-nums underline-offset-2 hover:bg-secondary hover:underline"
        aria-label={`${value} ${label} in ${className} for ${t.name}`}
        onClick={() => onSelect(t.name, bucket, className)}
      >
        {value}
      </button>
    ) : (
      <span className="tabular-nums text-muted-foreground">0</span>
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Completion rate by teacher</CardTitle>
        <CardDescription>
          Completed ÷ booked, with each teacher&apos;s own assessments and results by class, for the selected
          range. Click a number to see the students behind it.
        </CardDescription>
        {active.length > 0 && (
          <div className="hidden flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground sm:flex">
            {[
              [ELIGIBLE, "Eligible"],
              [NOT_ELIGIBLE, "Not eligible"],
              [ON_HOLD, "On hold"],
              [NO_RESULT, "No result yet"],
            ].map(([color, label]) => (
              <span key={label} className="inline-flex items-center gap-1.5">
                <span className={`size-2.5 rounded-sm ${color}`} /> {label}
              </span>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {teachers.length === 0 && <p className="text-sm text-muted-foreground">No assessment teachers yet.</p>}
        {teachers.length > 0 && active.length === 0 && (
          <p className="text-sm text-muted-foreground">No booked assessments for this range.</p>
        )}
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {active.map((t) => {
            const isTop = isTopTeacher(t);
            return (
              <section key={t.id} aria-label={t.name} className="min-w-0 rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {isTop && (
                        <Crown className="size-4 shrink-0 fill-amber-400 text-amber-500" aria-label="Top performer" />
                      )}
                      <Link
                        href={`/admin/teachers/${t.id}${rangeQuery ? `?${rangeQuery}` : ""}`}
                        className="truncate font-semibold underline-offset-2 hover:underline"
                      >
                        {t.name}
                      </Link>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {percent(t.stats.eligible, t.stats.completed)} of results eligible
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-xl font-semibold leading-tight">
                      {percent(t.stats.completed, t.stats.booked)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t.stats.completed} of {t.stats.booked} done
                    </div>
                  </div>
                </div>

                <div className="-mx-1.5 mt-3 overflow-x-auto px-1.5">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs text-muted-foreground">
                        <th className="w-28 py-1.5 text-left font-medium">Class</th>
                        <th className="hidden py-1.5 text-left font-medium sm:table-cell">Results</th>
                        <th className="w-18 py-1.5 text-right font-medium">Booked</th>
                        <th className="w-18 py-1.5 text-right font-medium">Eligible</th>
                        <th className="w-24 py-1.5 text-right font-medium">Not eligible</th>
                        <th className="w-18 py-1.5 text-right font-medium">On hold</th>
                      </tr>
                    </thead>
                    <tbody>
                      {computeTeacherClasses(t.slots).map((c) => (
                        <tr key={c.className} className="hover:bg-muted/40">
                          <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                            {c.className}
                          </th>
                          <td className="hidden py-1.5 sm:table-cell">
                            <ResultBar row={c} />
                          </td>
                          <td className="py-1.5 text-right">{count(t, "booked", c.className, c.booked, "booked")}</td>
                          <td className="py-1.5 text-right">
                            {count(t, "eligible", c.className, c.eligible, "eligible")}
                          </td>
                          <td className="py-1.5 text-right">
                            {count(t, "notEligible", c.className, c.notEligible, "not eligible")}
                          </td>
                          <td className="py-1.5 text-right">{count(t, "onHold", c.className, c.onHold, "on hold")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
        {active.length > 0 && idle.length > 0 && (
          <p className="text-sm text-muted-foreground">
            No booked assessments in this range: {idle.map((t) => t.name).join(", ")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
