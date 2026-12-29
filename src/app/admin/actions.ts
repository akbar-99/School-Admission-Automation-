"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import crypto from "node:crypto";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  backfillZoomLink,
  changeBroadwaySectionAfterTransfer,
  handlePaymentCompleted,
  handleSlotBooked,
  notifyExternalAssessmentNeedsResult,
  notifyGradeNeedsAssessment,
  notifyGradeNoLongerNeedsAssessment,
  notifyLeadCreated,
  notifyMissedAssessment,
  notifyOpenSlotAvailable,
  notifyRetestGranted,
  notifySlotReassigned,
  notifySlotTimeChanged,
  notifyTeacherSlotAssigned,
  notifyClassChangeApplied,
  notifyClassChangeCancelled,
  relabelSectionInGoogleSheet,
  removeEnrollmentFromGoogleSheet,
  syncEnrollmentToGoogleSheet,
  syncSectionToBroadway,
  afterAdmissionHold,
  afterAdmissionResume,
} from "@/lib/workflow";
import { academicYearLabel, holdYearOptions, HOLD_REFUSALS, RESUME_REFUSALS } from "@/lib/admission-hold";
import { cancelBroadwayAdmission, removeBroadwaySection } from "@/lib/broadway";
import { releaseAssessmentHold } from "@/lib/assessment-hold";
import { logAudit } from "@/lib/audit";
import { ContactDetailsSchema } from "@/lib/contact-details";
import { config, CURRICULUM_OPTIONS } from "@/lib/config";
import {
  zonedTimeToUtcISO,
  toZonedInputValue,
  zonedYMD,
  zonedWeekday,
  addDays,
  weekStartDateStr,
  ASSESSMENT_WEEK_TIMEZONE,
} from "@/lib/utils";
import { needsAssessment } from "@/lib/assessment";
import { getClassOptions } from "@/lib/classes";
import { classTimingProblem, preferenceFollows } from "@/lib/class-timing";
import { carryTimingPreference } from "@/lib/class-timing-server";
import { getOpenClassChange } from "@/lib/class-change-server";
import {
  classChangeKind,
  curriculumOfGrade,
  describeClass,
  resolveCurriculum,
  type Curriculum,
} from "@/lib/class-change";
import type { Application, Parent } from "@/lib/types";

// Local "YYYY-MM-DDTHH:mm" wall-clock strings (school time) for `weeks`
// weekly occurrences of `weekday` at `time`, starting from the next one at
// or after now.
function weeklyOccurrences(
  weekday: number,
  time: string,
  weeks: number,
  timeZone: string,
): string[] {
  const now = new Date();
  const todayYmd = zonedYMD(now, timeZone);
  const todayWeekday = zonedWeekday(now, timeZone);
  let deltaDays = (weekday - todayWeekday + 7) % 7;
  if (deltaDays === 0 && time <= toZonedInputValue(now, timeZone).slice(11)) {
    deltaDays = 7; // today's occurrence already started
  }
  const first = addDays(todayYmd, deltaDays);
  const pad = (n: number) => String(n).padStart(2, "0");
  return Array.from({ length: weeks }, (_, w) => {
    const { y, m, d } = addDays(first, w * 7);
    return `${y}-${pad(m)}-${pad(d)}T${time}`;
  });
}

// Admin creates one or more assessment slots on a recurring weekday, either
// assigned to a specific teacher (only for a single total slot) or left open
// for any teacher to claim from the pool — e.g. "Monday 8:00 PM, 10 slots,
// repeat 8 weeks" opens 10 slots every Monday for 8 weeks.
const AssessmentSlotSchema = z.object({
  weekday: z.coerce.number().int().min(0).max(6),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Pick a time"),
  duration: z.coerce.number().int().positive().max(240).default(30),
  quantity: z.coerce.number().int().positive().max(50).default(1),
  weeks: z.coerce.number().int().positive().max(26).default(1),
  teacher_id: z.string().uuid("Select a teacher").optional().or(z.literal("")),
});

export async function createAssessmentSlot(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = AssessmentSlotSchema.safeParse({
    weekday: formData.get("weekday"),
    time: formData.get("time"),
    duration: formData.get("duration") ?? 30,
    quantity: formData.get("quantity") ?? 1,
    weeks: formData.get("weeks") ?? 1,
    teacher_id: formData.get("teacher_id") || undefined,
  });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { weekday, time, duration, quantity, weeks, teacher_id } = parsed.data!;
  const total = quantity * weeks;

  if (teacher_id && total > 1) {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent(
          "To open multiple slots at once, leave 'Assign teacher' as Open so teachers can each claim one.",
        ),
    );
  }
  if (total > 200) {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent("That's too many slots at once (max 200). Create in smaller batches."),
    );
  }

  const schoolTz = config.school.timezone;
  const occurrences = weeklyOccurrences(weekday, time, weeks, schoolTz).map((local) => {
    const start = new Date(zonedTimeToUtcISO(local, schoolTz));
    return { start, end: new Date(start.getTime() + duration * 60_000) };
  });

  const admin = createSupabaseAdminClient();
  const rows = occurrences.flatMap(({ start, end }) =>
    Array.from({ length: quantity }, () => ({
      teacher_id: teacher_id || null,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      is_open: true,
    })),
  );
  const { data, error } = await admin.from("assessment_slots").insert(rows).select("id");
  if (error || !data) {
    redirect("/admin/assessments?error=" + encodeURIComponent(error?.message ?? "Could not create slots."));
  }

  // Credit each posted open-pool slot to its week's fair-share ledger —
  // claim_assessment_slot reads this (not a live count) so the weekly cap
  // never shrinks later from bookings or expiry cleanup. Skipped for a
  // direct single-teacher assignment, which never competes in that pool.
  // Bucketed by ASSESSMENT_WEEK_TIMEZONE (not schoolTz) so this always lands
  // on the exact ledger row claim_assessment_slot itself reads, even if
  // SCHOOL_TIMEZONE is ever overridden to a different zone.
  if (!teacher_id) {
    const deltaByWeek = new Map<string, number>();
    for (const { start } of occurrences) {
      const key = weekStartDateStr(start, ASSESSMENT_WEEK_TIMEZONE);
      deltaByWeek.set(key, (deltaByWeek.get(key) ?? 0) + quantity);
    }
    for (const [weekStart, delta] of deltaByWeek) {
      await admin.rpc("increment_weekly_pool_total", { p_week_start: weekStart, p_delta: delta });
    }
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.slot_created",
    entity: "assessment_slot",
    entityId: data[0].id,
    details: {
      teacher_id: teacher_id || null,
      weekday,
      time,
      quantity,
      weeks,
      total,
      slot_ids: data.map((d) => d.id),
    },
  });
  const firstStart = occurrences[0].start.toISOString();
  if (teacher_id) {
    await notifyTeacherSlotAssigned(teacher_id, { starts_at: firstStart });
  } else {
    await notifyOpenSlotAvailable({ starts_at: firstStart }, quantity, weeks);
  }
  revalidatePath("/admin/assessments");
  redirect(
    "/admin/assessments?ok=" +
      encodeURIComponent(
        teacher_id
          ? "Slot created and assigned to the teacher."
          : weeks > 1
            ? `${total} slots created (${quantity} every week for ${weeks} weeks) and opened to the teacher pool.`
            : quantity > 1
              ? `${quantity} slots created and opened to the teacher pool — first to claim each one gets it.`
              : "Slot created and opened to the teacher pool — first to claim it gets it.",
      ),
  );
}

// Admin directly schedules a specific applicant with a teacher at a set time —
// no parent self-booking. The slot is created already booked to the applicant.
const AssignSchema = z.object({
  application_id: z.string().uuid(),
  teacher_id: z.string().uuid("Select a teacher"),
  starts_at: z.string().min(1, "Confirmed time is required"),
  duration: z.coerce.number().int().positive().max(240).default(30),
});

export async function assignAssessment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = AssignSchema.safeParse({
    application_id: formData.get("application_id"),
    teacher_id: formData.get("teacher_id"),
    starts_at: formData.get("starts_at"),
    duration: formData.get("duration") ?? 30,
  });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { application_id, teacher_id, starts_at, duration } = parsed.data!;

  // The confirmed time is entered/shown in school time; store the UTC instant.
  const start = new Date(zonedTimeToUtcISO(starts_at, config.school.timezone));
  if (Number.isNaN(start.getTime()) || start.getTime() < Date.now()) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Choose a future time."));
  }
  const end = new Date(start.getTime() + duration * 60_000);

  const admin = createSupabaseAdminClient();
  const { data: app } = await admin
    .from("applications")
    .select("status, grade_applying")
    .eq("id", application_id)
    .maybeSingle();
  if (!app || !needsAssessment(app.grade_applying ?? "") || app.status !== "FORM_SUBMITTED") {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent("This applicant is no longer awaiting scheduling."),
    );
  }

  // application_id is unique per slot for all time, not just "currently
  // active" — a retest grant (admin_grant_retest) deletes the old FAIL
  // result but deliberately leaves its slot row alone as a historical
  // record, which means the slot's application_id link is still live and
  // would collide here. Detach it (keep the row itself, teacher/time/zoom
  // fields intact, just unlinked) so this applicant can get a new slot.
  await admin.from("assessment_slots").update({ application_id: null }).eq("application_id", application_id);

  // Create the slot already booked to this applicant (unique per application).
  const { data: newSlot, error: slotErr } = await admin
    .from("assessment_slots")
    .insert({
      teacher_id,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      is_open: false,
      application_id,
    })
    .select("id")
    .single();
  if (slotErr || !newSlot) {
    redirect("/admin/assessments?error=" + encodeURIComponent(slotErr?.message ?? "Could not create the slot."));
  }

  // FORM_SUBMITTED -> ASSESSMENT_SCHEDULED (valid transition)
  await admin
    .from("applications")
    .update({ status: "ASSESSMENT_SCHEDULED" })
    .eq("id", application_id)
    .eq("status", "FORM_SUBMITTED");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.assigned",
    entity: "application",
    entityId: application_id,
    details: { teacher_id, starts_at: start.toISOString() },
  });
  // Confirm to parent + assigned teacher + admin.
  await handleSlotBooked(application_id, { id: newSlot!.id, starts_at: start.toISOString(), teacher_id });
  revalidatePath("/admin/assessments");
  redirect(
    "/admin/assessments?ok=" + encodeURIComponent("Assessment scheduled and everyone notified."),
  );
}

const LogExternalAssessmentSchema = z.object({
  application_id: z.string().uuid(),
  teacher_id: z.string().uuid("Select a teacher"),
  starts_at: z.string().min(1, "Pick when it happened"),
});

// Some assessments happen over a Zoom link entirely outside the app (parent
// and teacher coordinated directly) — there's no in-app meeting to create and
// no "your assessment is scheduled" message to send, since it already
// happened. But the result still needs to go through the normal recording
// flow so it's attributed to the teacher who actually conducted it, not
// whichever admin happens to be logged in. This opens a slot tied to the real
// teacher — it shows up on THEIR dashboard under "Assessments to record" —
// without touching Zoom or assignAssessment's future-only/notification path.
export async function logExternalAssessment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = LogExternalAssessmentSchema.safeParse({
    application_id: formData.get("application_id"),
    teacher_id: formData.get("teacher_id"),
    starts_at: formData.get("starts_at"),
  });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { application_id, teacher_id, starts_at } = parsed.data!;

  const start = new Date(zonedTimeToUtcISO(starts_at, config.school.timezone));
  if (Number.isNaN(start.getTime())) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Invalid date/time."));
  }
  const end = new Date(start.getTime() + 60 * 60_000);

  const admin = createSupabaseAdminClient();
  const { data: app } = await admin
    .from("applications")
    .select("status, grade_applying")
    .eq("id", application_id)
    .maybeSingle();
  if (!app || !needsAssessment(app.grade_applying ?? "") || app.status !== "FORM_SUBMITTED") {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent("This applicant is no longer awaiting scheduling."),
    );
  }

  // See the matching comment in assignAssessment above — a retest grant
  // leaves its old slot's application_id link live, which would collide
  // with the unique-per-application index. Detach it first.
  await admin.from("assessment_slots").update({ application_id: null }).eq("application_id", application_id);

  // Create the slot already booked to this applicant, same as assignAssessment —
  // but no zoom_* fields (no meeting was ever created in-app), and reminders
  // pre-marked sent so the 10-min/2h cron jobs never try to remind anyone
  // about an assessment that's already over.
  const { data: newSlot, error: slotErr } = await admin
    .from("assessment_slots")
    .insert({
      teacher_id,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      is_open: false,
      application_id,
      reminder_sent: true,
      reminder_2h_sent: true,
      confirmed_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (slotErr || !newSlot) {
    redirect("/admin/assessments?error=" + encodeURIComponent(slotErr?.message ?? "Could not log it."));
  }

  // FORM_SUBMITTED -> ASSESSMENT_SCHEDULED (valid transition, same as assignAssessment).
  await admin
    .from("applications")
    .update({ status: "ASSESSMENT_SCHEDULED" })
    .eq("id", application_id)
    .eq("status", "FORM_SUBMITTED");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.logged_external",
    entity: "application",
    entityId: application_id,
    details: { teacher_id, starts_at: start.toISOString() },
  });

  const { data: appRow } = await admin.from("applications").select("*").eq("id", application_id).maybeSingle();
  if (appRow) await notifyExternalAssessmentNeedsResult(teacher_id, appRow as Application);

  revalidatePath("/admin/assessments");
  redirect(
    "/admin/assessments?ok=" +
      encodeURIComponent("Logged — now on the teacher's dashboard to record the result."),
  );
}

// Move a slot (claimed-but-unbooked, or already booked) to a different
// teacher — e.g. the assigned teacher reported they can't attend. For a
// booked slot the Zoom meeting is regenerated under the new teacher and the
// parent is notified with the refreshed link.
const ReassignSchema = z.object({
  slot_id: z.string().uuid(),
  teacher_id: z.string().uuid("Select a teacher"),
});

const RescheduleSlotTimeSchema = z.object({
  slot_id: z.string().uuid(),
  starts_at: z.string().min(1, "Pick a time"),
});

// Moves an already-created slot's own time — distinct from assignAssessment
// (which creates a brand-new slot) and rescheduleMissedAssessment (which
// releases a slot back to the open pool entirely). Keeps the slot's original
// duration rather than asking for it again. A parent's earlier confirmation
// and any reminders already sent were for the old time, so both get cleared
// here — the usual reminder cron picks the slot back up fresh for whenever
// the new time is.
export async function rescheduleSlotTime(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = RescheduleSlotTimeSchema.safeParse({
    slot_id: formData.get("slot_id"),
    starts_at: formData.get("starts_at"),
  });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { slot_id, starts_at } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: slot } = await admin
    .from("assessment_slots")
    .select("id, starts_at, ends_at, teacher_id, application_id")
    .eq("id", slot_id)
    .maybeSingle();
  if (!slot) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Slot not found."));
  }

  const newStart = new Date(zonedTimeToUtcISO(starts_at, config.school.timezone));
  if (Number.isNaN(newStart.getTime()) || newStart.getTime() < Date.now()) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Choose a future time."));
  }
  const durationMs = new Date(slot!.ends_at).getTime() - new Date(slot!.starts_at).getTime();
  const newEnd = new Date(newStart.getTime() + durationMs);
  const oldStartsAt = slot!.starts_at;

  const { error } = await admin
    .from("assessment_slots")
    .update({
      starts_at: newStart.toISOString(),
      ends_at: newEnd.toISOString(),
      confirmed_at: null,
      reminder_sent: false,
      reminder_2h_sent: false,
    })
    .eq("id", slot_id);
  if (error) {
    redirect("/admin/assessments?error=" + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.slot_time_changed",
    entity: "assessment_slot",
    entityId: slot_id,
    details: { from: oldStartsAt, to: newStart.toISOString() },
  });

  await notifySlotTimeChanged({
    teacherId: slot!.teacher_id,
    applicationId: slot!.application_id,
    oldStartsAt,
    newStartsAt: newStart.toISOString(),
  });

  revalidatePath("/admin/assessments");
  revalidatePath("/teacher");
  redirect("/admin/assessments?ok=" + encodeURIComponent("Assessment time updated and everyone notified."));
}

export async function reassignSlotTeacher(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = ReassignSchema.safeParse({
    slot_id: formData.get("slot_id"),
    teacher_id: formData.get("teacher_id"),
  });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { slot_id, teacher_id: newTeacherId } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: slot } = await admin
    .from("assessment_slots")
    .select("id, teacher_id, starts_at, application_id")
    .eq("id", slot_id)
    .maybeSingle();
  if (!slot) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Slot not found."));
  }
  // The teacher who reported "can't attend" became available again after
  // all — picking them back out of the same dropdown (see
  // src/app/admin/assessments/page.tsx's "(available again)" option) just
  // clears the unavailable flags and leaves everything else untouched: the
  // teacher was never actually removed from the slot, so there's no new
  // host to notify and no Zoom meeting to regenerate.
  if (slot!.teacher_id === newTeacherId) {
    await admin
      .from("assessment_slots")
      .update({ unavailable_reported: false, unavailable_reported_at: null, unavailable_escalated: false })
      .eq("id", slot_id);

    await logAudit({
      actorId: profile.id,
      actorRole: profile.role,
      action: "assessment.slot_reassignment_resolved",
      entity: "assessment_slot",
      entityId: slot_id,
      details: { teacher_id: newTeacherId },
    });

    revalidatePath("/admin/assessments");
    revalidatePath("/teacher");
    redirect("/admin/assessments?ok=" + encodeURIComponent("Kept on the same teacher — marked available again."));
  }

  await admin
    .from("assessment_slots")
    .update({
      teacher_id: newTeacherId,
      claimed_by_teacher: false, // admin-assigned, not self-claimed
      unavailable_reported: false,
      unavailable_reported_at: null,
      unavailable_escalated: false,
      // Force the Zoom meeting to regenerate under the new host.
      ...(slot!.application_id
        ? {
            zoom_meeting_id: null,
            zoom_join_url: null,
            zoom_start_url: null,
            zoom_passcode: null,
            zoom_created_at: null,
          }
        : {}),
    })
    .eq("id", slot_id);

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.slot_reassigned",
    entity: "assessment_slot",
    entityId: slot_id,
    details: { from_teacher_id: slot!.teacher_id, to_teacher_id: newTeacherId },
  });

  await notifySlotReassigned({
    slotStartsAt: slot!.starts_at,
    oldTeacherId: slot!.teacher_id,
    newTeacherId,
    applicationId: slot!.application_id,
  });

  revalidatePath("/admin/assessments");
  revalidatePath("/teacher");
  redirect("/admin/assessments?ok=" + encodeURIComponent("Slot reassigned and everyone notified."));
}

// Resolve a no-show: the parent booked and confirmed, but the slot's own
// start time has passed with no result ever recorded. Releases the slot
// (same reset as the parent's own "Need to reschedule?", but without the
// TOO_LATE guard that only makes sense for a parent backing out at/after
// their own slot time) and sends the parent a fresh link to pick a new one.
const RescheduleMissedSchema = z.object({ application_id: z.string().uuid() });

export async function rescheduleMissedAssessment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = RescheduleMissedSchema.safeParse({ application_id: formData.get("application_id") });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Invalid request."));
  }
  const { application_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: result, error } = await admin.rpc("admin_release_missed_slot", {
    p_application: application_id,
  });
  if (error) {
    redirect("/admin/assessments?error=" + encodeURIComponent(error.message));
  }
  const r = result as { status: string; slot_id?: string; teacher_id?: string | null; starts_at?: string };
  if (r.status === "NOT_FOUND") {
    redirect("/admin/assessments?error=" + encodeURIComponent("No booked slot found for this applicant."));
  }
  if (r.status === "NOT_SCHEDULED") {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent("This applicant's assessment already has an outcome recorded — nothing to release."),
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.reschedule_missed_assessment",
    entity: "application",
    entityId: application_id,
    details: { slot_id: r.slot_id, starts_at: r.starts_at },
  });

  await notifyMissedAssessment(application_id, { starts_at: r.starts_at! });

  revalidatePath("/admin/assessments");
  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/teacher");
  redirect("/admin/assessments?ok=" + encodeURIComponent("Slot released — the parent's been sent a new link to pick a time."));
}

// Cancel a booked assessment that HASN'T happened yet — the admin's own call
// (e.g. a wrong/duplicate booking, or the applicant asked to pause), as
// opposed to rescheduleMissedAssessment above, which is specifically for a
// no-show after the fact and tells the parent "we noticed you missed it."
// Deliberately silent: no message to the parent, teacher, or lead creator —
// the applicant just drops back into "awaiting scheduling" (FORM_SUBMITTED)
// as a quiet pending state, since they may still want the assessment later.
// Reuses the same release RPC as the missed-assessment path — its guard is
// purely on application status, not on whether the slot's time has passed.
const CancelScheduledSchema = z.object({ application_id: z.string().uuid() });

export async function cancelScheduledAssessment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = CancelScheduledSchema.safeParse({ application_id: formData.get("application_id") });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Invalid request."));
  }
  const { application_id } = parsed.data!;
  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "CANCEL") {
    redirect("/admin/assessments?error=" + encodeURIComponent('Type "CANCEL" to confirm.'));
  }

  const admin = createSupabaseAdminClient();
  const { data: result, error } = await admin.rpc("admin_release_missed_slot", {
    p_application: application_id,
  });
  if (error) {
    redirect("/admin/assessments?error=" + encodeURIComponent(error.message));
  }
  const r = result as { status: string; slot_id?: string; starts_at?: string };
  if (r.status === "NOT_FOUND") {
    redirect("/admin/assessments?error=" + encodeURIComponent("No booked slot found for this applicant."));
  }
  if (r.status === "NOT_SCHEDULED") {
    redirect(
      "/admin/assessments?error=" +
        encodeURIComponent("This applicant's assessment already has an outcome recorded — nothing to cancel."),
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.cancelled_scheduled_assessment",
    entity: "application",
    entityId: application_id,
    details: { slot_id: r.slot_id, starts_at: r.starts_at },
  });

  revalidatePath("/admin/assessments");
  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/teacher");
  redirect("/admin/assessments?ok=" + encodeURIComponent("Assessment cancelled — back in the awaiting-scheduling list."));
}

// Corrects a parent's mis-picked class before the application has been
// assigned a section — e.g. an assessment was conducted against the wrong
// grade and no result is recorded yet. Once a section is assigned, the
// grade and section can drift apart, so this is blocked from that point on;
// use Sections → Transfer to move an already-sectioned applicant instead.
const UpdateGradeSchema = z.object({
  application_id: z.string().uuid(),
  grade_applying: z.string().trim().min(1, "Pick a class."),
});

export async function updateApplicationGrade(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = UpdateGradeSchema.safeParse({
    application_id: applicationId,
    grade_applying: formData.get("grade_applying"),
  });
  if (!parsed.success) {
    redirect(
      `/admin/applications/${applicationId}?error=` + encodeURIComponent(parsed.error.issues[0].message),
    );
  }
  const { application_id, grade_applying } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin
    .from("applications")
    .select("grade_applying, section_id, status")
    .eq("id", application_id)
    .maybeSingle();
  if (!appRow) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent("Application not found."));
  }
  if (appRow!.section_id) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant is already assigned to a section — use Sections → Transfer instead."),
    );
  }
  if (appRow!.grade_applying === grade_applying) {
    redirect(`/admin/applications/${application_id}?ok=` + encodeURIComponent("No change."));
  }
  // Once assessed, a plain label swap would keep the old class's result and
  // curriculum — "Change class" re-assesses for the new class instead.
  const [{ count: resultCount }, openChange] = await Promise.all([
    admin
      .from("assessment_results")
      .select("id", { count: "exact", head: true })
      .eq("application_id", application_id),
    getOpenClassChange(application_id),
  ]);
  if (openChange) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("A class change is in progress — cancel it first if the class needs to be different."),
    );
  }
  if ((resultCount ?? 0) > 0) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant has already been assessed — use Change class, so they're assessed for the new class."),
    );
  }

  // The new grade can require an assessment the old one didn't (e.g. "KG 1"
  // -> "KG 2" — only KG 1 is exempt). The parent's own slot-booking UI and
  // the admin assignAssessment action both hard-require status ===
  // "FORM_SUBMITTED", so an application that already moved past that stage
  // (DETAILS_PENDING, AGREEMENT_SENT) needs to be rolled back to it here, or
  // the parent would be stuck with no way to ever book an assessment. Once
  // a payment attempt has actually started, rolling status back is too risky
  // to do silently (it would desync from real payment/order history), so
  // that case is blocked with a clear message instead of handled
  // automatically.
  const wasAssessmentNeeded = needsAssessment(appRow!.grade_applying ?? "");
  const nowAssessmentNeeded = needsAssessment(grade_applying);
  const newlyNeedsAssessment = !wasAssessmentNeeded && nowAssessmentNeeded;
  const newlyExemptFromAssessment = wasAssessmentNeeded && !nowAssessmentNeeded;
  const PAYMENT_TOUCHED_STATUSES = ["PAYMENT_PENDING", "PAYMENT_COMPLETED", "PAYMENT_FAILED", "ABANDONED", "NEEDS_ADMIN"];
  if (newlyNeedsAssessment && PAYMENT_TOUCHED_STATUSES.includes(appRow!.status)) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent(
          "This class now requires an assessment, but the applicant already has payment activity on file — this needs manual handling rather than an automatic class change.",
        ),
    );
  }
  const needsStatusReset = newlyNeedsAssessment && appRow!.status !== "FORM_SUBMITTED";
  // Only these two statuses mean "stuck waiting on an assessment that no
  // longer applies" — anything later either already has a real recorded
  // result (ASSESSMENT_COMPLETED onward) or has already moved forward on
  // its own, so there's nothing to release/unstick.
  const needsAssessmentRelease =
    newlyExemptFromAssessment && ["FORM_SUBMITTED", "ASSESSMENT_SCHEDULED"].includes(appRow!.status);

  if (needsStatusReset) {
    // Rolling status back to FORM_SUBMITTED is a backward move the normal
    // forward-only status-transition trigger rejects outright — this RPC
    // carries the same bypass escape hatch enroll_application and
    // admin_release_missed_slot already use for their own legitimate
    // out-of-order transitions (see 0071).
    const { data: result, error } = await admin.rpc("admin_correct_grade_needs_assessment", {
      p_application: application_id,
      p_grade: grade_applying,
    });
    if (error) {
      redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
    }
    const r = result as { status: string };
    if (r.status !== "OK") {
      redirect(
        `/admin/applications/${application_id}?error=` +
          encodeURIComponent("Could not update class — the applicant's state changed, please refresh and retry."),
      );
    }
  } else if (needsAssessmentRelease) {
    // Releases any booked slot (so it stops showing as a stale "Missed"/
    // upcoming row for an assessment this applicant no longer needs) and
    // moves status to DETAILS_PENDING, same destination a fresh KG 1
    // submission reaches immediately (see 0072).
    const { data: result, error } = await admin.rpc("admin_correct_grade_no_longer_needs_assessment", {
      p_application: application_id,
      p_grade: grade_applying,
    });
    if (error) {
      redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
    }
    const r = result as { status: string };
    if (r.status !== "OK") {
      redirect(
        `/admin/applications/${application_id}?error=` +
          encodeURIComponent("Could not update class — the applicant's state changed, please refresh and retry."),
      );
    }
  } else {
    const { error } = await admin
      .from("applications")
      .update({ grade_applying })
      .eq("id", application_id);
    if (error) {
      redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
    }
  }

  // STD n is CBSE and STAGE n is Cambridge, so switching between them is
  // also a curriculum switch — keep both curriculum fields in step (KG
  // classes exist in both curricula and leave it unchanged).
  const impliedCurriculum = curriculumOfGrade(grade_applying);
  if (impliedCurriculum) {
    await admin.from("applications").update({ preferred_curriculum: impliedCurriculum }).eq("id", application_id);
    const { data: withStudent } = await admin
      .from("applications")
      .select("student_id")
      .eq("id", application_id)
      .maybeSingle();
    if (withStudent?.student_id) {
      await admin.from("students").update({ curriculum: impliedCurriculum }).eq("id", withStudent.student_id);
    }
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.update_application_grade",
    entity: "application",
    entityId: application_id,
    details: {
      from: appRow!.grade_applying,
      to: grade_applying,
      curriculum: impliedCurriculum,
      status_reset_to_form_submitted: needsStatusReset,
      assessment_slot_released: needsAssessmentRelease,
    },
  });

  if (needsStatusReset) {
    await notifyGradeNeedsAssessment(application_id, grade_applying);
  }
  if (needsAssessmentRelease) {
    await notifyGradeNoLongerNeedsAssessment(application_id);
  }

  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/assessments");
  redirect(
    `/admin/applications/${application_id}?ok=` +
      encodeURIComponent(
        needsStatusReset
          ? "Class updated — this now requires an assessment, so the applicant was moved back to awaiting assessment scheduling."
          : needsAssessmentRelease
            ? "Class updated — this no longer requires an assessment, so any booked slot was released and the applicant can continue with their remaining details."
            : "Class updated.",
      ),
  );
}

// ---------------------------------------------------------------------------
// "Change class" after an assessment — the other curriculum, or one class up
// (start_class_change, 0085). The parent's details are kept; the old result
// is kept as history; the applicant takes an assessment for the new class
// (none for KG 1) and the change lands automatically when it's recorded
// (finish_class_change, called from handleAssessmentResult). Phase 1: only
// before any payment and before a section is assigned.
// ---------------------------------------------------------------------------
const StartClassChangeSchema = z.object({
  application_id: z.string().uuid(),
  to_grade: z.string().trim().min(1, "Pick the new class."),
  kg_curriculum: z.enum(CURRICULUM_OPTIONS).optional().or(z.literal("")),
  reason: z.string().trim().max(300).optional(),
});

const CLASS_CHANGE_REFUSALS: Record<string, string> = {
  NOT_FOUND: "Application not found.",
  ALREADY_SECTIONED:
    "This applicant is already enrolled in a section — changing class after enrolment isn't available yet (phase 2).",
  INVALID_STATUS:
    "Change class is for applicants who have been assessed but haven't paid yet. Before the assessment, just use the Class / grade box.",
  PAYMENT_STARTED:
    "A payment has already been started for this applicant — changing class after payment isn't available yet (phase 2).",
  CHANGE_OPEN: "A class change is already in progress for this applicant — finish or cancel it first.",
  BAD_GRADE: "Pick the new class.",
  NO_CHANGE: "That's the same class and curriculum the applicant already has.",
};

export async function startClassChange(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const back = (msg: string, type: "ok" | "error") =>
    redirect(`/admin/applications/${applicationId}?${type}=` + encodeURIComponent(msg));

  const parsed = StartClassChangeSchema.safeParse({
    application_id: applicationId,
    to_grade: formData.get("to_grade"),
    kg_curriculum: formData.get("kg_curriculum") ?? "",
    reason: formData.get("reason") ?? undefined,
  });
  if (!parsed.success) back(parsed.error.issues[0].message, "error");
  const input = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin
    .from("applications")
    .select("grade_applying, preferred_curriculum, student_id")
    .eq("id", input.application_id)
    .maybeSingle();
  if (!appRow) back("Application not found.", "error");
  const studentCurriculum = appRow!.student_id
    ? ((await admin.from("students").select("curriculum").eq("id", appRow!.student_id).maybeSingle()).data
        ?.curriculum as string | null | undefined) ?? null
    : null;

  const available = await getClassOptions();
  const toGrade = available.find((g) => g.replace(/\s+/g, "").toLowerCase() === input.to_grade.replace(/\s+/g, "").toLowerCase());
  if (!toGrade) back(`"${input.to_grade}" isn't one of the school's classes.`, "error");
  const toCurriculum = resolveCurriculum(toGrade!, (input.kg_curriculum || null) as Curriculum | null);
  if (!toCurriculum) back("Pick the curriculum (CBSE or Cambridge) for the KG class.", "error");

  const fromGrade = appRow!.grade_applying ?? "";
  const fromCurriculum =
    curriculumOfGrade(fromGrade) ?? ((studentCurriculum ?? appRow!.preferred_curriculum) as Curriculum | null);
  const kind = classChangeKind(
    { grade: fromGrade, curriculum: fromCurriculum },
    { grade: toGrade!, curriculum: toCurriculum },
    available,
  );
  const toNeedsAssessment = needsAssessment(toGrade!);

  const { data, error } = await admin.rpc("start_class_change", {
    p_application: input.application_id,
    p_to_grade: toGrade,
    p_to_curriculum: toCurriculum,
    p_kind: kind,
    p_needs_assessment: toNeedsAssessment,
    p_reason: input.reason ?? null,
    p_actor: profile.id,
  });
  if (error) back(`Could not start the class change: ${error.message}`, "error");
  const r = data as { status: string; change_id?: string; target_status?: string };
  if (r.status !== "STARTED" && r.status !== "APPLIED") {
    back(CLASS_CHANGE_REFUSALS[r.status] ?? `Could not start the class change (${r.status}).`, "error");
  }

  const toLabel = describeClass({ grade: toGrade!, curriculum: toCurriculum });
  const fromLabel = describeClass({ grade: fromGrade, curriculum: fromCurriculum });
  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: r.status === "APPLIED" ? "admin.class_change_applied" : "admin.class_change_started",
    entity: "application",
    entityId: input.application_id,
    details: { change_id: r.change_id, kind, from: fromLabel, to: toLabel, reason: input.reason || null },
  });

  if (r.status === "STARTED") {
    await notifyGradeNeedsAssessment(input.application_id, toLabel);
  } else {
    await notifyClassChangeApplied(input.application_id, r.target_status ?? "", toCurriculum);
  }

  revalidatePath(`/admin/applications/${input.application_id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/assessments");
  back(
    r.status === "STARTED"
      ? `Class change to ${toLabel} started. The parent has been asked to book the assessment for the new class; the change applies automatically when it's passed.`
      : `Class changed to ${toLabel}. No assessment is needed for this class, so the applicant continues straight away.`,
    "ok",
  );
}

export async function cancelClassChange(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const back = (msg: string, type: "ok" | "error") =>
    redirect(`/admin/applications/${applicationId}?${type}=` + encodeURIComponent(msg));
  if (!z.string().uuid().safeParse(applicationId).success) back("Invalid application.", "error");

  const open = await getOpenClassChange(applicationId);
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("cancel_class_change", {
    p_application: applicationId,
    p_actor: profile.id,
  });
  if (error) back(`Could not cancel the class change: ${error.message}`, "error");
  const r = data as { status: string; change_id?: string };
  if (r.status !== "CANCELLED") {
    back(
      r.status === "NO_OPEN_CHANGE"
        ? "There's no class change in progress."
        : r.status === "INVALID_STATUS"
          ? "The new assessment has already been recorded, so the change can no longer be cancelled."
          : `Could not cancel the class change (${r.status}).`,
      "error",
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.class_change_cancelled",
    entity: "application",
    entityId: applicationId,
    details: { change_id: r.change_id, to: open?.to_grade ?? null, back_to: open?.from_grade ?? null },
  });
  if (open) await notifyClassChangeCancelled(applicationId, open);

  revalidatePath(`/admin/applications/${applicationId}`);
  revalidatePath("/admin");
  revalidatePath("/admin/assessments");
  revalidatePath("/teacher");
  back("Class change cancelled — the applicant is back exactly where they were.", "ok");
}

const UpdateStudentDetailsSchema = z.object({
  application_id: z.string().uuid(),
  full_name: z.string().trim().min(2, "Student's name is required"),
  dob: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "A valid date of birth is required"),
  gender: z.enum(["male", "female", "other"]).optional().or(z.literal("")),
  previous_school: z.string().trim().optional(),
  country_of_residence: z.string().trim().optional(),
  pen_number: z.string().trim().optional(),
  current_address: z.string().trim().optional(),
  permanent_address: z.string().trim().optional(),
});

// Corrects a student's own profile fields (name, DOB, gender, etc.) — there
// was previously no way to fix a parent's data-entry mistake here (e.g. a
// wrong date of birth) once the application moved past the early marketing
// edit stage (updateLeadDetails, src/app/marketing/actions.ts, which is
// locked down once a section is assigned). Admin/COO only, and deliberately
// doesn't touch grade/curriculum/section — those have their own guarded
// flow (updateApplicationGrade above) with assessment/status implications
// this simple field edit shouldn't risk disturbing.
export async function updateStudentDetails(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = UpdateStudentDetailsSchema.safeParse({
    application_id: applicationId,
    full_name: formData.get("full_name"),
    dob: formData.get("dob"),
    gender: formData.get("gender"),
    previous_school: formData.get("previous_school"),
    country_of_residence: formData.get("country_of_residence"),
    pen_number: formData.get("pen_number"),
    current_address: formData.get("current_address"),
    permanent_address: formData.get("permanent_address"),
  });
  if (!parsed.success) {
    redirect(`/admin/applications/${applicationId}?error=` + encodeURIComponent(parsed.error.issues[0].message));
  }
  const input = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin
    .from("applications")
    .select("student_id")
    .eq("id", input.application_id)
    .maybeSingle();
  if (!appRow?.student_id) {
    redirect(
      `/admin/applications/${input.application_id}?error=` +
        encodeURIComponent("This applicant doesn't have a student record yet."),
    );
  }

  const { data: before } = await admin
    .from("students")
    .select("full_name, dob, gender, previous_school, country_of_residence, pen_number, current_address, permanent_address")
    .eq("id", appRow!.student_id)
    .maybeSingle();

  const { error } = await admin
    .from("students")
    .update({
      full_name: input.full_name,
      dob: input.dob,
      gender: input.gender || null,
      previous_school: input.previous_school || null,
      country_of_residence: input.country_of_residence || null,
      pen_number: input.pen_number || null,
      current_address: input.current_address || null,
      permanent_address: input.permanent_address || null,
    })
    .eq("id", appRow!.student_id);
  if (error) {
    redirect(`/admin/applications/${input.application_id}?error=` + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.update_student_details",
    entity: "student",
    entityId: appRow!.student_id,
    details: { before, after: input },
  });

  revalidatePath(`/admin/applications/${input.application_id}`);
  redirect(`/admin/applications/${input.application_id}?ok=` + encodeURIComponent("Student details updated."));
}

// Corrects how the family is reached, at any stage. parents.phone is the one
// number used for WhatsApp and calls. As in updateLeadDetails (marketing), the
// first number a contactless DM lead gets also sends the admission link.
export async function updateContactDetails(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const back = (message: string, kind: "error" | "ok" = "error"): never =>
    redirect(`/admin/applications/${applicationId}?${kind}=` + encodeURIComponent(message));

  const parsed = ContactDetailsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) back(parsed.error!.issues[0].message);
  const input = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin.from("applications").select("*").eq("id", input.application_id).maybeSingle();
  if (!appRow) back("Application not found.");
  const app = appRow as Application;
  // Broadway uses the email as the family's sign-in.
  if (app.section_id && !input.email) back("An enrolled applicant needs an email.");

  const [{ data: parentBefore }, { data: studentBefore }] = await Promise.all([
    admin.from("parents").select("full_name, phone, email").eq("id", app.parent_id).maybeSingle(),
    app.student_id
      ? admin
          .from("students")
          .select("father_name, father_phone, mother_name, mother_phone")
          .eq("id", app.student_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  if (!parentBefore) back("This applicant has no parent record.");

  const { data: parent, error } = await admin
    .from("parents")
    .update({ full_name: input.parent_name, phone: input.phone, email: input.email })
    .eq("id", app.parent_id)
    .select("*")
    .single();
  if (error || !parent) back(error?.message ?? "Could not save the contact details.");

  // Only when the form showed these fields: a student record created while it
  // was open must not be blanked.
  const studentAfter =
    app.student_id && formData.has("father_phone")
      ? {
          father_name: input.father_name,
          father_phone: input.father_phone,
          mother_name: input.mother_name,
          mother_phone: input.mother_phone,
        }
      : null;
  const { error: studentError } = studentAfter
    ? await admin.from("students").update(studentAfter).eq("id", app.student_id!)
    : { error: null };

  const sendLink = !parentBefore!.phone && app.status === "LEAD_CREATED" && !app.withdrawn_at;
  if (sendLink) await notifyLeadCreated(app, parent as Parent);

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.update_contact_details",
    entity: "application",
    entityId: app.id,
    details: {
      before: { ...parentBefore, ...studentBefore },
      after: {
        full_name: input.parent_name,
        phone: input.phone,
        email: input.email,
        ...(studentError ? {} : studentAfter),
      },
    },
  });

  revalidatePath(`/admin/applications/${app.id}`);
  revalidatePath("/admin");
  revalidatePath("/marketing");
  if (studentError) back(`WhatsApp number and email saved, but not the father's and mother's details: ${studentError.message}`);
  back(sendLink ? "Contact details saved, and the admission link was sent to the parent." : "Contact details updated.", "ok");
}

// Reassigns which staff member a lead is attributed to (applications.created_by)
// — every marketing stat (Team dashboard, performance report, conversion
// rate) is grouped by this field, so a lead logged under the wrong person
// (e.g. two staff sharing the same display name, or a lead entered on
// someone else's behalf) throws off both people's numbers until corrected.
const ReassignLeadOwnerSchema = z.object({
  application_id: z.string().uuid(),
  created_by: z.string().uuid(),
});

export async function reassignLeadOwner(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = ReassignLeadOwnerSchema.safeParse({
    application_id: applicationId,
    created_by: formData.get("created_by"),
  });
  if (!parsed.success) {
    redirect(
      `/admin/applications/${applicationId}?error=` + encodeURIComponent(parsed.error.issues[0].message),
    );
  }
  const { application_id, created_by } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin
    .from("applications")
    .select("created_by")
    .eq("id", application_id)
    .maybeSingle();
  if (!appRow) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent("Application not found."));
  }
  if (appRow!.created_by === created_by) {
    redirect(`/admin/applications/${application_id}?ok=` + encodeURIComponent("No change."));
  }

  const { data: newOwner } = await admin
    .from("users")
    .select("id, disabled")
    .eq("id", created_by)
    .maybeSingle();
  if (!newOwner || newOwner.disabled) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("That staff member isn't available — check Staff for an active account."),
    );
  }

  const { error } = await admin.from("applications").update({ created_by }).eq("id", application_id);
  if (error) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.reassign_lead_owner",
    entity: "application",
    entityId: application_id,
    details: { from: appRow!.created_by, to: created_by },
  });

  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/admin/team");
  revalidatePath(`/admin/team/${created_by}`);
  if (appRow!.created_by) revalidatePath(`/admin/team/${appRow!.created_by}`);
  redirect(`/admin/applications/${application_id}?ok=` + encodeURIComponent("Lead owner updated."));
}

// A failed assessment always rejects an applicant outright (no path from a
// teacher's "please retest" remark to an actual retest) — this reopens a
// REJECTED applicant for a fresh assessment. See 0073 for why this needs a
// bypass RPC rather than a plain status update.
const GrantRetestSchema = z.object({ application_id: z.string().uuid() });

export async function grantRetest(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = GrantRetestSchema.safeParse({ application_id: applicationId });
  if (!parsed.success) {
    redirect(`/admin/applications/${applicationId}?error=` + encodeURIComponent("Invalid request."));
  }
  const { application_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: result, error } = await admin.rpc("admin_grant_retest", { p_application: application_id });
  if (error) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
  }
  const r = result as { status: string; previous_outcome?: string; previous_remarks?: string | null };
  if (r.status === "NOT_FOUND") {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent("Application not found."));
  }
  if (r.status === "INVALID_STATUS") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant isn't currently marked not eligible — nothing to retest."),
    );
  }
  if (r.status === "ALREADY_SECTIONED") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant is already assigned to a section."),
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.grant_retest",
    entity: "application",
    entityId: application_id,
    details: { previous_outcome: r.previous_outcome, previous_remarks: r.previous_remarks },
  });

  await notifyRetestGranted(application_id);

  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/assessments");
  redirect(
    `/admin/applications/${application_id}?ok=` +
      encodeURIComponent("Retest granted — the parent's been invited to pick a new assessment time."),
  );
}

// A child held after their assessment (0090) is ready — continue the
// admission from the result already on file.
export async function bringBackAssessmentHold(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = z.string().uuid().safeParse(formData.get("application_id"));
  if (!parsed.success) redirect("/admin/on-hold");
  const applicationId = parsed.data!;
  const problem = await releaseAssessmentHold(applicationId, profile, null);
  if (problem) redirect(`/admin/applications/${applicationId}?error=` + encodeURIComponent(problem));
  revalidatePath(`/admin/applications/${applicationId}`);
  revalidatePath("/admin/on-hold");
  revalidatePath("/admin");
  redirect(
    `/admin/applications/${applicationId}?ok=` +
      encodeURIComponent("Marked ready — the parent has been asked to complete the admission."),
  );
}

// Records an admission fee paid outside Razorpay entirely (e.g. a direct
// bank transfer) and runs it through the exact same enrollment pipeline a
// real online payment triggers. See 0074 for why this needs a bypass RPC.
const RecordManualPaymentSchema = z.object({
  application_id: z.string().uuid(),
  amount_rupees: z.coerce.number().positive("Enter the amount received."),
  reference: z.string().trim().min(1, "Add a reference (bank ref., UTR, receipt no., etc.)."),
});

export async function recordManualPayment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = RecordManualPaymentSchema.safeParse({
    application_id: applicationId,
    amount_rupees: formData.get("amount_rupees"),
    reference: formData.get("reference"),
  });
  if (!parsed.success) {
    redirect(`/admin/applications/${applicationId}?error=` + encodeURIComponent(parsed.error.issues[0].message));
  }
  const { application_id, amount_rupees, reference } = parsed.data!;
  const amountPaise = Math.round(amount_rupees * 100);

  const admin = createSupabaseAdminClient();
  const { data: result, error } = await admin.rpc("admin_record_manual_payment", {
    p_application: application_id,
    p_amount_paise: amountPaise,
    p_reference: reference,
  });
  if (error) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
  }
  const r = result as { status: string; payment_id?: string };
  if (r.status === "NOT_FOUND") {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent("Application not found."));
  }
  if (r.status === "INVALID_STATUS") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant isn't awaiting payment — check their current status."),
    );
  }
  if (r.status === "ALREADY_SECTIONED") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This applicant is already enrolled."),
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.record_manual_payment",
    entity: "application",
    entityId: application_id,
    details: { amount_paise: amountPaise, reference, payment_id: r.payment_id },
  });

  // Same pipeline a real Razorpay payment triggers — enrollment, admission
  // number, receipt/welcome notifications, Broadway and Sheets sync.
  await handlePaymentCompleted(application_id);

  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/payments");
  redirect(
    `/admin/applications/${application_id}?ok=` +
      encodeURIComponent("Payment recorded — enrollment is underway."),
  );
}

// Payment completion normally enrolls the applicant automatically
// (handlePaymentCompleted -> enroll_application), but that call can fail
// silently (e.g. a transient DB/network blip) and nothing retries it on its
// own — the application is left stuck at PAYMENT_COMPLETED with no section
// or admission number even though the parent already paid. Safe to re-run:
// enroll_application checks for an existing admission_number first and is a
// no-op if one's already set, so this can never double-enroll.
const RetryEnrollmentSchema = z.object({ application_id: z.string().uuid() });

export async function retryEnrollment(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const parsed = RetryEnrollmentSchema.safeParse({ application_id: applicationId });
  if (!parsed.success) {
    redirect(`/admin/applications/${applicationId}?error=` + encodeURIComponent("Invalid request."));
  }
  const { application_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: appRow } = await admin
    .from("applications")
    .select("status")
    .eq("id", application_id)
    .maybeSingle();
  if (!appRow) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent("Application not found."));
  }
  if (!["PAYMENT_COMPLETED", "NEEDS_ADMIN"].includes(appRow!.status)) {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent(`Not awaiting enrollment (current status: ${appRow!.status}).`),
    );
  }

  const result = await handlePaymentCompleted(application_id);

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.retry_enrollment",
    entity: "application",
    entityId: application_id,
    details: { result },
  });

  revalidatePath(`/admin/applications/${application_id}`);
  revalidatePath("/admin");

  if (result.status === "ERROR") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("Enrollment failed again — check server logs for the underlying error."),
    );
  }
  if (result.status === "NEEDS_ADMIN") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("No open section for this grade — needs a manual seat allocation."),
    );
  }
  if (result.status === "ON_HOLD") {
    redirect(
      `/admin/applications/${application_id}?error=` +
        encodeURIComponent("This admission is on hold for a later year — use Bring back instead."),
    );
  }
  redirect(`/admin/applications/${application_id}?ok=` + encodeURIComponent("Enrolled."));
}

// Backfill a Zoom meeting for a booked assessment that doesn't have one yet
// (e.g. it was booked before Zoom was configured). Idempotent, notifies the
// parent + teacher once the link is ready.
const ZoomBackfillSchema = z.object({ application_id: z.string().uuid() });

export async function generateZoomLink(formData: FormData) {
  await requireRole(["admin", "coo"]);
  const parsed = ZoomBackfillSchema.safeParse({ application_id: formData.get("application_id") });
  if (!parsed.success) {
    redirect("/admin/assessments?error=" + encodeURIComponent("Invalid application."));
  }
  const ok = await backfillZoomLink(parsed.data!.application_id);
  revalidatePath("/admin/assessments");
  revalidatePath("/teacher");
  redirect(
    "/admin/assessments?" +
      (ok
        ? "ok=" + encodeURIComponent("Zoom link created and sent to the parent and teacher.")
        : "error=" +
          encodeURIComponent(
            "Couldn't create a Zoom meeting — check ZOOM_* is configured and the teacher's Zoom account.",
          )),
  );
}

// Regenerate a parent's admission-link token — the only way to revoke a
// specific link early (e.g. it was forwarded or leaked) without deleting the
// application. The old link stops working immediately; resets the 6-month
// expiry from now.
const RotateTokenSchema = z.object({ application_id: z.string().uuid() });

export async function rotateAccessToken(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = RotateTokenSchema.safeParse({
    application_id: formData.get("application_id"),
  });
  if (!parsed.success) {
    redirect("/admin?error=" + encodeURIComponent("Invalid application."));
  }
  const { application_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { error } = await admin
    .from("applications")
    .update({
      access_token: crypto.randomBytes(24).toString("hex"),
      token_expires_at: (() => {
        const d = new Date();
        d.setMonth(d.getMonth() + 6);
        return d.toISOString();
      })(),
    })
    .eq("id", application_id);
  if (error) {
    redirect(`/admin/applications/${application_id}?error=` + encodeURIComponent(error.message));
  }

  // Never write the token itself into the audit trail.
  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "application.token_rotated",
    entity: "application",
    entityId: application_id,
  });

  revalidatePath(`/admin/applications/${application_id}`);
  redirect(
    `/admin/applications/${application_id}?ok=` +
      encodeURIComponent("Access link regenerated — the old link no longer works."),
  );
}

// Permanently delete one applicant and all their records. Frees their seat if
// they were enrolled. Guarded by typing DELETE.
export async function deleteApplication(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const appId = String(formData.get("application_id") ?? "");
  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") {
    redirect(`/admin/applications/${appId}?error=` + encodeURIComponent('Type "DELETE" to confirm.'));
  }

  const admin = createSupabaseAdminClient();
  const { data: app } = await admin
    .from("applications")
    .select("id, parent_id, student_id, section_id, broadway_student_id, admission_number, grade_applying")
    .eq("id", appId)
    .maybeSingle();
  if (!app) back("Application not found.", "error");

  // Cancel in Broadway before deleting locally — same reasoning as before:
  // once this row (and its broadway_student_id) is gone there's nothing left
  // here to retry from. A real failure blocks the delete so it can be
  // retried; a 409 (already joined — only the school can withdraw a joined
  // student, directly in Broadway) does NOT block it, since retrying that
  // call can never succeed — the delete proceeds and the admin is told to
  // finish the withdrawal in Broadway separately.
  let broadwayNote: string | null = null;
  if (app!.broadway_student_id) {
    const result = await cancelBroadwayAdmission(app!.id, "Application deleted by admin");
    if (!result.ok) {
      if (result.alreadyJoined) {
        broadwayNote = "This student has already joined Broadway — withdraw them there too, under Student records.";
      } else {
        redirect(
          `/admin/applications/${appId}?error=` +
            encodeURIComponent(`Could not cancel in Broadway: ${result.error}. Try again.`),
        );
      }
    }
  }

  // Remove their row from Google Sheets too, if they were ever enrolled —
  // best-effort only (never blocks the delete): unlike Broadway, nothing
  // operationally depends on the sheet, it's just a reporting convenience.
  await removeEnrollmentFromGoogleSheet(app!.id, app!.admission_number, app!.section_id, app!.grade_applying);

  // Free the seat if one was allocated.
  if (app!.section_id) {
    const { data: sec } = await admin
      .from("sections")
      .select("filled")
      .eq("id", app!.section_id)
      .maybeSingle();
    if (sec) {
      await admin
        .from("sections")
        .update({ filled: Math.max(0, sec.filled - 1) })
        .eq("id", app!.section_id);
    }
  }

  // Remove slots tied to this application, then the application (cascades
  // payments/notifications/results), the student, and the now-orphan parent.
  await admin.from("assessment_slots").delete().eq("application_id", app!.id);
  await admin.from("applications").delete().eq("id", app!.id);
  if (app!.student_id) await admin.from("students").delete().eq("id", app!.student_id);
  const { count } = await admin
    .from("applications")
    .select("id", { count: "exact", head: true })
    .eq("parent_id", app!.parent_id);
  if (!count) await admin.from("parents").delete().eq("id", app!.parent_id);

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "application.deleted",
    entity: "application",
    entityId: appId,
    details: broadwayNote ? { broadway_note: broadwayNote } : undefined,
  });
  back(broadwayNote ? `Applicant deleted. ${broadwayNote}` : "Applicant deleted.");
}

// Factory reset: wipe ALL applicant data (keeps staff, sections, config).
// Guarded by typing RESET.
export async function factoryReset(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "RESET") {
    redirect("/admin/settings?error=" + encodeURIComponent('Type "RESET" to confirm.'));
  }

  const admin = createSupabaseAdminClient();
  const { error } = await admin.rpc("factory_reset_applicants");
  if (error) {
    redirect("/admin/settings?error=" + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "system.factory_reset",
    entity: "system",
  });
  redirect("/admin/settings?ok=" + encodeURIComponent("All applicant data has been wiped."));
}

// Admin-editable settings → app_config (applied at runtime, no redeploy).
export async function updateSettings(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const feeRupees = Number(formData.get("fee_rupees"));
  if (!Number.isFinite(feeRupees) || feeRupees < 0) {
    redirect("/admin/settings?error=" + encodeURIComponent("Enter a valid admission fee."));
  }
  const feePaise = Math.round(feeRupees * 100);

  const reminderMinutes = Number(formData.get("assessment_reminder_2h_minutes"));
  if (!Number.isInteger(reminderMinutes) || reminderMinutes < 15 || reminderMinutes > 1440) {
    redirect(
      "/admin/settings?error=" +
        encodeURIComponent("Enter a reminder lead time between 15 and 1440 minutes."),
    );
  }

  const escalationHours = Number(formData.get("unavailable_slot_escalation_hours"));
  if (!Number.isInteger(escalationHours) || escalationHours < 1 || escalationHours > 72) {
    redirect(
      "/admin/settings?error=" +
        encodeURIComponent("Enter an escalation wait time between 1 and 72 hours."),
    );
  }

  const rows = [
    { key: "admission_fee_paise", value: String(feePaise) },
    { key: "agreement_terms", value: String(formData.get("agreement_terms") ?? "").trim() },
    { key: "school_name", value: String(formData.get("school_name") ?? "").trim() },
    { key: "school_phone", value: String(formData.get("school_phone") ?? "").trim() },
    { key: "school_email", value: String(formData.get("school_email") ?? "").trim() },
    { key: "academic_term_start", value: String(formData.get("academic_term_start") ?? "").trim() },
    { key: "academic_orientation", value: String(formData.get("academic_orientation") ?? "").trim() },
    { key: "study_material", value: String(formData.get("study_material") ?? "").trim() },
    { key: "books_department_phones", value: String(formData.get("books_department_phones") ?? "").trim() },
    { key: "books_provider_website", value: String(formData.get("books_provider_website") ?? "").trim() },
    { key: "assessment_subjects", value: String(formData.get("assessment_subjects") ?? "").trim() },
    { key: "assessment_reminder_2h_minutes", value: String(reminderMinutes) },
    { key: "unavailable_slot_escalation_hours", value: String(escalationHours) },
  ];

  const admin = createSupabaseAdminClient();
  const { error } = await admin.from("app_config").upsert(rows, { onConflict: "key" });
  if (error) {
    redirect("/admin/settings?error=" + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "settings.updated",
    entity: "app_config",
  });
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=" + encodeURIComponent("Settings saved."));
}

// Study material fee varies by grade (unlike the flat admission fee), so it's
// one form field per grade rather than a single app_config value.
export async function updateStudyMaterialFees(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const admin = createSupabaseAdminClient();

  const rows: { grade: string; fee_paise: number }[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("fee_grade__")) continue;
    const grade = key.slice("fee_grade__".length);
    const rupees = Number(value);
    if (!Number.isFinite(rupees) || rupees < 0) {
      redirect("/admin/settings?error=" + encodeURIComponent(`Enter a valid fee for ${grade}.`));
    }
    rows.push({ grade, fee_paise: Math.round(rupees * 100) });
  }

  if (rows.length > 0) {
    const { error } = await admin.from("study_material_fees").upsert(rows, { onConflict: "grade" });
    if (error) {
      redirect("/admin/settings?error=" + encodeURIComponent(error.message));
    }
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "study_material_fees.updated",
    entity: "study_material_fees",
    details: { rows },
  });
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=" + encodeURIComponent("Study material fees saved."));
}

// Admin-only: set (or correct) where the school-wide admission number
// sequence picks up from — e.g. continuing from existing paper/manual
// records. Refuses to set it at or below any admission number this system
// has already issued, so it can never hand out a duplicate.
export async function updateAdmissionSequence(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const next = Number(formData.get("next_admission_number"));
  if (!Number.isInteger(next) || next < 1) {
    redirect("/admin/settings?error=" + encodeURIComponent("Enter a valid whole number."));
  }

  const admin = createSupabaseAdminClient();
  const { data: issued } = await admin
    .from("applications")
    .select("admission_number")
    .not("admission_number", "is", null)
    .filter("admission_number", "match", "^[0-9]+$");
  const highestIssued = Math.max(0, ...(issued ?? []).map((r) => Number(r.admission_number)));
  if (next <= highestIssued) {
    redirect(
      "/admin/settings?error=" +
        encodeURIComponent(`Must be greater than ${highestIssued}, the highest admission number already issued.`),
    );
  }

  const { error } = await admin
    .from("broadway_admission_sequence")
    .update({ next_number: next })
    .eq("id", 1);
  if (error) {
    redirect("/admin/settings?error=" + encodeURIComponent(error.message));
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admission_sequence.updated",
    entity: "broadway_admission_sequence",
    details: { next_admission_number: next },
  });
  revalidatePath("/admin/settings");
  redirect("/admin/settings?ok=" + encodeURIComponent(`Next admission number set to ${next}.`));
}

function back(msg?: string, type: "error" | "ok" = "ok") {
  redirect("/admin?" + (msg ? `${type}=${encodeURIComponent(msg)}` : ""));
}

function sectionsBack(msg?: string, type: "error" | "ok" = "ok"): never {
  redirect("/admin/sections?" + (msg ? `${type}=${encodeURIComponent(msg)}` : ""));
}

// Manually resolve a NEEDS_ADMIN application by re-running enrollment (after
// capacity has been freed / added). SRS FR-22.
export async function resolveSeat(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const appId = String(formData.get("application_id") ?? "");
  if (!appId) back("Missing application", "error");

  const result = await handlePaymentCompleted(appId, { sendReceipt: false });
  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.resolve_seat",
    entity: "application",
    entityId: appId,
    details: result,
  });
  if (result.status === "ENROLLED") back("Student enrolled and assigned a section.");
  if (result.status === "NEEDS_ADMIN") back("Still no seat available — add capacity first.", "error");
  if (result.status === "ON_HOLD") back("This admission is on hold for a later year — use Bring back on the student's page.", "error");
  back("Processed.");
}

const CapacitySchema = z.object({
  section_id: z.string().uuid(),
  delta: z.coerce.number().int(),
});

export async function adjustCapacity(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = CapacitySchema.safeParse({
    section_id: formData.get("section_id"),
    delta: formData.get("delta"),
  });
  if (!parsed.success) sectionsBack("Invalid capacity change", "error");
  const { section_id, delta } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: section } = await admin
    .from("sections")
    .select("capacity, filled")
    .eq("id", section_id)
    .single();
  if (!section) sectionsBack("Section not found", "error");

  const next = section!.capacity + delta;
  if (next < section!.filled) sectionsBack("Capacity cannot be below current enrolment", "error");

  await admin.from("sections").update({ capacity: next }).eq("id", section_id);
  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.adjust_capacity",
    entity: "section",
    entityId: section_id,
    details: { delta, capacity: next },
  });
  revalidatePath("/admin/sections");
  sectionsBack("Capacity updated.");
}

// Postgres unique_violation — here, sections_grade_name_batch_key (one row
// per grade + section + batch; supabase/migrations/0026, 0027).
const UNIQUE_VIOLATION = "23505";

function duplicateSectionMessage(grade: string, name: string, batch: string | null): string {
  return batch
    ? `${grade} section ${name} already has a batch called ${batch}. Pick a different batch name.`
    : `${grade} section ${name} already exists.`;
}

// Edit an existing section's grade, name, capacity and Broadway class name.
const UpdateSectionSchema = z.object({
  section_id: z.string().uuid(),
  grade: z.string().trim().min(1),
  name: z.string().trim().min(1).max(4),
  batch: z.string().trim().max(60).optional().or(z.literal("")),
  broadway_input_name: z.string().trim().max(120).optional().or(z.literal("")),
  class_timing: z.string().trim().max(200).optional().or(z.literal("")),
  curriculum: z.enum(CURRICULUM_OPTIONS).optional().or(z.literal("")),
  capacity: z.coerce.number().int().positive().max(200),
});

export async function updateSection(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = UpdateSectionSchema.safeParse({
    section_id: formData.get("section_id"),
    grade: formData.get("grade"),
    name: formData.get("name"),
    batch: formData.get("batch") ?? "",
    broadway_input_name: formData.get("broadway_input_name") ?? "",
    class_timing: formData.get("class_timing") ?? "",
    curriculum: formData.get("curriculum") ?? "",
    capacity: formData.get("capacity"),
  });
  if (!parsed.success) sectionsBack(parsed.error.issues[0].message, "error");
  const { section_id, grade, name, batch, broadway_input_name, class_timing, curriculum, capacity } = parsed.data!;
  const timingProblem = classTimingProblem(class_timing ?? "");
  if (timingProblem) sectionsBack(timingProblem, "error");

  const admin = createSupabaseAdminClient();
  const { data: section } = await admin
    .from("sections")
    .select("filled, grade, name, batch, class_timing")
    .eq("id", section_id)
    .single();
  if (!section) sectionsBack("Section not found", "error");
  if (capacity < section!.filled) {
    sectionsBack("Capacity cannot be below current enrolment.", "error");
  }

  const gradeUpper = grade.toUpperCase();
  const nameUpper = name.toUpperCase();
  const batchUpper = batch ? batch.toUpperCase() : null;
  // The <select required> on the client is just a hint — enforce it here too,
  // since a KG section with no curriculum set is exactly the gap that let
  // CBSE and Cambridge students end up mixed in the same batch.
  if (/kg/i.test(gradeUpper) && !curriculum) {
    sectionsBack("Pick a curriculum for this KG section.", "error");
  }
  // curriculum is only ever submitted for a KG grade (the only field in this
  // component not tied 1:1 to Broadway's own data) — a non-KG edit leaves it
  // null, same as every section already does (its grade name alone already
  // disambiguates curriculum, e.g. "STAGE 6" vs "STD 6").
  const { error } = await admin
    .from("sections")
    .update({
      grade: gradeUpper,
      name: nameUpper,
      batch: batchUpper,
      broadway_input_name: broadway_input_name || null,
      class_timing: class_timing || null,
      curriculum: curriculum || null,
      capacity,
    })
    .eq("id", section_id);
  if (error) {
    sectionsBack(
      error.code === UNIQUE_VIOLATION ? duplicateSectionMessage(gradeUpper, nameUpper, batchUpper) : error.message,
      "error",
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.update_section",
    entity: "section",
    entityId: section_id,
    details: {
      grade,
      name,
      batch: batchUpper,
      previous_batch: section!.batch,
      broadway_input_name: broadway_input_name || null,
      class_timing: class_timing || null,
      curriculum: curriculum || null,
      capacity,
    },
  });
  const preferenceProblem =
    section!.grade === gradeUpper && preferenceFollows(section!.class_timing, class_timing || null)
      ? await carryTimingPreference({
          id: section_id,
          grade: gradeUpper,
          curriculum: curriculum || null,
          before: section!.class_timing!,
          after: class_timing!,
        })
      : null;
  await syncSectionToBroadway({
    id: section_id,
    grade: gradeUpper,
    name: nameUpper,
    batch: batchUpper,
    capacity,
    broadwayInputName: broadway_input_name || null,
    classTiming: class_timing || null,
  });
  // Students are linked to the section by id, so they follow a rename by
  // themselves; the Google Sheet is the one copy keyed by the class *name*.
  const sheetProblem = await relabelSectionInGoogleSheet(
    section_id,
    { grade: section!.grade, name: section!.name, batch: section!.batch, class_timing: section!.class_timing },
    { grade: gradeUpper, name: nameUpper, batch: batchUpper, class_timing: class_timing || null },
  );
  revalidatePath("/admin/sections");
  revalidatePath("/admin/broadway");
  if (sheetProblem) {
    sectionsBack(`Section updated, but the Google Sheet tab wasn't updated: ${sheetProblem}`, "error");
  }
  if (preferenceProblem) {
    sectionsBack(
      `Section updated, but families who chose the old timing weren't moved to the new one: ${preferenceProblem}`,
      "error",
    );
  }
  sectionsBack("Section updated.");
}

// Delete a section. Blocked locally while any student is enrolled in it, and
// blocked by Broadway (409) if it's still in use there for a reason this
// app can't see locally — students planned for next year, a timetable, or
// past records. 404 (Broadway never had this section) proceeds normally.
export async function deleteSection(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const section_id = String(formData.get("section_id") ?? "");
  if (!section_id) sectionsBack("Missing section.", "error");

  const admin = createSupabaseAdminClient();
  const { data: section } = await admin
    .from("sections")
    .select("filled, grade, name")
    .eq("id", section_id)
    .single();
  if (!section) sectionsBack("Section not found", "error");
  if (section!.filled > 0) {
    sectionsBack("Cannot delete a section with enrolled students. Empty it first.", "error");
  }
  const { count } = await admin
    .from("applications")
    .select("id", { count: "exact", head: true })
    .eq("section_id", section_id);
  if ((count ?? 0) > 0) {
    sectionsBack("Cannot delete: applications are still assigned to this section.", "error");
  }

  const removeResult = await removeBroadwaySection(section_id);
  if (!removeResult.ok) {
    sectionsBack(
      removeResult.inUse
        ? `Broadway still needs this section: ${removeResult.reason}`
        : `Could not remove from Broadway: ${removeResult.error}. Try again.`,
      "error",
    );
  }

  const { error } = await admin.from("sections").delete().eq("id", section_id);
  if (error) sectionsBack(error.message, "error");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.delete_section",
    entity: "section",
    entityId: section_id,
    details: { grade: section!.grade, name: section!.name },
  });
  revalidatePath("/admin/sections");
  sectionsBack("Section deleted.");
}

// Move an already-enrolled student to a different division/batch within the
// same grade (transfer_application_section enforces same-grade + capacity).
// reason is forwarded to Broadway's POST /admissions/section — required on
// Broadway's side once a student has actually joined (an "Active" transfer,
// as opposed to just changing an "Incoming" student's planned section), so
// it's collected here even though the tracker's own local transfer doesn't
// need one itself.
const TransferSectionSchema = z.object({
  application_id: z.string().uuid(),
  new_section_id: z.string().uuid(),
  reason: z.string().trim().max(500).optional().or(z.literal("")),
});

export async function transferStudentSection(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = TransferSectionSchema.safeParse({
    application_id: formData.get("application_id"),
    new_section_id: formData.get("new_section_id"),
    reason: formData.get("reason") ?? "",
  });
  if (!parsed.success) sectionsBack("Invalid transfer request.", "error");
  const { application_id, new_section_id, reason } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: result, error } = await admin.rpc("transfer_application_section", {
    p_application: application_id,
    p_new_section: new_section_id,
  });
  if (error) sectionsBack(error.message, "error");

  const r = result as {
    status: "TRANSFERRED" | "NOT_ENROLLED" | "SAME_SECTION" | "GRADE_MISMATCH" | "FULL";
    old_section_id?: string;
    new_section_id?: string;
    grade?: string;
    name?: string | null;
    batch?: string | null;
    broadway_class_id?: string | null;
  };

  if (r.status === "NOT_ENROLLED") sectionsBack("This student isn't enrolled in a section.", "error");
  if (r.status === "SAME_SECTION") sectionsBack("Student is already in that section.", "error");
  if (r.status === "GRADE_MISMATCH") sectionsBack("Can't transfer across grades — only divisions/batches within the same grade.", "error");
  if (r.status === "FULL") sectionsBack("That section is already full.", "error");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.transfer_section",
    entity: "application",
    entityId: application_id,
    details: { from_section_id: r.old_section_id, to_section_id: r.new_section_id },
  });
  await changeBroadwaySectionAfterTransfer(
    application_id,
    new_section_id,
    reason || "Section change requested by admin",
  );

  // Move their Google Sheets row to the new class's tab — remove from the
  // old one, then append fresh (app.section_id is already the new section by
  // this point, so syncEnrollmentToGoogleSheet lands it on the right tab
  // with fresh document links etc.). Best-effort, same as everywhere else
  // this sync is called — never blocks the transfer itself.
  const { data: transferredApp } = await admin.from("applications").select("*").eq("id", application_id).maybeSingle();
  if (transferredApp?.admission_number) {
    const app = transferredApp as Application;
    const { data: parentRow } = await admin.from("parents").select("*").eq("id", app.parent_id).maybeSingle();
    if (parentRow) {
      await removeEnrollmentFromGoogleSheet(application_id, app.admission_number, r.old_section_id ?? null, app.grade_applying);
      await syncEnrollmentToGoogleSheet(app, parentRow as Parent, app.admission_number!);
    }
  }

  revalidatePath("/admin/sections");
  revalidatePath(`/admin/applications/${application_id}`);
  const label = `${r.grade}-${r.name ?? ""}${r.batch ? ` - ${r.batch}` : ""}`;
  sectionsBack(`Transferred to ${label}.`);
}

const SectionSchema = z.object({
  grade: z.string().trim().min(1),
  name: z.string().trim().min(1).max(4),
  batch: z.string().trim().max(60).optional().or(z.literal("")),
  broadway_input_name: z.string().trim().max(120).optional().or(z.literal("")),
  class_timing: z.string().trim().max(200).optional().or(z.literal("")),
  curriculum: z.enum(CURRICULUM_OPTIONS).optional().or(z.literal("")),
  capacity: z.coerce.number().int().positive().max(200).default(30),
});

export async function createSection(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const parsed = SectionSchema.safeParse({
    grade: formData.get("grade"),
    name: formData.get("name"),
    batch: formData.get("batch") ?? "",
    broadway_input_name: formData.get("broadway_input_name") ?? "",
    class_timing: formData.get("class_timing") ?? "",
    curriculum: formData.get("curriculum") ?? "",
    capacity: formData.get("capacity") ?? 30,
  });
  if (!parsed.success) sectionsBack("Invalid section", "error");
  const { grade, name, batch, broadway_input_name, class_timing, curriculum, capacity } = parsed.data!;
  const timingProblem = classTimingProblem(class_timing ?? "");
  if (timingProblem) sectionsBack(timingProblem, "error");

  const gradeUpper = grade.toUpperCase();
  const nameUpper = name.toUpperCase();
  const batchUpper = batch ? batch.toUpperCase() : null;
  if (/kg/i.test(gradeUpper) && !curriculum) {
    sectionsBack("Pick a curriculum for this KG section.", "error");
  }

  const admin = createSupabaseAdminClient();
  const { data: created, error } = await admin
    .from("sections")
    .insert({
      grade: gradeUpper,
      name: nameUpper,
      batch: batchUpper,
      broadway_input_name: broadway_input_name || null,
      class_timing: class_timing || null,
      curriculum: curriculum || null,
      capacity,
    })
    .select("id")
    .single();
  if (error) {
    sectionsBack(
      error.code === UNIQUE_VIOLATION ? duplicateSectionMessage(gradeUpper, nameUpper, batchUpper) : error.message,
      "error",
    );
  }

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.create_section",
    entity: "section",
    entityId: created!.id,
    details: {
      grade,
      name,
      batch: batchUpper,
      broadway_input_name: broadway_input_name || null,
      class_timing: class_timing || null,
      curriculum: curriculum || null,
      capacity,
    },
  });
  await syncSectionToBroadway({
    id: created!.id,
    grade: gradeUpper,
    name: nameUpper,
    batch: batchUpper,
    capacity,
    broadwayInputName: broadway_input_name || null,
    classTiming: class_timing || null,
  });

  revalidatePath("/admin");
  revalidatePath("/admin/sections");
  sectionsBack("Section created.");
}

// Retry a failed Broadway push without re-submitting the whole edit form —
// resending the same section id is always safe (it just updates the same
// Broadway class again).
export async function retrySectionBroadwaySync(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const section_id = String(formData.get("section_id") ?? "");
  if (!section_id) sectionsBack("Missing section.", "error");

  const admin = createSupabaseAdminClient();
  const { data: section } = await admin
    .from("sections")
    .select("id, grade, name, batch, capacity, broadway_input_name, class_timing")
    .eq("id", section_id)
    .maybeSingle();
  if (!section) sectionsBack("Section not found", "error");

  await syncSectionToBroadway({
    id: section!.id,
    grade: section!.grade,
    name: section!.name,
    batch: section!.batch,
    capacity: section!.capacity,
    broadwayInputName: section!.broadway_input_name,
    classTiming: section!.class_timing,
  });

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.retry_section_broadway",
    entity: "section",
    entityId: section_id,
  });
  revalidatePath("/admin/sections");
  sectionsBack("Retry attempted — check the status below.");
}

// ---------------------------------------------------------------------------
// Hold for a later academic year (0089). A paid family that wants a later
// year keeps its admission number and payment (no refund, no extra charge)
// and gives up its class until an admin brings it back. The acting user
// comes from the session, never the form.
// ---------------------------------------------------------------------------
const HoldAdmissionSchema = z.object({
  application_id: z.string().uuid(),
  for_year: z.coerce.number().int(),
  reason: z.string().trim().min(3, "Give a short reason").max(500),
});

export async function holdAdmission(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const appBack = (msg: string, type: "ok" | "error"): never =>
    redirect(`/admin/applications/${applicationId}?${type}=` + encodeURIComponent(msg));

  const parsed = HoldAdmissionSchema.safeParse({
    application_id: applicationId,
    for_year: formData.get("for_year"),
    reason: formData.get("reason"),
  });
  if (!parsed.success) appBack(parsed.error.issues[0].message, "error");
  const input = parsed.data!;
  if (!holdYearOptions(config.admission.year).includes(input.for_year)) {
    appBack("Pick one of the listed academic years.", "error");
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("admin_hold_admission", {
    p_application: input.application_id,
    p_for_year: input.for_year,
    p_reason: input.reason,
    p_actor: profile.id,
  });
  if (error) appBack(`Could not put the admission on hold: ${error.message}`, "error");
  const r = data as {
    status: string;
    from_section_id?: string | null;
    from_grade?: string | null;
    admission_number?: string | null;
    broadway_student_id?: string | null;
    broadway_status?: string | null;
  };
  if (r.status !== "OK") appBack(HOLD_REFUSALS[r.status] ?? `Could not put the admission on hold (${r.status}).`, "error");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admission.on_hold",
    entity: "application",
    entityId: input.application_id,
    details: {
      for_year: input.for_year,
      reason: input.reason,
      from_section_id: r.from_section_id ?? null,
      from_grade: r.from_grade ?? null,
      admission_number: r.admission_number ?? null,
    },
  });
  const { broadwayNote } = await afterAdmissionHold(input.application_id, {
    forYear: input.for_year,
    reason: input.reason,
    fromSectionId: r.from_section_id ?? null,
    fromGrade: r.from_grade ?? null,
    admissionNumber: r.admission_number ?? null,
    broadwayStudentId: r.broadway_student_id ?? null,
    broadwayStatus: r.broadway_status ?? null,
  });

  revalidatePath(`/admin/applications/${input.application_id}`);
  revalidatePath("/admin/on-hold");
  revalidatePath("/admin/sections");
  revalidatePath("/admin");
  appBack(
    `Admission on hold for ${academicYearLabel(input.for_year)} — seat freed, admission number and payment kept.` +
      (broadwayNote ? ` ${broadwayNote}` : ""),
    "ok",
  );
}

const ResumeAdmissionSchema = z.object({
  application_id: z.string().uuid(),
  section_id: z.string().uuid("Pick a section"),
});

export async function resumeAdmission(formData: FormData) {
  const { profile } = await requireRole(["admin", "coo"]);
  const applicationId = String(formData.get("application_id") ?? "");
  const appBack = (msg: string, type: "ok" | "error"): never =>
    redirect(`/admin/applications/${applicationId}?${type}=` + encodeURIComponent(msg));

  const parsed = ResumeAdmissionSchema.safeParse({
    application_id: applicationId,
    section_id: formData.get("section_id"),
  });
  if (!parsed.success) appBack(parsed.error.issues[0].message, "error");
  const input = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("admin_resume_admission", {
    p_application: input.application_id,
    p_section: input.section_id,
    p_actor: profile.id,
  });
  if (error) appBack(`Could not bring the student back: ${error.message}`, "error");
  const r = data as {
    status: string;
    admission_number?: string;
    new_admission_number?: boolean;
    section?: string;
    grade?: string;
    from_grade?: string | null;
    for_year?: number | null;
    held_since?: string | null;
  };
  if (r.status !== "OK") appBack(RESUME_REFUSALS[r.status] ?? `Could not bring the student back (${r.status}).`, "error");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admission.resumed",
    entity: "application",
    entityId: input.application_id,
    details: {
      section_id: input.section_id,
      section: r.section,
      grade: r.grade,
      from_grade: r.from_grade ?? null,
      held_for_year: r.for_year ?? null,
      held_since: r.held_since ?? null,
      admission_number: r.admission_number,
      new_admission_number: r.new_admission_number ?? false,
      admission_year: config.admission.year,
    },
  });
  await afterAdmissionResume(input.application_id, {
    admissionNumber: r.admission_number!,
    section: r.section!,
    fromGrade: r.from_grade ?? null,
  });

  revalidatePath(`/admin/applications/${input.application_id}`);
  revalidatePath("/admin/on-hold");
  revalidatePath("/admin/sections");
  revalidatePath("/admin");
  appBack(
    `Back from hold — enrolled in ${r.section} for ${academicYearLabel(config.admission.year)} (admission no. ${r.admission_number}).`,
    "ok",
  );
}
