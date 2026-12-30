import { Suspense } from "react";
import Link from "next/link";
import Form from "next/form";
import { ChevronLeft, ChevronRight, FileDown } from "lucide-react";
import { getSessionUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { cn, formatDate, formatInZone } from "@/lib/utils";
import { HISTORY_PERIODS, type HistoryPeriod, type PeriodRange } from "@/lib/history-period";
import { loadTeacherHistory, studentNameOf } from "@/lib/teacher-history";
import { AssessmentOutcomeChart } from "@/components/teacher/assessment-outcome-chart";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { outcomeLabel, outcomeTone } from "@/lib/types";

type HistorySearchParams = Promise<{ period?: string; date?: string }>;

export default async function TeacherHistoryPage({ searchParams }: { searchParams: HistorySearchParams }) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Assessment history</h1>
        <p className="text-muted-foreground">
          Every assessment you&apos;ve conducted, with the full student record and your pass/fail rate.
        </p>
      </div>

      <Suspense fallback={<HistoryBodySkeleton />}>
        <HistoryBody searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function HistoryBodySkeleton() {
  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="pt-6">
          <div className="h-32 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-2 pt-6">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 w-full animate-pulse rounded bg-muted" />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function historyHref(period: HistoryPeriod, date?: string, base = "/teacher/history"): string {
  const params = new URLSearchParams();
  if (period !== "all") params.set("period", period);
  if (period !== "all" && date) params.set("date", date);
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ""}`;
}

const PERIOD_WORD: Record<Exclude<HistoryPeriod, "all">, { unit: string; current: string }> = {
  day: { unit: "day", current: "Today" },
  week: { unit: "week", current: "This week" },
  month: { unit: "month", current: "This month" },
};

// All time / Day / Week / Month, then ‹ label › arrows and a date picker to
// jump to any day, week or month. Everything lives in the URL
// (?period=week&date=2026-11-23), so a filtered view can be bookmarked.
function HistoryFilter({ period, range, today }: { period: HistoryPeriod; range: PeriodRange | null; today: string }) {
  const arrow = cn(buttonVariants({ variant: "outline", size: "sm" }), "px-2.5");
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2">
          {HISTORY_PERIODS.map((p) => (
            <Link
              key={p.value}
              href={historyHref(p.value, range?.anchor)}
              aria-current={p.value === period ? "page" : undefined}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                p.value === period
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-secondary-foreground hover:bg-secondary/70",
              )}
            >
              {p.label}
            </Link>
          ))}
        </div>

        {range && (
          <div className="flex flex-wrap items-center gap-2">
            <Link href={historyHref(range.period, range.prev)} className={arrow} aria-label={`Previous ${PERIOD_WORD[range.period].unit}`}>
              <ChevronLeft />
            </Link>
            <span className="min-w-40 text-center text-sm font-medium tabular-nums">{range.label}</span>
            {range.next ? (
              <Link href={historyHref(range.period, range.next)} className={arrow} aria-label={`Next ${PERIOD_WORD[range.period].unit}`}>
                <ChevronRight />
              </Link>
            ) : (
              <span className={cn(arrow, "pointer-events-none opacity-40")} aria-hidden>
                <ChevronRight />
              </span>
            )}
            <Form key={`${range.period}-${range.anchor}`} action="/teacher/history" className="flex items-center gap-2">
              <input type="hidden" name="period" value={range.period} />
              <Input
                type={range.period === "month" ? "month" : "date"}
                name="date"
                defaultValue={range.period === "month" ? range.anchor.slice(0, 7) : range.anchor}
                max={range.period === "month" ? today.slice(0, 7) : today}
                aria-label={`Pick a ${PERIOD_WORD[range.period].unit}`}
                className="h-9 w-auto"
              />
              <Button type="submit" variant="outline" size="sm">
                Show
              </Button>
            </Form>
            {!range.isCurrent && (
              <Link href={historyHref(range.period, today)} className="text-sm font-medium text-primary hover:underline">
                {PERIOD_WORD[range.period].current}
              </Link>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

async function HistoryBody({ searchParams }: { searchParams: HistorySearchParams }) {
  const session = await getSessionUser();
  const teacherId = session!.profile!.id;
  const schoolTz = config.school.timezone;
  const schoolLabel = config.school.timezoneLabel;

  const { period, range, today, results } = await loadTeacherHistory(teacherId, await searchParams);

  const passCount = results.filter((r) => r.outcome === "PASS").length;
  const failCount = results.filter((r) => r.outcome === "FAIL").length;
  const holdCount = results.filter((r) => r.outcome === "HOLD").length;

  return (
    <>
      <HistoryFilter period={period} range={range} today={today} />

      <Card>
        <CardHeader>
          <CardTitle>Your eligibility record</CardTitle>
          <CardDescription>{range ? range.label : "All time"}</CardDescription>
        </CardHeader>
        <CardContent>
          <AssessmentOutcomeChart pass={passCount} fail={failCount} hold={holdCount} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Conducted assessments ({results.length})</CardTitle>
              <CardDescription>{range ? `${range.label} · most recent first.` : "Most recent first."}</CardDescription>
            </div>
            {/* A plain link, not <Link>: it's a file download, not a page. */}
            <a
              href={historyHref(period, range?.anchor, "/api/teacher/history/pdf")}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <FileDown className="size-4" />
              Download PDF
            </a>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {results.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {range ? `No assessments in ${range.label}.` : "No past assessments."}
            </p>
          ) : (
            results.map((r) => (
              <div key={r.id} className="space-y-3 rounded-md border border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-base font-semibold">
                      {studentNameOf(r)}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>Grade {r.applications?.grade_applying ?? "—"}</span>
                      {r.applications?.students?.dob && (
                        <span>DOB {formatDate(r.applications.students.dob)}</span>
                      )}
                      {r.assessment_slots?.starts_at && (
                        <span>
                          Assessed {formatInZone(r.assessment_slots.starts_at, schoolTz)} {schoolLabel}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                      <span className="text-muted-foreground">
                        Parent:{" "}
                        <span className="font-medium text-foreground">
                          {r.applications?.parents?.full_name ?? "—"}
                        </span>
                      </span>
                      {r.applications?.parents?.phone && (
                        <a
                          href={`tel:${r.applications.parents.phone}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {r.applications.parents.phone}
                        </a>
                      )}
                      {r.applications?.parents?.email && (
                        <a
                          href={`mailto:${r.applications.parents.email}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {r.applications.parents.email}
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {r.replaced && <Badge tone="neutral">Earlier assessment</Badge>}
                    <Badge tone={outcomeTone(r.outcome)}>{outcomeLabel(r.outcome)}</Badge>
                  </div>
                </div>

                {r.subjects && r.subjects.length > 0 && (
                  <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border/60 pt-3 text-sm">
                    {r.subjects.map((sub) => (
                      <span key={sub.subject}>
                        <span className="text-muted-foreground">{sub.subject}:</span>{" "}
                        <span className="font-medium tabular-nums">
                          {sub.score != null ? `${sub.score}/${sub.maxScore ?? 100}` : "—"}
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {r.remarks && (
                  <p className="border-t border-border/60 pt-3 text-sm text-muted-foreground">
                    {r.remarks}
                  </p>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </>
  );
}
