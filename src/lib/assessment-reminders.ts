import type { SupabaseClient } from "@supabase/supabase-js";

// A teacher can record the result before the slot's start time, and that slot
// must not get "your assessment starts soon" messages afterwards. An
// application holds one slot and one result at a time (a class change clears
// the old result), so any result means this slot is done. If the lookup fails
// the reminders still go out: an extra one is better than a missed assessment.
export async function withoutRecordedResult<T extends { application_id: string }>(
  admin: Pick<SupabaseClient, "from">,
  slots: T[],
): Promise<T[]> {
  if (slots.length === 0) return slots;
  const { data, error } = await admin
    .from("assessment_results")
    .select("application_id")
    .in("application_id", slots.map((s) => s.application_id));
  if (error) {
    console.error("[assessment-reminders] result lookup failed", error);
    return slots;
  }
  const assessed = new Set((data ?? []).map((r) => r.application_id as string));
  return slots.filter((s) => !assessed.has(s.application_id));
}
