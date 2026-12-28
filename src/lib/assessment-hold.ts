import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatDate } from "@/lib/utils";
import { logAudit } from "@/lib/audit";
import { handleAssessmentResult } from "@/lib/workflow";

// "On hold" after an assessment (0090): the child did the assessment but
// isn't ready yet, e.g. communication. Not to be confused with
// admission-hold.ts, which is a PAID admission held for a later year.

// The child is ready: the held result becomes Eligible and the normal steps
// (details form, agreement, payment, class) continue, with no new assessment.
// Returns an error message, or null when done. `onlyTeacherId` limits it to
// results that teacher recorded; both ids must come from the session.
export async function releaseAssessmentHold(
  applicationId: string,
  actor: { id: string; role: string },
  onlyTeacherId: string | null,
): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  const [{ data: app }, { data: result }] = await Promise.all([
    admin.from("applications").select("status, withdrawn_at").eq("id", applicationId).maybeSingle(),
    admin
      .from("assessment_results")
      .select("id, teacher_id, outcome, remarks")
      .eq("application_id", applicationId)
      .maybeSingle(),
  ]);
  if (!app || !result || app.status !== "ASSESSMENT_COMPLETED" || result.outcome !== "HOLD") {
    return "This applicant isn't on hold after an assessment.";
  }
  if (onlyTeacherId && result.teacher_id !== onlyTeacherId) {
    return "You can only bring back students you assessed yourself.";
  }
  if (app.withdrawn_at) return "This applicant was withdrawn — restore them first.";

  const remarks = [result.remarks, `Confirmed ready on ${formatDate(new Date())}.`].filter(Boolean).join(" — ");
  // Matching on HOLD makes a double click (or two people at once) act once.
  const { data: changed, error } = await admin
    .from("assessment_results")
    .update({ outcome: "PASS", remarks })
    .eq("id", result.id)
    .eq("outcome", "HOLD")
    .select("id");
  if (error) return error.message;
  if (!changed?.length) return "This applicant was already brought back.";

  await logAudit({
    actorId: actor.id,
    actorRole: actor.role,
    action: "assessment.hold_released",
    entity: "application",
    entityId: applicationId,
    details: { hold_reason: result.remarks },
  });
  await handleAssessmentResult(applicationId, "PASS", remarks, actor.id);
  return null;
}
