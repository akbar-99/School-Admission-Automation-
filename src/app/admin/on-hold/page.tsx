import Link from "next/link";
import { bringBackAssessmentHold } from "../actions";
import { SubmitButton } from "@/components/submit-button";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { config } from "@/lib/config";
import { formatDate, formatINR } from "@/lib/utils";
import { academicYearLabel } from "@/lib/admission-hold";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";

// Two kinds of hold: students not ready after their assessment (0090), and
// families who paid and were admitted but asked for a later academic year
// (0089). They keep their admission number and payment and sit in no class
// until an admin brings them back from the student's own page.
export default async function OnHoldPage() {
  const admin = createSupabaseAdminClient();
  // Assessed but not ready yet (0090) — nothing paid, no admission number.
  const { data: notReadyData } = await admin
    .from("assessment_results")
    .select(
      "application_id, remarks, created_at, users(full_name, email), applications!inner(withdrawn_at, grade_applying, lead_student_name, students(full_name), parents(full_name, phone))",
    )
    .eq("outcome", "HOLD")
    .is("applications.withdrawn_at", null)
    .order("created_at", { ascending: true });
  const notReady = (notReadyData ?? []) as unknown as {
    application_id: string;
    remarks: string | null;
    created_at: string;
    users: { full_name: string | null; email: string | null } | null;
    applications: {
      grade_applying: string | null;
      lead_student_name: string | null;
      students: { full_name: string | null } | null;
      parents: { full_name: string | null; phone: string | null } | null;
    };
  }[];

  const { data } = await admin
    .from("applications")
    .select(
      `id, admission_number, lead_student_name, on_hold_at, on_hold_for_year, on_hold_reason, on_hold_from_grade,
       on_hold_from_section_id, students(full_name, curriculum), parents(full_name, phone),
       held_by:users!applications_on_hold_by_fkey(full_name, email),
       payments(amount, status, refunded_at)`,
    )
    .not("on_hold_at", "is", null)
    .order("on_hold_for_year", { ascending: true })
    .order("on_hold_at", { ascending: true });

  const rows = (data ?? []) as unknown as {
    id: string;
    admission_number: string | null;
    lead_student_name: string | null;
    on_hold_at: string;
    on_hold_for_year: number;
    on_hold_reason: string | null;
    on_hold_from_grade: string | null;
    on_hold_from_section_id: string | null;
    students: { full_name: string | null; curriculum: string | null } | null;
    parents: { full_name: string | null; phone: string | null } | null;
    held_by: { full_name: string | null; email: string | null } | null;
    payments: { amount: number; status: string; refunded_at: string | null }[] | null;
  }[];

  // on_hold_from_section_id has no foreign key (see 0089), so look the
  // sections up directly rather than embedding them.
  const fromIds = [...new Set(rows.map((r) => r.on_hold_from_section_id).filter((id): id is string => Boolean(id)))];
  const { data: fromSections } = fromIds.length
    ? await admin.from("sections").select("id, grade, name, batch").in("id", fromIds)
    : { data: [] };
  const sectionById = new Map(
    ((fromSections ?? []) as { id: string; grade: string; name: string; batch: string | null }[]).map((s) => [s.id, s]),
  );

  const thisYear = config.admission.year;
  const readyCount = rows.filter((r) => r.on_hold_for_year <= thisYear).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">On hold</h1>
        <p className="text-muted-foreground">
          Students waiting after their assessment, and paid admissions held for a later academic year. Open a student
          to bring them back.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>On hold after assessment ({notReady.length})</CardTitle>
          <CardDescription>
            Assessed, but not ready yet. No payment, admission number or class. When the child is ready, the admission
            continues without a new assessment.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {notReady.length === 0 ? (
            <p className="text-sm text-muted-foreground">No students are on hold after an assessment.</p>
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Student / parent</TH>
                  <TH>Class</TH>
                  <TH>What to improve</TH>
                  <TH>Held</TH>
                  <TH></TH>
                </TR>
              </THead>
              <TBody>
                {notReady.map((h) => (
                  <TR key={h.application_id}>
                    <TD>
                      <Link
                        href={`/admin/applications/${h.application_id}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {h.applications.students?.full_name ?? h.applications.lead_student_name ?? "—"}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {h.applications.parents?.full_name ?? "—"}
                        {h.applications.parents?.phone ? ` · ${h.applications.parents.phone}` : ""}
                      </div>
                    </TD>
                    <TD>{h.applications.grade_applying ?? "—"}</TD>
                    <TD className="max-w-64 text-sm">{h.remarks ?? "—"}</TD>
                    <TD className="whitespace-nowrap text-muted-foreground">
                      {formatDate(h.created_at)}
                      {h.users && <div className="text-xs">by {h.users.full_name ?? h.users.email}</div>}
                    </TD>
                    <TD>
                      <form action={bringBackAssessmentHold}>
                        <input type="hidden" name="application_id" value={h.application_id} />
                        <SubmitButton size="sm" variant="outline" pendingText="Continuing…">
                          Ready — continue
                        </SubmitButton>
                      </form>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Paid, held for a later year ({rows.length})</CardTitle>
          <CardDescription>
            Admissions are currently for {academicYearLabel(thisYear)}.
            {readyCount > 0
              ? ` ${readyCount} of these ${readyCount === 1 ? "is" : "are"} held for ${academicYearLabel(thisYear)} or earlier — ready to bring back.`
              : " Students held for a later year can be brought back once admissions open for that year."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No admissions are on hold.</p>
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Student / parent</TH>
                  <TH>Admission no.</TH>
                  <TH>Was in</TH>
                  <TH>Held for</TH>
                  <TH>Paid</TH>
                  <TH>Reason</TH>
                  <TH>Held</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((r) => {
                  const paid = (r.payments ?? [])
                    .filter((p) => p.status === "completed" && !p.refunded_at)
                    .reduce((sum, p) => sum + p.amount, 0);
                  const ready = r.on_hold_for_year <= thisYear;
                  const heldFrom = r.on_hold_from_section_id ? sectionById.get(r.on_hold_from_section_id) : undefined;
                  return (
                    <TR key={r.id}>
                      <TD>
                        <Link href={`/admin/applications/${r.id}`} className="font-medium text-primary hover:underline">
                          {r.students?.full_name ?? r.lead_student_name ?? "—"}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {r.parents?.full_name ?? "—"}
                          {r.parents?.phone ? ` · ${r.parents.phone}` : ""}
                        </div>
                      </TD>
                      <TD className="font-mono text-xs">{r.admission_number ?? "—"}</TD>
                      <TD>
                        {heldFrom
                          ? `${heldFrom.grade}-${heldFrom.name}${heldFrom.batch ? ` (${heldFrom.batch})` : ""}`
                          : r.on_hold_from_grade ?? "—"}
                        {r.students?.curriculum && (
                          <div className="text-xs text-muted-foreground">{r.students.curriculum}</div>
                        )}
                      </TD>
                      <TD>
                        <Badge tone={ready ? "success" : "warning"}>{academicYearLabel(r.on_hold_for_year)}</Badge>
                        {ready && <div className="mt-1 text-xs text-muted-foreground">Ready to bring back</div>}
                      </TD>
                      <TD className="whitespace-nowrap">{paid > 0 ? formatINR(paid) : "—"}</TD>
                      <TD className="max-w-64 text-sm">{r.on_hold_reason ?? "—"}</TD>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {formatDate(r.on_hold_at)}
                        {r.held_by && <div className="text-xs">by {r.held_by.full_name ?? r.held_by.email}</div>}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
