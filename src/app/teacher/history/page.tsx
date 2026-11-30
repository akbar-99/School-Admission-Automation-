import { Suspense } from "react";
import Link from "next/link";
import Form from "next/form";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getSessionUser } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { config } from "@/lib/config";
import { cn, formatDate, formatInZone, zonedYMD } from "@/lib/utils";
import {
  HISTORY_PERIODS,
  inPeriod,
  parsePeriod,
  periodRange,
  type HistoryPeriod,
  type PeriodRange,
} from "@/lib/history-period";
import { AssessmentOutcomeChart } from "@/components/teacher/assessment-outcome-chart";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { outcomeLabel, type SubjectResult } from "@/lib/types";

type HistorySearchParams = Promise<{ period?: string; date?: string }>;

interface ResultRow {
  id: string;
  outcome: "PASS" | "FAIL";
  remarks: string | null;
  subjects: SubjectResult[] | null;
  created_at: string;
  assessment_slots: { starts_at: string } | null;
  applications: {
    grade_applying: string | null;
    lead_student_name: string | null;
    students: { full_name: string; dob: string | null } | null;
    parents: { full_name: string; phone: string; email: string | null } | null;
  } | null;
}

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

function ymdString(date: Date, timeZone: string): string {
  const { y, m, d } = zonedYMD(date, timeZone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function historyHref(period: HistoryPeriod, date?: string): string {
  const params = new URLSearchParams();
  if (period !== "all") params.set("period", period);
  if (period !== "all" && date) params.set("date", date);
  const qs = params.toString();
  return `/teacher/history${qs ? `?${qs}` : ""}`;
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
  const admin = createSupabaseAdminClient();
  const schoolTz = config.school.timezone;
  const schoolLabel = config.school.timezoneLabel;

  const sp = await searchParams;
  const period = parsePeriod(sp.period);
  const today = ymdString(new Date(), schoolTz);
  const range = periodRange(period, sp.date, today);

  // The authoritative record of every assessment this teacher has conducted
  // — not inferred from the applicant's current downstream status, which can
  // move for reasons unrelated to the assessment result.
  const { data } = await admin
    .from("assessment_results")
    .select(
      "id, outcome, remarks, subjects, created_at, assessment_slots(starts_at), applications(grade_applying, lead_student_name, students(full_name, dob), parents(full_name, phone, email))",
    )
    .eq("teacher_id", teacherId)
    .order("created_at", { ascending: false });
  const allResults = (data ?? []) as unknown as ResultRow[];
  // Filtered by the day the assessment took place (school time), falling
  // back to when the result was recorded if its slot is no longer linked.
  const results = allResults.filter((r) =>
    inPeriod(ymdString(new Date(r.assessment_slots?.starts_at ?? r.created_at), schoolTz), range),
  );

  const passCount = results.filter((r) => r.outcome === "PASS").length;
  const failCount = results.filter((r) => r.outcome === "FAIL").length;

  return (
    <>
      <HistoryFilter period={period} range={range} today={today} />

      <Card>
        <CardHeader>
          <CardTitle>Your eligibility record</CardTitle>
          <CardDescription>{range ? range.label : "All time"}</CardDescription>
        </CardHeader>
        <CardContent>
          <AssessmentOutcomeChart pass={passCount} fail={failCount} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Conducted assessments ({results.length})</CardTitle>
          <CardDescription>{range ? `${range.label} · most recent first.` : "Most recent first."}</CardDescription>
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
                      {r.applications?.students?.full_name ?? r.applications?.lead_student_name ?? "Applicant"}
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
                  <Badge tone={r.outcome === "PASS" ? "success" : "danger"}>{outcomeLabel(r.outcome)}</Badge>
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
