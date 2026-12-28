import { CalendarClock, BookOpen, Phone, Download, GraduationCap, Landmark, ArrowRight } from "lucide-react";
import { Logo } from "@/components/logo";
import { ZoomLinkGate } from "@/components/zoom-link-gate";
import { LiveAlerts } from "@/components/live-alerts";
import { loadApplicationByToken } from "@/lib/parent";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { config, CURRICULUM_OPTIONS } from "@/lib/config";
import { getSettings, getStudyMaterialFeeForGrade } from "@/lib/settings";
import { getClassOptions, isKgClass, filterClassOptionsByCurriculum } from "@/lib/classes";
import { needsAssessment } from "@/lib/assessment";
import { getOpenClassChange } from "@/lib/class-change-server";
import {
  formatDateTime,
  formatINR,
  formatDate,
  formatInZone,
  isZoomLinkActive,
  ZOOM_LINK_LEAD_MINUTES,
} from "@/lib/utils";
import { bookSlot, acceptAgreement, releaseSlot, selectCurriculum, resetCurriculum } from "./actions";
import { MinimalAdmissionForm, RemainingDetailsForm } from "@/components/apply/admission-form";
import { BookingDone } from "@/components/apply/booking-done";
import { EditableApplicantDetails } from "@/components/apply/editable-applicant-details";
import { PaymentSelector, StudyMaterialPayPanel } from "@/components/apply/pay-panel";
import { StatusBadge } from "@/components/status-badge";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { buttonVariants } from "@/components/ui/button";
import { outcomeLabel, outcomeTone, type AppStatus, type SubjectResult } from "@/lib/types";
import { academicYearLabel } from "@/lib/admission-hold";

// Fisher-Yates shuffle, scoped to runs of consecutive slots that share the
// same `starts_at` (the input is already sorted chronologically, so a tied
// run is always contiguous) — randomizes listing order within a time slot
// without disturbing the chronological order between different times.
function shuffleTiedByStartTime<T extends { starts_at: string }>(slots: T[]): T[] {
  const result = [...slots];
  let runStart = 0;
  for (let i = 1; i <= result.length; i++) {
    if (i < result.length && result[i].starts_at === result[runStart].starts_at) continue;
    for (let j = i - 1; j > runStart; j--) {
      const k = runStart + Math.floor(Math.random() * (j - runStart + 1));
      [result[j], result[k]] = [result[k], result[j]];
    }
    runStart = i;
  }
  return result;
}

export default async function ApplyPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { token } = await params;
  const { error, ok } = await searchParams;
  const { bundle, reason } = await loadApplicationByToken(token);

  return (
    <div className="flex-1">
      <header className="glass sticky top-0 z-20 border-b border-border/70">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-6 py-3.5">
          <Logo size="sm" />
          <span className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
            Admission Portal
          </span>
        </div>
      </header>

      <div className="mx-auto max-w-2xl px-6 py-10">
        {!bundle ? (
          <Card>
            <CardHeader>
              <CardTitle>Link unavailable</CardTitle>
              <CardDescription>
                {reason === "expired"
                  ? "This admission link has expired. Please contact the school for a new link."
                  : "This admission link is invalid. Please check the link or contact the school."}
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <Content token={token} error={error} ok={ok} bundle={bundle} />
        )}
      </div>
    </div>
  );
}

async function Content({
  token,
  error,
  ok,
  bundle,
}: {
  token: string;
  error?: string;
  ok?: string;
  bundle: Awaited<ReturnType<typeof loadApplicationByToken>>["bundle"];
}) {
  if (!bundle) return null;
  const { application: app, parent, student } = bundle;
  const status = app.status as AppStatus;
  const admin = createSupabaseAdminClient();
  // CBSE families arrange their own textbooks — see getStudyMaterialFeeForGrade
  // and the Onboarding pack below (booksDepartmentPhones/booksProviderWebsite).
  const curriculum = student?.curriculum ?? app.preferred_curriculum;
  const isCbse = curriculum === "CBSE";
  // The school is changing the class (0085) — the parent books an
  // assessment for the new class and can't edit the class meanwhile.
  const classChange =
    status === "FORM_SUBMITTED" || status === "ASSESSMENT_SCHEDULED" ? await getOpenClassChange(app.id) : null;

  // These four reads are all independent of each other (none needs another's
  // result), so they run as one Promise.all round-trip instead of one after
  // another — this gates every load of the parent's own portal page.
  const wantsClassOptions = status === "LEAD_CREATED" || (!student && status === "FORM_SUBMITTED");
  const wantsTiming = status === "DETAILS_PENDING" && Boolean(app.grade_applying);
  const wantsResult = needsAssessment(app.grade_applying ?? "");

  const [settings, classOptions, timingRows, resultRow, studyMaterialFeePaise] = await Promise.all([
    getSettings(),
    wantsClassOptions ? getClassOptions() : Promise.resolve<string[]>([]),
    wantsTiming
      ? admin
          .from("sections")
          .select("class_timing")
          .eq("grade", app.grade_applying!)
          .not("class_timing", "is", null)
          .then((r) => r.data)
      : Promise.resolve(null),
    wantsResult
      ? admin
          .from("assessment_results")
          .select("outcome, remarks, subjects")
          .eq("application_id", app.id)
          .maybeSingle()
          .then((r) => r.data as { outcome: string; remarks: string | null; subjects?: SubjectResult[] } | null)
      : Promise.resolve(null),
    getStudyMaterialFeeForGrade(app.grade_applying, curriculum),
  ]);

  // Distinct class timings offered for this grade, for the stage-2 timing
  // preference — same query ClassTimingCard uses for the "not yet assigned"
  // case below.
  const timingOptions = Array.from(
    new Set((timingRows ?? []).map((r) => r.class_timing as string).filter(Boolean)),
  );

  // Assessment result (subject-wise), shown to the parent once recorded.
  let assessmentResult: { outcome: string; remarks: string | null } | null = null;
  let subjectResults: (SubjectResult & { url: string | null })[] = [];
  if (resultRow) {
    assessmentResult = { outcome: resultRow.outcome, remarks: resultRow.remarks };
    subjectResults = await Promise.all(
      (resultRow.subjects ?? []).map(async (sub) => {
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
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            Hello, {parent.full_name}
          </h1>
          {student && (
            <p className="text-muted-foreground">Applicant: {student.full_name}</p>
          )}
        </div>
        <StatusBadge status={status} />
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {ok && <Alert variant="success">{ok}</Alert>}

      {student && status !== "LEAD_CREATED" && <StudentDetailsCard />}

      {!student && status !== "LEAD_CREATED" && (
        <EditableApplicantDetails
          token={token}
          studentName={app.lead_student_name ?? ""}
          grade={app.grade_applying ?? ""}
          gradeOptions={filterClassOptionsByCurriculum(classOptions, app.preferred_curriculum)}
          gradeEditable={status === "FORM_SUBMITTED" && !classChange}
          age={app.reported_age}
          email={parent.email ?? ""}
          whatsapp={parent.phone ?? ""}
        />
      )}

      {status === "LEAD_CREATED" && !app.preferred_curriculum && (
        <Card>
          <CardHeader>
            <CardTitle>Choose your curriculum</CardTitle>
            <CardDescription>
              We&apos;ll show only the classes offered under the curriculum you pick.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              {CURRICULUM_OPTIONS.map((c) => {
                const isCbse = c === "CBSE";
                const Icon = isCbse ? Landmark : GraduationCap;
                const accent = isCbse
                  ? {
                      iconBg: "bg-orange-50",
                      icon: "text-orange-700",
                      ring: "hover:ring-orange-600",
                      text: "text-orange-700",
                    }
                  : {
                      iconBg: "bg-blue-50",
                      icon: "text-blue-700",
                      ring: "hover:ring-blue-600",
                      text: "text-blue-700",
                    };
                return (
                  <form key={c} action={selectCurriculum} className="group">
                    <input type="hidden" name="token" value={token} />
                    <input type="hidden" name="curriculum" value={c} />
                    <button
                      type="submit"
                      className={`flex w-full flex-col items-start gap-3 rounded-2xl border border-border bg-card px-5 py-6 text-left shadow-sm ring-1 ring-transparent transition-all hover:-translate-y-0.5 hover:shadow-md ${accent.ring}`}
                    >
                      <span className={`flex size-11 shrink-0 items-center justify-center rounded-full ${accent.iconBg}`}>
                        <Icon className={`size-5 ${accent.icon}`} />
                      </span>
                      <span className="font-display text-xl font-semibold">{c}</span>
                      <span className="text-sm text-muted-foreground">
                        {isCbse
                          ? "Classes named STD 1, STD 2, and so on."
                          : "Classes named Stage 1, Stage 2, and so on."}
                      </span>
                      <span
                        className={`mt-1 flex items-center gap-1 text-sm font-medium transition-transform group-hover:translate-x-1 ${accent.text}`}
                      >
                        Select <ArrowRight className="size-4" />
                      </span>
                    </button>
                  </form>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {status === "LEAD_CREATED" && app.preferred_curriculum && (
        <Card>
          <CardHeader>
            <CardTitle>Admission form</CardTitle>
            <CardDescription>
              Tell us a few basic details to get started. All classes except KG 1 require an
              assessment.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-secondary/40 px-3.5 py-2.5 text-sm">
              <span>
                Curriculum: <strong>{app.preferred_curriculum}</strong>
              </span>
              <form action={resetCurriculum}>
                <input type="hidden" name="token" value={token} />
                <button type="submit" className="text-primary underline-offset-2 hover:underline">
                  Change
                </button>
              </form>
            </div>
            <MinimalAdmissionForm
              token={token}
              gradeOptions={filterClassOptionsByCurriculum(classOptions, app.preferred_curriculum)}
              defaultStudentName={app.lead_student_name}
              defaultGrade={app.grade_applying}
            />
          </CardContent>
        </Card>
      )}

      {app.grade_applying && status === "DETAILS_PENDING" && <ClassTimingCard />}

      {status === "DETAILS_PENDING" && (
        <Card>
          <CardHeader>
            <CardTitle>Complete your admission details</CardTitle>
            <CardDescription>
              Almost there — please fill in the remaining details, documents and parent
              information to receive the admission agreement.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RemainingDetailsForm
              token={token}
              grade={app.grade_applying ?? ""}
              curriculumOptions={CURRICULUM_OPTIONS}
              timingOptions={timingOptions}
              defaultCurriculum={app.preferred_curriculum}
            />
          </CardContent>
        </Card>
      )}

      {classChange && (
        <InfoCard title="Assessment for the new class" tone="info">
          Your child&apos;s class is being changed to {classChange.to_grade}
          {classChange.to_curriculum ? ` (${classChange.to_curriculum})` : ""}. Please take the assessment for the
          new class — everything you already filled in is kept. If the new class doesn&apos;t work out, the admission
          for {classChange.from_grade} continues as before.
        </InfoCard>
      )}

      {status === "FORM_SUBMITTED" && needsAssessment(app.grade_applying ?? "") && (
        <SlotPicker
          token={token}
          requestedDate={app.preferred_assessment_date}
          requestedTz={app.preferred_assessment_tz}
        />
      )}

      {status === "FORM_SUBMITTED" && !needsAssessment(app.grade_applying ?? "") && (
        <InfoCard title="Application received" tone="info">
          Your application is being processed. You will receive the admission
          agreement and payment link shortly.
        </InfoCard>
      )}

      {status === "ASSESSMENT_SCHEDULED" && (
        <BookedSlot appId={app.id} parentTz={app.preferred_assessment_tz} />
      )}

      {status === "ASSESSMENT_COMPLETED" && !assessmentResult && (
        <InfoCard title="Assessment completed" tone="info">
          Your child&apos;s assessment is complete. We are preparing the next
          steps — please check back shortly.
        </InfoCard>
      )}

      {status === "ASSESSMENT_COMPLETED" && assessmentResult?.outcome === "HOLD" && !app.withdrawn_at && (
        <InfoCard title="Application on hold" tone="info">
          Your child has completed the assessment, and we are keeping the application on hold for now. Please see the
          teacher&apos;s remarks below. Once your child is ready, contact us and we will continue the admission — no new
          assessment is needed.
        </InfoCard>
      )}

      {assessmentResult && <ResultsCard />}

      {(status === "AGREEMENT_SENT" ||
        status === "PAYMENT_PENDING" ||
        status === "PAYMENT_FAILED" ||
        status === "ABANDONED") && (
        <Card>
          <CardHeader>
            <CardTitle>Admission agreement &amp; payment</CardTitle>
            <CardDescription>
              Review the agreement, then complete your payment below to confirm the seat.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {status === "PAYMENT_FAILED" && (
              <Alert variant="warning">
                Your previous payment did not complete. You can retry below.
              </Alert>
            )}
            <a
              href={`/api/agreement/${token}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex text-sm font-medium text-primary underline underline-offset-4"
            >
              View / print admission agreement (PDF)
            </a>

            {!app.agreement_accepted ? (
              <form
                action={acceptAgreement}
                className="space-y-3 rounded-lg border border-border p-4"
              >
                <input type="hidden" name="token" value={token} />
                <p className="text-sm text-muted-foreground">
                  Read the agreement above, then sign and accept it to continue to payment.
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="signature">Type the parent/guardian name to sign *</Label>
                  <Input id="signature" name="signature" required placeholder={parent.full_name} />
                  <p className="text-xs text-muted-foreground">
                    Must match the name on record: <strong>{parent.full_name}</strong>
                  </p>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="agree" className="mt-1" required />
                  <span>
                    I have read and accept the admission agreement, fee schedule, and code of
                    conduct.
                  </span>
                </label>
                <SubmitButton pendingText="Recording…">I accept the agreement</SubmitButton>
              </form>
            ) : (
              <>
                <Alert variant="success">
                  ✓ Agreement accepted by <strong>{app.agreement_signature}</strong>
                  {app.agreement_accepted_at && <> on {formatDateTime(app.agreement_accepted_at)}</>}.
                </Alert>
                <PaymentSelector
                  token={token}
                  admissionAmountPaise={settings.feePaise}
                  studyMaterialAmountPaise={studyMaterialFeePaise}
                  razorpayEnabled={config.razorpay.enabled}
                  allowMockPayment={
                    !config.razorpay.enabled && process.env.NODE_ENV !== "production"
                  }
                  razorpayKeyId={config.razorpay.publicKeyId}
                  parentName={parent.full_name}
                  parentEmail={parent.email}
                  parentPhone={parent.phone ?? ""}
                />
              </>
            )}
          </CardContent>
        </Card>
      )}

      {status === "PAYMENT_COMPLETED" && (
        <InfoCard title="Payment received" tone="success">
          Thank you! We are finalising your admission number and class allocation.
        </InfoCard>
      )}

      {app.on_hold_at && app.on_hold_for_year && (
        <InfoCard title={`Admission on hold for ${academicYearLabel(app.on_hold_for_year)}`} tone="info">
          As you requested, this admission is on hold for the {academicYearLabel(app.on_hold_for_year)} academic
          year.{app.admission_number ? ` Your admission number ${app.admission_number} stays the same.` : ""} Your
          payment is kept in full and nothing more is needed from you now — we will contact you before the{" "}
          {academicYearLabel(app.on_hold_for_year)} year begins to confirm the class.
        </InfoCard>
      )}

      {status === "NEEDS_ADMIN" && !app.on_hold_at && (
        <InfoCard title="Almost there" tone="warning">
          Your payment is received. Our team is finalising seat allocation and
          will confirm your admission shortly.
        </InfoCard>
      )}

      {status === "REJECTED" && (
        <InfoCard title="Admission update" tone="warning">
          Thank you for your interest. Unfortunately we are unable to offer
          admission at this time. We wish your child the very best.
        </InfoCard>
      )}

      {status === "ENROLLED" && !app.withdrawn_at && !app.on_hold_at && !app.study_material_paid && studyMaterialFeePaise > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Study material payment</CardTitle>
            <CardDescription>
              You chose to skip this at admission — you can pay it anytime here.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StudyMaterialPayPanel
              token={token}
              amountPaise={studyMaterialFeePaise}
              razorpayEnabled={config.razorpay.enabled}
              allowMockPayment={!config.razorpay.enabled && process.env.NODE_ENV !== "production"}
              razorpayKeyId={config.razorpay.publicKeyId}
              parentName={parent.full_name}
              parentEmail={parent.email}
              parentPhone={parent.phone ?? ""}
            />
          </CardContent>
        </Card>
      )}

      {status === "ENROLLED" && app.withdrawn_at && (
        <InfoCard title="Admission withdrawn" tone="warning">
          This admission was withdrawn{app.withdrawal_reason ? ` — ${app.withdrawal_reason}` : ""}. If this doesn&apos;t
          look right, please contact the school.
        </InfoCard>
      )}

      {status === "ENROLLED" && !app.withdrawn_at && !app.on_hold_at && (
        <Onboarding appId={app.id} sectionId={app.section_id} admissionNumber={app.admission_number} />
      )}
    </div>
  );

  // ---- step sub-components (server) ----
  async function SlotPicker({
    token,
    requestedDate,
    requestedTz,
  }: {
    token: string;
    requestedDate: string | null;
    requestedTz: string | null;
  }) {
    const { data: rawSlots } = await admin
      .from("assessment_slots")
      .select("id, starts_at, ends_at")
      .eq("is_open", true)
      .not("teacher_id", "is", null) // only slots a teacher has claimed — guarantees a Zoom host
      .gt("starts_at", new Date().toISOString())
      .order("starts_at", { ascending: true })
      .limit(50);

    // Parents never see which teacher a slot belongs to, so when several
    // teachers open an identical start time, whichever one Postgres happens
    // to return first for that tie (not randomized — effectively insertion
    // order) would otherwise get picked first by every parent, every time,
    // systematically starving the other teachers' identical-time slots of
    // bookings. Shuffling within each same-start-time group (freshly, on
    // every page load) keeps the overall chronological order intact while
    // giving every teacher an equal chance at being listed first.
    const slots = rawSlots ? shuffleTiedByStartTime(rawSlots) : rawSlots;

    return (
      <Card>
        <CardHeader>
          <CardTitle>Book your assessment slot</CardTitle>
          <CardDescription>
            {requestedDate ? (
              <>
                You requested{" "}
                <strong>{formatInZone(requestedDate, requestedTz ?? config.school.timezone)}</strong>
                {requestedTz && requestedTz !== config.school.timezone ? (
                  <>
                    {" "}({requestedTz}) — that&apos;s{" "}
                    <strong>
                      {formatInZone(requestedDate, config.school.timezone)} {config.school.timezoneLabel}
                    </strong>{" "}
                    in school time.
                  </>
                ) : (
                  "."
                )}{" "}
                Pick a confirmed slot below — booking is instant.
              </>
            ) : (
              "Pick a slot. Booking is instant and a slot cannot be double-booked."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!slots || slots.length === 0 ? (
            <Alert variant="info">
              No assessment slots are open yet. You will be notified as soon as
              slots become available.
            </Alert>
          ) : (
            <div className="space-y-2">
              {slots.map((s) => (
                <form
                  key={s.id}
                  action={bookSlot}
                  className="flex items-center justify-between rounded-md border border-border px-4 py-3"
                >
                  <input type="hidden" name="token" value={token} />
                  <input type="hidden" name="slot_id" value={s.id} />
                  <span className="text-sm font-medium">
                    {formatInZone(s.starts_at, config.school.timezone)} {config.school.timezoneLabel}
                    {requestedTz && requestedTz !== config.school.timezone && (
                      <span className="ml-1 font-normal text-muted-foreground">
                        · your time {formatInZone(s.starts_at, requestedTz)}
                      </span>
                    )}
                  </span>
                  <SubmitButton size="sm" pendingText="Booking…">
                    Book
                  </SubmitButton>
                </form>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  async function BookedSlot({ appId, parentTz }: { appId: string; parentTz: string | null }) {
    const [{ data: slot }, { assessmentReminder2hMinutes }] = await Promise.all([
      admin
        .from("assessment_slots")
        .select("starts_at, ends_at, zoom_join_url, zoom_passcode, confirmed_at")
        .eq("application_id", appId)
        .maybeSingle(),
      getSettings(),
    ]);
    const msUntilStart = slot ? new Date(slot.starts_at).getTime() - Date.now() : -1;
    // "Confirm I'll attend" / "Need to reschedule?" only show once the slot
    // is close enough that the confirmation reminder would actually be sent
    // (same lead time, Admin -> Settings) — not the moment it's booked,
    // which could be weeks out. Before that window, the card below just
    // shows the scheduled time/Zoom info with no action needed yet.
    const canReschedule = Boolean(slot) && msUntilStart > 0 && msUntilStart <= assessmentReminder2hMinutes * 60_000;
    return (
      <Card>
        {slot && new Date(slot.starts_at).getTime() > Date.now() && (
          <LiveAlerts
            storageKey={`parent-${appId}`}
            scheduledAlerts={[
              {
                id: `reminder-${appId}`,
                at: new Date(new Date(slot.starts_at).getTime() - 10 * 60_000).toISOString(),
                text: "Your assessment starts in 10 minutes.",
              },
            ]}
          />
        )}
        <CardHeader>
          <CardTitle>Assessment scheduled</CardTitle>
          <CardDescription>This is an online assessment held over Zoom.</CardDescription>
        </CardHeader>
        <CardContent>
          {slot ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <CalendarClock className="size-4 text-primary" />
                  {formatInZone(slot.starts_at, config.school.timezone)} {config.school.timezoneLabel}
                </div>
                {parentTz && parentTz !== config.school.timezone && (
                  <div className="pl-6 text-xs text-muted-foreground">
                    Your time: {formatInZone(slot.starts_at, parentTz)}
                  </div>
                )}
              </div>
              {slot.zoom_join_url ? (
                <ZoomLinkGate
                  startsAt={slot.starts_at}
                  endsAt={slot.ends_at}
                  href={slot.zoom_join_url}
                  label="Join the Zoom assessment"
                  initialActive={isZoomLinkActive(slot.starts_at, slot.ends_at)}
                  inactiveHint={`The join link turns on ${ZOOM_LINK_LEAD_MINUTES} minutes before your slot. If it's still grey then, refresh this page.`}
                >
                  {slot.zoom_passcode && (
                    <div className="text-xs text-muted-foreground">
                      Passcode: <span className="font-medium text-foreground">{slot.zoom_passcode}</span>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Join at your slot time — the teacher will admit you from the waiting room.
                  </p>
                </ZoomLinkGate>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Your Zoom link will appear here shortly and is also sent to your email.
                </p>
              )}

              {/* One primary action at a time: Confirm while a confirmation is
                  still needed, then Done once there's nothing left to do.
                  Rescheduling stays available but as a quiet link, so it
                  doesn't compete with the main step. */}
              {slot.confirmed_at ? (
                <Alert variant="success">✓ You&apos;ve confirmed you&apos;ll attend.</Alert>
              ) : (
                canReschedule && (
                  <a
                    href={`/api/assessment/confirm/${token}`}
                    className={buttonVariants({ className: "w-full sm:w-auto" })}
                  >
                    Confirm I&apos;ll attend
                  </a>
                )
              )}

              {!(canReschedule && !slot.confirmed_at) && <BookingDone />}

              {canReschedule && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground underline-offset-2 hover:underline">
                    Need to reschedule?
                  </summary>
                  <p className="mt-2 text-xs text-muted-foreground">
                    This releases your current slot so you can pick a new time. It cannot be undone.
                  </p>
                  <form action={releaseSlot} className="mt-2">
                    <input type="hidden" name="token" value={token} />
                    <SubmitButton size="sm" variant="destructive" pendingText="Releasing…">
                      Release my slot &amp; pick a new time
                    </SubmitButton>
                  </form>
                </details>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Slot details unavailable.</p>
          )}
        </CardContent>
      </Card>
    );
  }

  async function StudentDetailsCard() {
    if (!student) return null;
    let sectionLabel: string | null = null;
    if (app.section_id) {
      const { data } = await admin
        .from("sections")
        .select("grade, name")
        .eq("id", app.section_id)
        .maybeSingle();
      if (data) sectionLabel = `${data.grade} — Section ${data.name}`;
    }
    return (
      <Card>
        <CardHeader>
          <CardTitle>Student details</CardTitle>
          <CardDescription>The details submitted for your child&apos;s admission.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <FieldGroup title="Student">
            <Field label="Student&apos;s name" value={student.full_name} />
            <Field label="Date of birth" value={formatDate(student.dob)} />
            <Field label="Gender" value={student.gender ?? "—"} />
            <Field label="Category" value={app.category ?? "—"} />
            <Field label="Class / grade" value={app.grade_applying ?? "—"} />
            <Field label="Preferred class timing" value={app.preferred_class_timing ?? "No preference"} />
            <Field label="Curriculum" value={student.curriculum ?? "—"} />
            <Field label="Country of residence" value={student.country_of_residence ?? "—"} />
            <Field label="Previous school" value={student.previous_school ?? "—"} />
            <Field label="PEN number" value={student.pen_number ?? "—"} />
            <div className="sm:col-span-2">
              <Field label="Current address" value={student.current_address ?? "—"} />
            </div>
            <div className="sm:col-span-2">
              <Field label="Permanent address" value={student.permanent_address ?? "—"} />
            </div>
          </FieldGroup>

          <FieldGroup title="Parent / guardian">
            <Field label="Parent / guardian" value={parent.full_name} />
            <Field label="Contact" value={[parent.phone, parent.email].filter(Boolean).join(" · ") || "—"} />
            <Field
              label="Father"
              value={[student.father_name, student.father_phone].filter(Boolean).join(" · ") || "—"}
            />
            <Field
              label="Mother"
              value={[student.mother_name, student.mother_phone].filter(Boolean).join(" · ") || "—"}
            />
          </FieldGroup>

          {(app.admission_number || sectionLabel) && (
            <FieldGroup title="Admission">
              {app.admission_number && (
                <Field label="Admission number" value={app.admission_number} mono />
              )}
              {sectionLabel && <Field label="Class & section" value={sectionLabel} />}
            </FieldGroup>
          )}
        </CardContent>
      </Card>
    );
  }

  function ResultsCard() {
    if (!assessmentResult) return null;
    return (
      <Card>
        <CardHeader>
          <CardTitle>Assessment results</CardTitle>
          <CardDescription>Your child&apos;s subject-wise assessment.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Overall result:</span>
            <Badge tone={outcomeTone(assessmentResult.outcome)}>
              {outcomeLabel(assessmentResult.outcome)}
            </Badge>
          </div>
          {assessmentResult.remarks && (
            <p className="text-sm text-muted-foreground">Remarks: {assessmentResult.remarks}</p>
          )}
          {subjectResults.length > 0 && (
            <div className="space-y-2">
              {subjectResults.map((sub) => (
                <div key={sub.subject} className="rounded-md border border-border px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{sub.subject}</span>
                    <span className="tabular-nums">
                      {sub.score != null ? `${sub.score}/${sub.maxScore ?? 100}` : "—"}
                    </span>
                  </div>
                  {sub.comment && <p className="mt-1 text-muted-foreground">{sub.comment}</p>}
                  {sub.file && sub.url && (
                    <a
                      href={sub.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <Download className="size-3.5" /> {sub.file.name}
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  // Shown once the grade is known (after the admission form), so parents can
  // see the schedule before committing to payment. Before a specific
  // division is assigned, this lists every distinct timing offered for the
  // grade (different divisions of the same grade can run different tracks,
  // e.g. Mon-Fri vs Sun-Thu) rather than guessing which one applies.
  async function ClassTimingCard() {
    const grade = app.grade_applying;
    if (!grade) return null;

    if (app.section_id) {
      const { data } = await admin
        .from("sections")
        .select("class_timing")
        .eq("id", app.section_id)
        .maybeSingle();
      if (!data?.class_timing) return null;
      return (
        <Card>
          <CardHeader>
            <CardTitle>Class timing</CardTitle>
            <CardDescription>Your child&apos;s class schedule.</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm font-medium">{data.class_timing}</p>
          </CardContent>
        </Card>
      );
    }

    const { data: rows } = await admin
      .from("sections")
      .select("class_timing")
      .eq("grade", grade)
      .not("class_timing", "is", null);
    const timings = Array.from(
      new Set((rows ?? []).map((r) => r.class_timing as string).filter(Boolean)),
    );
    if (timings.length === 0) return null;

    return (
      <Card>
        <CardHeader>
          <CardTitle>Class timing</CardTitle>
          <CardDescription>
            {timings.length > 1
              ? `${grade} classes run on one of these schedules:`
              : `${grade} classes run on this schedule:`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {timings.map((t) => (
            <p key={t} className="text-sm font-medium">
              {t}
            </p>
          ))}
        </CardContent>
      </Card>
    );
  }

  async function Onboarding({
    appId,
    sectionId,
    admissionNumber,
  }: {
    appId: string;
    sectionId: string | null;
    admissionNumber: string | null;
  }) {
    const [{ data: section }, { data: payment }] = await Promise.all([
      sectionId
        ? admin.from("sections").select("grade, name").eq("id", sectionId).maybeSingle()
        : Promise.resolve({ data: null }),
      admin
        .from("payments")
        .select("amount, receipt, razorpay_payment_id")
        .eq("application_id", appId)
        .eq("status", "completed")
        .maybeSingle(),
    ]);

    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>🎉 Admission confirmed — welcome!</CardTitle>
            <CardDescription>Your child is enrolled. Onboarding details below.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Admission number" value={admissionNumber ?? "—"} mono />
            <Field
              label="Class & section"
              value={section ? `${section.grade} — Section ${section.name}` : "—"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BookOpen className="size-5 text-primary" /> Onboarding pack
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {isCbse && !isKgClass(app.grade_applying ?? "") ? (
              <div>
                <div className="font-medium">Books &amp; study material</div>
                <p className="text-muted-foreground">
                  CBSE textbooks and workbooks are arranged separately. Contact our books
                  department to order:
                </p>
                <ul className="ml-5 list-disc text-muted-foreground">
                  {settings.booksDepartmentPhonesItems.map((p, i) => (
                    <li key={i}>
                      <a href={`tel:${p.replace(/\s+/g, "")}`} className="text-primary hover:underline">
                        {p}
                      </a>
                    </li>
                  ))}
                </ul>
                {settings.booksProviderWebsite && (
                  <p className="mt-1">
                    <a
                      href={settings.booksProviderWebsite}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary hover:underline"
                    >
                      {settings.booksProviderWebsite}
                    </a>
                  </p>
                )}
              </div>
            ) : (
              <div>
                <div className="font-medium">Study material list</div>
                <ul className="ml-5 list-disc text-muted-foreground">
                  {settings.studyMaterialItems.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <div className="font-medium">Academic calendar</div>
              <p className="text-muted-foreground">
                Term 1 begins {settings.academicTermStart}. Orientation day:{" "}
                {settings.academicOrientation}.
              </p>
            </div>
            <div className="flex items-start gap-2">
              <Phone className="mt-0.5 size-4 text-primary" />
              <div>
                <div className="font-medium">Contact person</div>
                <p className="text-muted-foreground">
                  <a
                    href={`tel:${settings.schoolPhone.replace(/\s+/g, "")}`}
                    className="text-primary hover:underline"
                  >
                    {settings.schoolPhone}
                  </a>
                  {" · "}
                  <a
                    href={`mailto:${settings.schoolEmail}`}
                    className="text-primary hover:underline"
                  >
                    {settings.schoolEmail}
                  </a>
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {payment && (
          <Card>
            <CardHeader>
              <CardTitle>Payment receipt</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Amount paid" value={formatINR(payment.amount)} />
                <Field label="Receipt no." value={payment.receipt ?? "—"} mono />
                <Field label="Payment ID" value={payment.razorpay_payment_id ?? "—"} mono />
              </div>
              <a
                href={`/api/receipt/${token}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex font-medium text-primary underline underline-offset-4"
              >
                Download / print receipt (PDF)
              </a>
            </CardContent>
          </Card>
        )}
      </div>
    );
  }
}

function InfoCard({
  title,
  tone,
  children,
}: {
  title: string;
  tone: "info" | "success" | "warning";
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <Alert variant={tone}>{children}</Alert>
      </CardContent>
    </Card>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={mono ? "font-mono text-sm" : "text-sm font-medium"}>{value}</div>
    </div>
  );
}

function FieldGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </div>
  );
}
