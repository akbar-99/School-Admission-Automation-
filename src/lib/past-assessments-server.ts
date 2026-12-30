import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { PastAssessmentRow } from "@/lib/past-assessments";

export async function loadPastAssessments(teacherId?: string): Promise<PastAssessmentRow[]> {
  let query = createSupabaseAdminClient()
    .from("past_assessments")
    .select(
      "id, slot_id, teacher_id, outcome, created_at, applications(lead_student_name, grade_applying, students(full_name))",
    );
  if (teacherId) query = query.eq("teacher_id", teacherId);
  const { data, error } = await query;
  if (error) console.error("[past-assessments] couldn't be read:", error.message);
  return (data ?? []) as unknown as PastAssessmentRow[];
}
