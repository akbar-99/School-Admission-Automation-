import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { config } from "@/lib/config";
import { zonedYMD } from "@/lib/utils";
import { inPeriod, parsePeriod, periodRange, type HistoryPeriod, type PeriodRange } from "@/lib/history-period";
import type { AssessmentOutcome, SubjectResult } from "@/lib/types";

// One teacher's conducted assessments for the chosen day / week / month —
// shared by the Assessment history page and its PDF download, so both
// always show exactly the same set.

export interface TeacherHistoryRow {
  id: string;
  outcome: AssessmentOutcome;
  remarks: string | null;
  subjects: SubjectResult[] | null;
  created_at: string;
  replaced?: boolean; // the child was assessed again after this
  assessment_slots: { starts_at: string } | null;
  applications: {
    grade_applying: string | null;
    lead_student_name: string | null;
    students: { full_name: string; dob: string | null } | null;
    parents: { full_name: string; phone: string; email: string | null } | null;
  } | null;
}

export function ymdInZone(date: Date, timeZone: string): string {
  const { y, m, d } = zonedYMD(date, timeZone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// When the assessment took place: its slot's start, or when the result was
// recorded if the slot is no longer linked.
export function assessedAt(r: TeacherHistoryRow): string {
  return r.assessment_slots?.starts_at ?? r.created_at;
}

export function studentNameOf(r: TeacherHistoryRow): string {
  return r.applications?.students?.full_name ?? r.applications?.lead_student_name ?? "Applicant";
}

export async function loadTeacherHistory(
  teacherId: string,
  params: { period?: string; date?: string },
): Promise<{ period: HistoryPeriod; range: PeriodRange | null; today: string; results: TeacherHistoryRow[] }> {
  const timeZone = config.school.timezone;
  const period = parsePeriod(params.period);
  const today = ymdInZone(new Date(), timeZone);
  const range = periodRange(period, params.date, today);

  // The authoritative record of every assessment this teacher has conducted
  // — not inferred from the applicant's current downstream status, which can
  // move for reasons unrelated to the assessment result.
  // Assessments later replaced by a retest or class change are in
  // past_assessments (0091); the teacher still conducted them.
  const admin = createSupabaseAdminClient();
  const columns =
    "id, outcome, remarks, subjects, created_at, assessment_slots(starts_at), applications(grade_applying, lead_student_name, students(full_name, dob), parents(full_name, phone, email))";
  const [current, past] = await Promise.all([
    admin.from("assessment_results").select(columns).eq("teacher_id", teacherId),
    admin.from("past_assessments").select(`grade, ${columns}`).eq("teacher_id", teacherId),
  ]);
  if (past.error) console.error("[teacher-history] past assessments couldn't be read:", past.error.message);
  const pastRows = ((past.data ?? []) as unknown as (TeacherHistoryRow & { grade: string | null })[]).map((r) => ({
    ...r,
    replaced: true,
    // The class it was for: a class change moves the applicant to another.
    applications: r.applications && { ...r.applications, grade_applying: r.grade ?? r.applications.grade_applying },
  }));
  const results = [...((current.data ?? []) as unknown as TeacherHistoryRow[]), ...pastRows]
    .filter((r) => inPeriod(ymdInZone(new Date(assessedAt(r)), timeZone), range))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { period, range, today, results };
}
