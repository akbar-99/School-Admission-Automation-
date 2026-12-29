import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { config } from "@/lib/config";
import { applyUrl } from "@/lib/parent";
import { formatDateTime, formatDate, formatINR, formatInZone } from "@/lib/utils";
import { StatusBadge } from "@/components/status-badge";
import { LeadTemperatureBadge } from "@/components/lead-temperature-badge";
import { PrintButton } from "@/components/print-button";
import { SubmitButton } from "@/components/submit-button";
import { CopyButton } from "@/components/copy-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import {
  cancelClassChange,
  deleteApplication,
  bringBackAssessmentHold,
  grantRetest,
  holdAdmission,
  reassignLeadOwner,
  recordManualPayment,
  resumeAdmission,
  retryEnrollment,
  rotateAccessToken,
  startClassChange,
  updateApplicationGrade,
} from "../../actions";
import { needsAssessment } from "@/lib/assessment";
import { getClassOptions } from "@/lib/classes";
import { classChangeAvailable, getOpenClassChange, listClassChanges } from "@/lib/class-change-server";
import {
  curriculumOfGrade,
  describeClass,
  nextClass,
  otherCurriculumClass,
  type ClassChoice,
  type Curriculum,
} from "@/lib/class-change";
import { ContactEditForm } from "@/components/admin/contact-edit-form";
import { StudentEditForm } from "@/components/admin/student-edit-form";
import { CancelClassChangeButton, ClassChangePanel } from "@/components/admin/class-change-panel";
import { Badge } from "@/components/ui/badge";
import { academicYearLabel, holdYearOptions, isEarlyReturn } from "@/lib/admission-hold";
import { leadSourceLabel, outcomeLabel, type Application, type Student, type Parent, type Payment, type SubjectResult, type AssessmentOutcome } from "@/lib/types";

const DOC_LABEL: Record<string, string> = {
  passport: "Passport/Aadhaar",
  birth_certificate: "Birth certificate",
  photo: "Photo",
};

export default async function ApplicationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id } = await params;
  const { error, ok } = await searchParams;
  const admin = createSupabaseAdminClient();

  const { data: appRow } = await admin.from("applications").select("*").eq("id", id).maybeSingle();
  if (!appRow) notFound();
  const app = appRow as Application;

  const [studentRes, parentRes, paymentRes, sectionRes, resultRes, slotRes] = await Promise.all([
    app.student_id
      ? admin.from("students").select("*").eq("id", app.student_id).maybeSingle()
      : Promise.resolve({ data: null }),
    admin.from("parents").select("*").eq("id", app.parent_id).maybeSingle(),
    admin
      .from("payments")
      .select("*")
      .eq("application_id", id)
      .order("created_at", { ascending: false }),
    app.section_id
      ? admin.from("sections").select("grade, name, batch, class_timing").eq("id", app.section_id).maybeSingle()
      : Promise.resolve({ data: null }),
    admin
      .from("assessment_results")
      .select("outcome, remarks, subjects")
      .eq("application_id", id)
      .maybeSingle(),
    admin
      .from("assessment_slots")
      .select("starts_at, users(full_name)")
      .eq("application_id", id)
      .maybeSingle(),
  ]);
  const student = studentRes.data as Student | null;
  const parent = parentRes.data as Parent | null;
  const payments = (paymentRes.data ?? []) as Payment[];
  const section = sectionRes.data as {
    grade: string;
    name: string;
    batch: string | null;
    class_timing: string | null;
  } | null;
  const result = resultRes.data as {
    outcome: string;
    remarks: string | null;
    subjects?: SubjectResult[];
  } | null;
  const slot = slotRes.data as { starts_at: string; users: { full_name: string | null } | null } | null;

  // Signed download URLs for documents in the private bucket.
  const docs = app.documents ?? [];
  const signed = await Promise.all(
    docs.map(async (d) => {
      const { data } = await admin.storage
        .from("documents")
        .createSignedUrl(d.path, 3600, { download: d.name });
      return { doc: d, url: data?.signedUrl ?? null };
    }),
  );

  // Per-subject scores + signed download URLs for any attached file.
  const subjectRows = await Promise.all(
    (result?.subjects ?? []).map(async (sub) => {
      let url: string | null = null;
      if (sub.file) {
        const { data } = await admin.storage
          .from("documents")
          .createSignedUrl(sub.file.path, 3600, { download: sub.file.name });
        url = data?.signedUrl ?? null;
      }
      return { ...sub, url };
    }),
  );

  const isGrade = needsAssessment(app.grade_applying ?? "");
  const schoolTz = config.school.timezone;
  const schoolLabel = config.school.timezoneLabel;
  // Grade is only safe to correct before a section is assigned — once
  // sectioned, grade and section can drift apart (use Transfer instead).
  const classOptions = app.section_id ? [] : await getClassOptions();

  // "Change class" (0085): before an assessment the plain class box is
  // enough; once assessed (and before any payment or section — phase 1) the
  // change re-assesses for the new class instead.
  const [openChange, classChanges, changeFeatureLive] = await Promise.all([
    getOpenClassChange(app.id),
    listClassChanges(app.id),
    classChangeAvailable(),
  ]);
  const assessed = Boolean(result);
  const currentClass: ClassChoice = {
    grade: app.grade_applying ?? "",
    curriculum:
      curriculumOfGrade(app.grade_applying ?? "") ??
      ((student?.curriculum ?? app.preferred_curriculum) as Curriculum | null),
  };
  const showClassBox = !app.section_id && !assessed && !openChange;
  const canChangeClass =
    changeFeatureLive &&
    !app.section_id &&
    assessed &&
    payments.length === 0 &&
    !openChange &&
    ["DETAILS_PENDING", "AGREEMENT_SENT", "REJECTED"].includes(app.status);
  const changeLaterPhase = changeFeatureLive && assessed && !openChange && (payments.length > 0 || Boolean(app.section_id));

  // "Hold for a later year" (0089): paid families only; while held they're
  // in no class, and the admin brings them back into any section of their
  // own curriculum (the database enforces the same rule).
  const onHold = Boolean(app.on_hold_at);
  // The other hold (0090): assessed but not ready yet, nothing paid.
  const heldAfterAssessment = app.status === "ASSESSMENT_COMPLETED" && result?.outcome === "HOLD";
  const canHold = !onHold && !app.withdrawn_at && !openChange && ["ENROLLED", "NEEDS_ADMIN"].includes(app.status);
  const studentCurriculum = (student?.curriculum ?? app.preferred_curriculum) as Curriculum | null;
  const [heldByRes, holdSectionsRes] = onHold
    ? await Promise.all([
        app.on_hold_by
          ? admin.from("users").select("full_name, email").eq("id", app.on_hold_by).maybeSingle()
          : Promise.resolve({ data: null }),
        admin.from("sections").select("id, grade, name, batch, capacity, filled, curriculum"),
      ])
    : [{ data: null }, { data: [] }];
  const heldBy = heldByRes.data as { full_name: string | null; email: string | null } | null;
  const holdSections = ((holdSectionsRes.data ?? []) as {
    id: string;
    grade: string;
    name: string;
    batch: string | null;
    capacity: number;
    filled: number;
    curriculum: Curriculum | null;
  }[]).sort((a, b) =>
    `${a.grade} ${a.name} ${a.batch ?? ""}`.localeCompare(`${b.grade} ${b.name} ${b.batch ?? ""}`, undefined, { numeric: true }),
  );
  const sectionLabel = (s: { grade: string; name: string; batch: string | null }) =>
    `${s.grade}-${s.name}${s.batch ? ` (${s.batch})` : ""}`;
  const resumeOptions = holdSections.filter((s) => {
    const sectionCurriculum = s.curriculum ?? curriculumOfGrade(s.grade);
    return !studentCurriculum || !sectionCurriculum || sectionCurriculum === studentCurriculum;
  });
  const heldFromSection = holdSections.find((s) => s.id === app.on_hold_from_section_id) ?? null;
  const defaultResumeSection =
    heldFromSection && resumeOptions.includes(heldFromSection) && heldFromSection.filled < heldFromSection.capacity
      ? heldFromSection.id
      : "";
  const earlyReturn = isEarlyReturn(app.on_hold_for_year, config.admission.year);

  // Every lead-attribution stat (Team dashboard, performance report) groups
  // by created_by — this list lets an admin reassign it directly, e.g. when
  // two staff share the same display name and a lead got logged under the
  // wrong one of the two.
  const { data: leadOwnerCandidates } = await admin
    .from("users")
    .select("id, full_name, email, role")
    .in("role", ["marketing", "admin", "coo"])
    .eq("disabled", false)
    .order("full_name", { ascending: true });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href="/admin"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Back to applications
        </Link>
        <PrintButton />
      </div>

      <div className="hidden print:block">
        <div className="text-lg font-semibold">Broadway Home Schooling — Applicant details</div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex flex-wrap items-center gap-2 font-display text-3xl font-semibold tracking-tight">
            {student?.full_name ?? parent?.full_name ?? "Applicant"}
            <LeadTemperatureBadge temperature={app.lead_temperature} override={app.lead_temperature_override} />
          </h1>
          <p className="font-mono text-xs text-muted-foreground">{app.id}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onHold && app.on_hold_for_year && (
            <Badge tone="warning">On hold for {academicYearLabel(app.on_hold_for_year)}</Badge>
          )}
          {heldAfterAssessment && <Badge tone="warning">On hold after assessment</Badge>}
          <StatusBadge status={app.status} />
        </div>
      </div>

      {error && (
        <Alert variant="error" className="print:hidden">
          {error}
        </Alert>
      )}
      {ok && (
        <Alert variant="success" className="print:hidden">
          {ok}
        </Alert>
      )}

      {openChange && (
        <Alert variant="info" className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <span>
            <span className="font-medium">Class change in progress:</span>{" "}
            {describeClass({
              grade: openChange.from_grade ?? "—",
              curriculum: (openChange.from_student_curriculum ?? openChange.from_preferred_curriculum) as Curriculum | null,
            })}{" "}
            → {describeClass({ grade: openChange.to_grade, curriculum: openChange.to_curriculum as Curriculum | null })}.
            Waiting for the assessment for the new class — the parent was asked to book it, or schedule it under
            Assessments. Passed: it applies by itself. Not passed: everything goes back.
          </span>
          {["FORM_SUBMITTED", "ASSESSMENT_SCHEDULED"].includes(app.status) && (
            <CancelClassChangeButton applicationId={app.id} action={cancelClassChange} />
          )}
        </Alert>
      )}

      {heldAfterAssessment && !app.withdrawn_at && (
        <Alert variant="warning" className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <span>
            On hold after the assessment{result?.remarks ? ` — teacher's remark: "${result.remarks}"` : ""}. When the
            child is ready, continue here: no new assessment, and the parent is asked to complete the admission.
          </span>
          <form action={bringBackAssessmentHold}>
            <input type="hidden" name="application_id" value={app.id} />
            <SubmitButton size="sm" variant="outline" pendingText="Continuing…">
              Ready — continue admission
            </SubmitButton>
          </form>
        </Alert>
      )}

      {app.status === "REJECTED" && result?.outcome === "FAIL" && (
        <Alert variant="warning" className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <span>
            Not eligible after a failed assessment
            {result.remarks ? ` — teacher's remark: "${result.remarks}"` : ""}. If this warrants another chance,
            you can reopen it for a retest.
          </span>
          <form action={grantRetest}>
            <input type="hidden" name="application_id" value={app.id} />
            <SubmitButton size="sm" variant="outline" pendingText="Granting…">
              Grant retest
            </SubmitButton>
          </form>
        </Alert>
      )}

      {(app.status === "PAYMENT_COMPLETED" || app.status === "NEEDS_ADMIN") && !onHold && (
        <Alert variant="warning" className="print:hidden flex flex-wrap items-center justify-between gap-3">
          <span>
            {app.status === "NEEDS_ADMIN"
              ? "Payment received, but no open section was found for this grade — needs a manual seat allocation."
              : "Payment received but enrollment hasn't completed yet — this applicant has no section or admission number."}
          </span>
          <form action={retryEnrollment}>
            <input type="hidden" name="application_id" value={app.id} />
            <SubmitButton size="sm" variant="outline" pendingText="Enrolling…">
              Retry enrollment
            </SubmitButton>
          </form>
        </Alert>
      )}

      {["AGREEMENT_SENT", "PAYMENT_PENDING", "PAYMENT_FAILED", "ABANDONED"].includes(app.status) &&
        !app.section_id && (
          <Alert variant="info" className="print:hidden space-y-2">
            <div>Paid outside the portal (e.g. a direct bank transfer)? Record it here to enroll this applicant.</div>
            <form action={recordManualPayment} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="application_id" value={app.id} />
              <div className="space-y-1">
                <Label htmlFor="amount_rupees" className="text-xs">Amount received (₹)</Label>
                <Input id="amount_rupees" name="amount_rupees" type="number" min="1" step="1" required className="h-9 w-32" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="reference" className="text-xs">Reference (bank ref., UTR, receipt no.)</Label>
                <Input id="reference" name="reference" required className="h-9 w-64" />
              </div>
              <SubmitButton size="sm" variant="outline" pendingText="Recording…">
                Record payment
              </SubmitButton>
            </form>
          </Alert>
        )}

      <Section title="Application">
        <Field label="Category" value={app.category ?? "—"} />
        {!showClassBox ? (
          <Field label="Class / grade" value={app.grade_applying ?? "—"} />
        ) : (
          <div className="print:hidden">
            <Label htmlFor="grade_applying" className="text-xs uppercase tracking-wide text-muted-foreground">
              Class / grade
            </Label>
            <form action={updateApplicationGrade} className="mt-1 flex items-center gap-2">
              <input type="hidden" name="application_id" value={app.id} />
              <Select
                id="grade_applying"
                name="grade_applying"
                defaultValue={app.grade_applying ?? ""}
                className="h-9 py-1 text-sm"
              >
                {!app.grade_applying && <option value="">—</option>}
                {classOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </Select>
              <SubmitButton size="sm" variant="outline" pendingText="Saving…">
                Save
              </SubmitButton>
            </form>
          </div>
        )}
        <Field
          label="Preferred class timing"
          value={app.preferred_class_timing ?? section?.class_timing ?? "No preference"}
        />
        <Field label="Source of enquiry" value={leadSourceLabel(app.lead_source, app.lead_source_other)} />
        <div className="print:hidden">
          <Label htmlFor="lead_owner" className="text-xs uppercase tracking-wide text-muted-foreground">
            Lead owner
          </Label>
          <form action={reassignLeadOwner} className="mt-1 flex items-center gap-2">
            <input type="hidden" name="application_id" value={app.id} />
            <Select id="lead_owner" name="created_by" defaultValue={app.created_by ?? ""} className="h-9 py-1 text-sm">
              {!app.created_by && <option value="">—</option>}
              {(leadOwnerCandidates ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name ?? u.email} ({u.role}
                  {u.email ? ` · ${u.email}` : ""})
                </option>
              ))}
            </Select>
            <SubmitButton size="sm" variant="outline" pendingText="Saving…">
              Save
            </SubmitButton>
          </form>
        </div>
        <Field label="Admission number" value={app.admission_number ?? "—"} mono />
        <Field
          label="Section"
          value={section ? `${section.grade}-${section.name}${section.batch ? ` (${section.batch})` : ""}` : "—"}
        />
        <Field label="Study material" value={app.study_material_paid ? "Paid" : "Not paid"} />
        <Field label="Created" value={formatDateTime(app.created_at)} />
        <Field
          label="Data consent"
          value={
            app.consent_accepted
              ? `Accepted${app.consent_at ? " · " + formatDate(app.consent_at) : ""}`
              : "Not accepted"
          }
        />
      </Section>

      {(canChangeClass || changeLaterPhase) && !onHold && (
        <Card className="print:hidden">
          <CardHeader>
            <CardTitle>Change class</CardTitle>
            <CardDescription>
              For a parent who wants the other curriculum, or who applied for the class their child is in now
              (admissions are for next year, so it should be one class up). Their details are kept.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {canChangeClass ? (
              <ClassChangePanel
                applicationId={app.id}
                current={currentClass}
                otherCurriculum={otherCurriculumClass(currentClass.grade, currentClass.curriculum, classOptions)}
                oneClassUp={nextClass(currentClass.grade, currentClass.curriculum, classOptions)}
                classes={classOptions}
                needsAssessmentFor={Object.fromEntries(classOptions.map((g) => [g, needsAssessment(g)]))}
                action={startClassChange}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {app.section_id ? "This applicant is already enrolled in a section" : "A payment has already been started"}{" "}
                — changing class at this stage (fee difference, seat move, Broadway) is coming in phase 2.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {canHold && (
        <Card className="print:hidden">
          <CardHeader>
            <CardTitle>Hold for a later year</CardTitle>
            <CardDescription>
              For a family that has paid but wants a later academic year. They keep their admission number and what
              they paid — no refund, and nothing more to pay. Their seat is freed and they come off the class roster,
              Broadway and the Google Sheet until you bring them back (Admin → On hold). The parent is told.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action={holdAdmission} className="space-y-3">
              <input type="hidden" name="application_id" value={app.id} />
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label htmlFor="hold_for_year" className="text-xs">Hold for</Label>
                  <Select id="hold_for_year" name="for_year" defaultValue={holdYearOptions(config.admission.year)[0]} className="h-9 py-1 text-sm">
                    {holdYearOptions(config.admission.year).map((y) => (
                      <option key={y} value={y}>
                        {academicYearLabel(y)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="min-w-64 flex-1 space-y-1">
                  <Label htmlFor="hold_reason" className="text-xs">Reason</Label>
                  <Input
                    id="hold_reason"
                    name="reason"
                    required
                    minLength={3}
                    maxLength={500}
                    placeholder="e.g. Parent wants admission for 2028-29, not 2027-28"
                    className="h-9"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" required className="size-4" />
                The family asked for this, and knows their seat in {section ? sectionLabel(section) : app.grade_applying ?? "this class"} will be given up.
              </label>
              <SubmitButton size="sm" variant="outline" pendingText="Putting on hold…">
                Put on hold
              </SubmitButton>
            </form>
          </CardContent>
        </Card>
      )}

      {onHold && app.on_hold_for_year && (
        <Card className="print:hidden border-amber-200">
          <CardHeader>
            <CardTitle>On hold for {academicYearLabel(app.on_hold_for_year)}</CardTitle>
            <CardDescription>
              Held since {formatDate(app.on_hold_at!)}
              {heldBy ? ` by ${heldBy.full_name ?? heldBy.email}` : ""}
              {app.on_hold_reason ? ` — “${app.on_hold_reason}”` : ""}. Was in{" "}
              {heldFromSection ? sectionLabel(heldFromSection) : app.on_hold_from_grade ?? "no section yet"}. Admission
              number {app.admission_number ?? "(given on return)"} and payment are kept; they aren&apos;t in any class.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {earlyReturn && (
              <Alert variant="warning">
                Admissions are currently for {academicYearLabel(config.admission.year)}. Bringing them back now puts them
                into {academicYearLabel(config.admission.year)} — only do that if the family changed their mind. To bring
                them back for {academicYearLabel(app.on_hold_for_year)}, wait until admissions open for that year.
              </Alert>
            )}
            <form action={resumeAdmission} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="application_id" value={app.id} />
              <div className="space-y-1">
                <Label htmlFor="resume_section" className="text-xs">Bring back into</Label>
                <Select id="resume_section" name="section_id" required defaultValue={defaultResumeSection} className="h-9 py-1 text-sm">
                  <option value="">Pick a class and section…</option>
                  {resumeOptions.map((s) => {
                    const left = s.capacity - s.filled;
                    return (
                      <option key={s.id} value={s.id} disabled={left <= 0}>
                        {sectionLabel(s)}
                        {s.curriculum ? ` · ${s.curriculum}` : ""} — {left > 0 ? `${left} seat${left === 1 ? "" : "s"} left` : "full"}
                      </option>
                    );
                  })}
                </Select>
              </div>
              <SubmitButton size="sm" pendingText="Bringing back…">
                Bring back
              </SubmitButton>
            </form>
            <p className="text-xs text-muted-foreground">
              Any class of their curriculum ({studentCurriculum ?? "not set"}) — they join it for{" "}
              {academicYearLabel(config.admission.year)} straight away, with no new assessment and nothing more to pay.
              Broadway, the Google Sheet and the family&apos;s &quot;admission confirmed&quot; message happen automatically.
            </p>
          </CardContent>
        </Card>
      )}

      {classChanges.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Class changes</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {classChanges.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border pb-2 last:border-0 last:pb-0">
                <span className="text-muted-foreground">{formatDateTime(c.created_at)}</span>
                <span>
                  {describeClass({
                    grade: c.from_grade ?? "—",
                    curriculum: (c.from_student_curriculum ?? c.from_preferred_curriculum) as Curriculum | null,
                  })}{" "}
                  → <span className="font-medium">{describeClass({ grade: c.to_grade, curriculum: c.to_curriculum as Curriculum | null })}</span>
                </span>
                <Badge
                  tone={
                    c.status === "applied"
                      ? "success"
                      : c.status === "failed"
                        ? "danger"
                        : c.status === "cancelled"
                          ? "neutral"
                          : "info"
                  }
                >
                  {c.status === "applied"
                    ? "Applied"
                    : c.status === "failed"
                      ? "Not passed — original kept"
                      : c.status === "cancelled"
                        ? "Cancelled"
                        : "Waiting for assessment"}
                </Badge>
                {c.old_result?.outcome && (
                  <span className="text-xs text-muted-foreground">
                    Earlier result: {outcomeLabel(c.old_result.outcome)}
                  </span>
                )}
                {c.new_result?.outcome && (
                  <span className="text-xs text-muted-foreground">
                    New-class result: {outcomeLabel(c.new_result.outcome)}
                  </span>
                )}
                {c.reason && <span className="text-xs text-muted-foreground">“{c.reason}”</span>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Section title="Student">
        <Field label="Student&apos;s name" value={student?.full_name ?? "—"} />
        <Field label="Date of birth" value={student?.dob ? formatDate(student.dob) : "—"} />
        <Field label="Gender" value={student?.gender ?? "—"} />
        <Field label="Curriculum" value={student?.curriculum ?? "—"} />
        <Field label="Country of residence" value={student?.country_of_residence ?? "—"} />
        <Field label="Previous school" value={student?.previous_school ?? "—"} />
        <Field label="PEN number" value={student?.pen_number ?? "—"} />
        <Field label="Current address" value={student?.current_address ?? "—"} wide />
        <Field label="Permanent address" value={student?.permanent_address ?? "—"} wide />
        {student && (
          <div className="sm:col-span-2 lg:col-span-3">
            <StudentEditForm
              applicationId={app.id}
              fullName={student.full_name}
              dob={student.dob}
              gender={student.gender}
              previousSchool={student.previous_school}
              countryOfResidence={student.country_of_residence}
              penNumber={student.pen_number}
              currentAddress={student.current_address}
              permanentAddress={student.permanent_address}
            />
          </div>
        )}
      </Section>

      <Section title="Parent / guardian">
        <Field label="Parent&apos;s name" value={parent?.full_name ?? "—"} />
        <Field label="Father&apos;s name" value={student?.father_name ?? "—"} />
        <Field label="Father's contact" value={student?.father_phone ?? "—"} />
        <Field label="Mother&apos;s name" value={student?.mother_name ?? "—"} />
        <Field label="Mother's contact" value={student?.mother_phone ?? "—"} />
        <Field label="WhatsApp / phone" value={parent?.phone ?? "—"} />
        <Field label="Email" value={parent?.email ?? "—"} />
        {parent && (
          <div className="sm:col-span-2 lg:col-span-3">
            <ContactEditForm
              key={`${parent.updated_at}-${student?.updated_at ?? ""}`}
              applicationId={app.id}
              parentName={parent.full_name}
              phone={parent.phone}
              email={parent.email}
              student={
                student && {
                  fatherName: student.father_name,
                  fatherPhone: student.father_phone,
                  motherName: student.mother_name,
                  motherPhone: student.mother_phone,
                }
              }
              sendsLink={!parent.phone && app.status === "LEAD_CREATED" && !app.withdrawn_at}
              enrolled={Boolean(app.section_id)}
            />
          </div>
        )}
      </Section>

      {isGrade && (
        <Section title="Assessment">
          <Field
            label="Preferred (school time)"
            value={
              app.preferred_assessment_date
                ? `${formatInZone(app.preferred_assessment_date, schoolTz)} ${schoolLabel}`
                : "—"
            }
          />
          <Field
            label="Preferred (parent time)"
            value={
              app.preferred_assessment_date && app.preferred_assessment_tz
                ? `${formatInZone(app.preferred_assessment_date, app.preferred_assessment_tz)} (${app.preferred_assessment_tz})`
                : "—"
            }
          />
          <Field
            label="Scheduled time"
            value={slot ? `${formatInZone(slot.starts_at, schoolTz)} ${schoolLabel}` : "Not scheduled"}
          />
          <Field label="Assigned teacher" value={slot?.users?.full_name ?? "—"} />
          <Field
            label="Result"
            value={result ? outcomeLabel(result.outcome as AssessmentOutcome) : "Pending"}
          />
          {result?.remarks && <Field label="Remarks" value={result.remarks} wide />}
          {subjectRows.length > 0 && (
            <div className="space-y-2 sm:col-span-2 lg:col-span-3">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Subject scores</div>
              {subjectRows.map((sub) => (
                <div key={sub.subject} className="rounded-md border border-border px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{sub.subject}</span>
                    <span className="tabular-nums">{sub.score != null ? `${sub.score}/${sub.maxScore ?? 100}` : "—"}</span>
                  </div>
                  {sub.comment && <p className="mt-1 text-muted-foreground">{sub.comment}</p>}
                  {sub.file &&
                    (sub.url ? (
                      <a
                        href={sub.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        <Download className="size-3.5" /> {sub.file.name}
                      </a>
                    ) : (
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {sub.file.name} (link unavailable)
                      </span>
                    ))}
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      <Section title="Agreement">
        <Field label="Accepted" value={app.agreement_accepted ? "Yes" : "No"} />
        <Field label="Signed by" value={app.agreement_signature ?? "—"} />
        <Field
          label="Accepted at"
          value={app.agreement_accepted_at ? formatDateTime(app.agreement_accepted_at) : "—"}
        />
        <Field label="From IP" value={app.agreement_ip ?? "—"} />
        <div className="sm:col-span-2">
          <a
            href={`/api/agreement/${app.access_token}`}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-primary underline underline-offset-4"
          >
            View {app.agreement_accepted ? "signed agreement" : "agreement"}
          </a>
        </div>
      </Section>

      <Card>
        <CardHeader>
          <CardTitle>Payments ({payments.length})</CardTitle>
          <CardDescription>Admission and study material can be paid together or separately.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payment attempts yet.</p>
          ) : (
            payments.map((p) => {
              const description =
                p.includes_admission && p.includes_study_material
                  ? "Admission fee + Study material"
                  : p.includes_study_material
                    ? "Study material"
                    : "Admission fee";
              return (
                <div key={p.id} className="rounded-md border border-border p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{description}</span>
                    <span className="text-xs uppercase tracking-wide text-muted-foreground">{p.status}</span>
                  </div>
                  <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                    <div>
                      <span className="text-muted-foreground">Amount: </span>
                      {formatINR(p.amount)}
                      {p.includes_admission && p.includes_study_material && (
                        <span className="text-muted-foreground">
                          {" "}
                          ({formatINR(p.admission_amount)} + {formatINR(p.study_material_amount)})
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Date: </span>
                      {formatDateTime(p.created_at)}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Receipt: </span>
                      <span className="font-mono text-xs">{p.receipt ?? "—"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">Razorpay payment ID: </span>
                      <span className="font-mono text-xs">{p.razorpay_payment_id ?? "—"}</span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Documents ({docs.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {docs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No documents uploaded.</p>
          ) : (
            signed.map(({ doc, url }, i) => (
              <div
                key={i}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <div>
                  <span className="font-medium">{DOC_LABEL[doc.category] ?? doc.category}</span>
                  <span className="text-muted-foreground">
                    {" "}· {doc.name} · {Math.max(1, Math.round(doc.size / 1024))} KB
                  </span>
                </div>
                {url ? (
                  <a
                    href={url}
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline print:hidden"
                  >
                    <Download className="size-4" /> Download
                  </a>
                ) : (
                  <span className="text-xs text-muted-foreground">Unavailable</span>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card className="print:hidden">
        <CardHeader>
          <CardTitle>Parent access link</CardTitle>
          <CardDescription>
            This is the parent&apos;s only sign-in — anyone holding the link can act as
            them. If a link has been forwarded or leaked, regenerate it below; the old
            link stops working immediately.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-all rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs">
              {applyUrl(app.access_token)}
            </span>
            <CopyButton value={applyUrl(app.access_token)} />
          </div>
          <form action={rotateAccessToken}>
            <input type="hidden" name="application_id" value={app.id} />
            <SubmitButton variant="outline" size="sm" pendingText="Regenerating…">
              Regenerate link
            </SubmitButton>
          </form>
        </CardContent>
      </Card>

      <Card className="border-destructive/40 print:hidden">
        <CardHeader>
          <CardTitle className="text-destructive">Danger zone — Delete applicant</CardTitle>
          <CardDescription>
            Permanently deletes this applicant and all their records (student, parent, payments,
            notifications, assessment data). Frees their seat if enrolled. <strong>This cannot be
            undone.</strong>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={deleteApplication} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="application_id" value={app.id} />
            <div className="space-y-1.5">
              <Label htmlFor="confirm">
                Type <strong>DELETE</strong> to confirm
              </Label>
              <Input id="confirm" name="confirm" placeholder="DELETE" autoComplete="off" className="w-40" />
            </div>
            <SubmitButton variant="destructive" pendingText="Deleting…">
              Delete applicant
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{children}</CardContent>
    </Card>
  );
}

function Field({
  label,
  value,
  mono,
  wide,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2 lg:col-span-3" : undefined}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={mono ? "font-mono text-sm break-all" : "whitespace-pre-wrap text-sm font-medium"}>
        {value}
      </div>
    </div>
  );
}
