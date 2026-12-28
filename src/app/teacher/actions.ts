"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { handleAssessmentResult, notifySlotClaimed, notifyTeacherUnavailable } from "@/lib/workflow";
import { logAudit } from "@/lib/audit";
import { releaseAssessmentHold } from "@/lib/assessment-hold";
import { holdNeedsReason, scoreEntriesFromForm, subjectsMissingScores } from "@/lib/result-scores";

// Slot creation is admin-only — see src/app/admin/actions.ts (createAssessmentSlot).
// Teachers conduct assessments, record results for their assigned slots, and
// may claim open (unassigned) slots from the pool via claimAssessmentSlot below.

const ClaimSlotSchema = z.object({ slot_id: z.string().uuid() });

// Atomically claim an open, unassigned slot — first teacher to submit wins.
// Mirrors the parent-facing bookSlot action (book_assessment_slot RPC).
export async function claimAssessmentSlot(formData: FormData) {
  const { profile } = await requireRole(["teacher"]);
  const parsed = ClaimSlotSchema.safeParse({ slot_id: formData.get("slot_id") });
  if (!parsed.success) {
    redirect("/teacher?error=" + encodeURIComponent("Invalid slot."));
  }
  const { slot_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("claim_assessment_slot", {
    p_slot: slot_id,
    p_teacher: profile.id,
  });
  if (error) {
    const message = error.message?.includes("WEEKLY_CAP_REACHED")
      ? "You've claimed your fair share of this week's open slots. More open up to everyone 24 hours after being posted if still unclaimed."
      : "That slot was just claimed by another teacher. Please pick another.";
    redirect("/teacher?error=" + encodeURIComponent(message));
  }
  const slot = data as { slot_id: string; starts_at: string };

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.slot_claimed",
    entity: "assessment_slot",
    entityId: slot_id,
    details: { starts_at: slot.starts_at },
  });
  await notifySlotClaimed(profile.id, { starts_at: slot.starts_at });
  revalidatePath("/teacher");
  redirect("/teacher?claimed=1");
}

const ReportUnavailableSchema = z.object({ slot_id: z.string().uuid() });

// A teacher can't make a slot on their dashboard. If it isn't booked yet
// (still awaiting a parent), it's simply released back to the open pool for
// any other teacher to claim. If it's already booked with an applicant, it
// stays assigned but gets flagged for an admin to reassign — the booking
// itself can't just be dropped.
export async function reportUnavailable(formData: FormData) {
  const { profile } = await requireRole(["teacher"]);
  const parsed = ReportUnavailableSchema.safeParse({ slot_id: formData.get("slot_id") });
  if (!parsed.success) {
    redirect("/teacher?error=" + encodeURIComponent("Invalid slot."));
  }
  const { slot_id } = parsed.data!;

  const admin = createSupabaseAdminClient();
  const { data: slot } = await admin
    .from("assessment_slots")
    .select("id, teacher_id, starts_at, application_id")
    .eq("id", slot_id)
    .maybeSingle();
  if (!slot || slot.teacher_id !== profile.id) {
    redirect("/teacher?error=" + encodeURIComponent("That slot isn't assigned to you."));
  }
  if (new Date(slot.starts_at).getTime() < Date.now()) {
    redirect("/teacher?error=" + encodeURIComponent("That slot has already passed."));
  }

  if (!slot.application_id) {
    // Not booked yet — just release it back to the pool.
    await admin
      .from("assessment_slots")
      .update({ teacher_id: null, claimed_by_teacher: false, claimed_at: null })
      .eq("id", slot_id);
    await logAudit({
      actorId: profile.id,
      actorRole: profile.role,
      action: "assessment.slot_released",
      entity: "assessment_slot",
      entityId: slot_id,
    });
    revalidatePath("/teacher");
    revalidatePath("/admin/assessments");
    redirect("/teacher?released=1");
  }

  // Already booked — flag it for admin to reassign; don't touch the booking.
  await admin
    .from("assessment_slots")
    .update({ unavailable_reported: true, unavailable_reported_at: new Date().toISOString() })
    .eq("id", slot_id);

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.unavailable_reported",
    entity: "assessment_slot",
    entityId: slot_id,
  });

  await notifyTeacherUnavailable(profile.id, {
    starts_at: slot.starts_at,
    applicationId: slot.application_id,
  });

  revalidatePath("/teacher");
  revalidatePath("/admin/assessments");
  redirect("/teacher?reported=1");
}

const ResultSchema = z.object({
  application_id: z.string().uuid(),
  slot_id: z.string().uuid().optional(),
  outcome: z.enum(["PASS", "FAIL", "HOLD"]),
  remarks: z.string().trim().optional(),
});

const ASSESSMENT_MAX_FILE = 5 * 1024 * 1024; // 5 MB
const ASSESSMENT_ALLOWED_EXT = [".pdf", ".xls", ".xlsx", ".csv"];

interface SubjectInput {
  subject: string;
  score: number | null;
  maxScore: number | null;
  comment: string | null;
  file: { category: string; type: string; path: string; name: string; size: number } | null;
}

// Read the per-subject score / comment / file rows from the form, uploading any
// attached PDF/Excel into the private "documents" bucket.
async function parseSubjects(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  applicationId: string,
  formData: FormData,
): Promise<SubjectInput[]> {
  const subjects: SubjectInput[] = [];
  const count = Number(formData.get("subject_count") ?? 0);
  for (let i = 0; i < count; i++) {
    const subject = String(formData.get(`subject_${i}`) ?? "").trim();
    if (!subject) continue;

    const scoreRaw = formData.get(`score_${i}`);
    const scoreNum =
      scoreRaw != null && String(scoreRaw).trim() !== "" ? Number(scoreRaw) : NaN;
    const score = Number.isFinite(scoreNum) ? scoreNum : null;

    const maxRaw = formData.get(`max_${i}`);
    const maxNum = maxRaw != null && String(maxRaw).trim() !== "" ? Number(maxRaw) : 100;
    const maxScore = Number.isFinite(maxNum) && maxNum > 0 ? maxNum : 100;

    const comment = String(formData.get(`comment_${i}`) ?? "").trim() || null;

    let file: SubjectInput["file"] = null;
    const f = formData.get(`file_${i}`);
    if (f instanceof File && f.size > 0) {
      const lower = f.name.toLowerCase();
      if (!ASSESSMENT_ALLOWED_EXT.some((ext) => lower.endsWith(ext))) {
        redirect("/teacher?error=" + encodeURIComponent(`${subject}: only PDF or Excel files are allowed.`));
      }
      if (f.size > ASSESSMENT_MAX_FILE) {
        redirect("/teacher?error=" + encodeURIComponent(`${subject}: file exceeds the 5 MB limit.`));
      }
      const safe = f.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const slug = subject.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const path = `assessments/${applicationId}/${slug}_${Date.now()}_${safe}`;
      const buffer = Buffer.from(await f.arrayBuffer());
      const { error: upErr } = await admin.storage
        .from("documents")
        .upload(path, buffer, { contentType: f.type || "application/octet-stream", upsert: false });
      if (upErr) {
        redirect("/teacher?error=" + encodeURIComponent(`${subject}: upload failed — ${upErr.message}`));
      }
      file = { category: subject, type: f.type || "application/octet-stream", path, name: f.name, size: f.size };
    }

    subjects.push({ subject, score, maxScore, comment, file });
  }
  return subjects;
}

export async function submitResult(formData: FormData) {
  const { profile } = await requireRole(["teacher", "admin"]);
  const parsed = ResultSchema.safeParse({
    application_id: formData.get("application_id"),
    slot_id: formData.get("slot_id") || undefined,
    outcome: formData.get("outcome"),
    remarks: formData.get("remarks") || undefined,
  });
  if (!parsed.success) {
    redirect("/teacher?error=" + encodeURIComponent("Invalid result submission."));
  }
  const input = parsed.data;
  const admin = createSupabaseAdminClient();

  // The application must be awaiting a result. This also prevents recording a
  // result against an application in any other state.
  const { data: appRow } = await admin
    .from("applications")
    .select("id, status")
    .eq("id", input.application_id)
    .maybeSingle();
  if (!appRow || appRow.status !== "ASSESSMENT_SCHEDULED") {
    redirect("/teacher?error=" + encodeURIComponent("This applicant is not awaiting an assessment result."));
  }

  // A teacher may only record a result for a slot they conducted. Admins may
  // record on anyone's behalf.
  if (profile.role === "teacher") {
    const { data: slot } = await admin
      .from("assessment_slots")
      .select("teacher_id")
      .eq("application_id", input.application_id)
      .maybeSingle();
    if (!slot || slot.teacher_id !== profile.id) {
      redirect("/teacher?error=" + encodeURIComponent("You can only record results for your own assessment slots."));
    }
  }

  // Every subject needs a score before a result can be recorded — checked
  // before parseSubjects uploads any attachment, so a refused submit leaves
  // no stray files behind. The Record result button enforces the same rule.
  const missingScores = subjectsMissingScores(
    scoreEntriesFromForm((name) => {
      const v = formData.get(name);
      return typeof v === "string" ? v : null;
    }),
  );
  if (missingScores.length > 0) {
    redirect(
      "/teacher?error=" +
        encodeURIComponent(`Enter a score for ${missingScores.join(", ")} (0 up to the maximum) to record the result.`),
    );
  }

  if (input.outcome === "HOLD") {
    if (holdNeedsReason(input.outcome, input.remarks ?? null)) {
      redirect("/teacher?error=" + encodeURIComponent("Write what the child needs to improve to put them on hold."));
    }
    // A class change needs a yes or no: it either lands or goes back (0085).
    const { data: openChange } = await admin
      .from("application_class_changes")
      .select("id")
      .eq("application_id", input.application_id)
      .eq("status", "awaiting_assessment")
      .maybeSingle();
    if (openChange) {
      redirect(
        "/teacher?error=" +
          encodeURIComponent("This assessment is for a class change, so it can't be put on hold. Pick Eligible or Not Eligible."),
      );
    }
  }

  const subjects = await parseSubjects(admin, input.application_id, formData);

  const { error: rErr } = await admin.from("assessment_results").insert({
    application_id: input.application_id,
    slot_id: input.slot_id ?? null,
    teacher_id: profile.id,
    outcome: input.outcome,
    remarks: input.remarks ?? null,
    subjects,
  });
  if (rErr) {
    redirect("/teacher?error=" + encodeURIComponent(rErr.message));
  }

  // ASSESSMENT_SCHEDULED -> ASSESSMENT_COMPLETED
  await admin
    .from("applications")
    .update({ status: "ASSESSMENT_COMPLETED" })
    .eq("id", input.application_id)
    .eq("status", "ASSESSMENT_SCHEDULED");

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "assessment.result_recorded",
    entity: "application",
    entityId: input.application_id,
    details: { outcome: input.outcome },
  });

  // Pass -> agreement (N-6); Fail -> rejected (N-10); Hold -> waits
  await handleAssessmentResult(input.application_id, input.outcome, input.remarks ?? null, profile.id);
  revalidatePath("/teacher");
  redirect("/teacher?recorded=1");
}

// The held child is ready — continue the admission without a new assessment.
export async function bringBackFromHold(formData: FormData) {
  const { profile } = await requireRole(["teacher"]);
  const parsed = z.string().uuid().safeParse(formData.get("application_id"));
  if (!parsed.success) redirect("/teacher?error=" + encodeURIComponent("Invalid request."));
  const problem = await releaseAssessmentHold(parsed.data!, profile, profile.id);
  if (problem) redirect("/teacher?error=" + encodeURIComponent(problem));
  revalidatePath("/teacher");
  redirect("/teacher?ready=1");
}
