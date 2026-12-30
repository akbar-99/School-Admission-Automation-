import type { TeacherResultRow, TeacherSlotRow } from "./teacher-stats";

// An assessment whose result was replaced by a retest or a class change
// (0091). The teacher still conducted it, so it still counts for them.
export interface PastAssessmentRow {
  id: string;
  slot_id: string | null;
  teacher_id: string | null;
  outcome: TeacherResultRow["outcome"];
  created_at: string;
  applications: TeacherSlotRow["applications"];
}

// Adds past assessments to the slots and results the teacher stats are
// counted from. A retest unlinks the old slot from the applicant, so the slot
// is linked again here, under the past assessment's own id: the applicant's id
// belongs to their newer slot.
export function withPastAssessments(
  slots: TeacherSlotRow[],
  results: TeacherResultRow[],
  past: PastAssessmentRow[],
  range: { from?: string; to?: string } = {},
): { slots: TeacherSlotRow[]; results: TeacherResultRow[] } {
  const slotIds = new Set(slots.map((s) => s.id));
  const counted = past.filter((p) =>
    // `slots` is already limited to the dates shown. Without a slot, the day
    // the result was recorded decides.
    p.slot_id
      ? slotIds.has(p.slot_id)
      : (!range.from || p.created_at.slice(0, 10) >= range.from) &&
        (!range.to || p.created_at.slice(0, 10) <= range.to),
  );
  const bySlot = new Map(counted.filter((p) => p.slot_id).map((p) => [p.slot_id, p]));
  return {
    slots: slots.map((s) => {
      const p = s.application_id ? undefined : bySlot.get(s.id);
      return p ? { ...s, application_id: p.id, applications: p.applications } : s;
    }),
    results: [
      ...results,
      ...counted.map((p) => ({ application_id: p.id, teacher_id: p.teacher_id, outcome: p.outcome })),
    ],
  };
}
