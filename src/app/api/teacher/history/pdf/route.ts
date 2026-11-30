import { requireRole } from "@/lib/auth";
import { config } from "@/lib/config";
import { getSettings } from "@/lib/settings";
import { fetchSchoolLogo } from "@/lib/school-logo";
import { summarizeAssessments } from "@/lib/assessment-stats";
import { assessedAt, loadTeacherHistory, studentNameOf } from "@/lib/teacher-history";
import { generateTeacherHistoryPdf } from "@/lib/teacher-history-pdf";

export const dynamic = "force-dynamic";

// The teacher's own Assessment history as a PDF, for the same day / week /
// month the page is showing (?period=week&date=2026-11-23). The teacher is
// always the logged-in one — never taken from the request.
export async function GET(request: Request) {
  const { profile } = await requireRole(["teacher"]);
  const url = new URL(request.url);
  const timeZone = config.school.timezone;
  const timezoneLabel = config.school.timezoneLabel;

  const [{ range, results }, settings, logo] = await Promise.all([
    loadTeacherHistory(profile.id, {
      period: url.searchParams.get("period") ?? undefined,
      date: url.searchParams.get("date") ?? undefined,
    }),
    getSettings(),
    fetchSchoolLogo(),
  ]);

  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone });
  const generated = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone });
  const teacherName = profile.full_name?.trim() || profile.email || "Teacher";

  const pdf = await generateTeacherHistoryPdf({
    schoolName: settings.schoolName,
    schoolPhone: settings.schoolPhone,
    schoolEmail: settings.schoolEmail,
    logo,
    generatedAt: `${generated.format(new Date())} ${timezoneLabel}`,
    teacherName,
    periodLabel: range?.label ?? "All time",
    timezoneLabel,
    summary: summarizeAssessments(results),
    rows: results.map((r) => {
      const at = new Date(assessedAt(r));
      return {
        date: day.format(at),
        time: time.format(at),
        student: studentNameOf(r),
        grade: r.applications?.grade_applying ?? "—",
        parent: r.applications?.parents?.full_name ?? "—",
        scores: (r.subjects ?? []).map(
          (s) => `${s.subject}: ${s.score != null ? `${s.score}/${s.maxScore ?? 100}` : "—"}`,
        ),
        outcome: r.outcome,
        remarks: r.remarks,
      };
    }),
  });

  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "teacher";
  const window = range ? (range.start === range.end ? range.start : `${range.start}-to-${range.end}`) : "all-time";
  const filename = `assessment-report-${slug(teacherName)}-${window}.pdf`;
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
