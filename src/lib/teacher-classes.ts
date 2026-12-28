// One teacher's booked assessments split by class, with their results. Kept
// out of teacher-stats.ts because that module is server-only and the Team
// dashboard computes this in the browser.

interface ClassSlot {
  applications: { grade_applying?: string | null } | null;
}

export interface TeacherClass {
  className: string;
  booked: number;
  eligible: number;
  notEligible: number;
  onHold: number;
}

export function classKey(slot: ClassSlot): string {
  return slot.applications?.grade_applying?.trim() || "Not recorded";
}

// Pass the teacher's own bucket slots, so the classes add up to exactly the
// teacher's headline numbers.
export function computeTeacherClasses(slots: {
  booked: ClassSlot[];
  eligible: ClassSlot[];
  notEligible: ClassSlot[];
  onHold: ClassSlot[];
}): TeacherClass[] {
  const byClass = new Map<string, TeacherClass>();
  for (const key of ["booked", "eligible", "notEligible", "onHold"] as const) {
    for (const slot of slots[key]) {
      const className = classKey(slot);
      const entry = byClass.get(className) ?? { className, booked: 0, eligible: 0, notEligible: 0, onHold: 0 };
      entry[key] += 1;
      byClass.set(className, entry);
    }
  }
  return [...byClass.values()].sort(
    (a, b) => b.booked - a.booked || a.className.localeCompare(b.className, "en", { numeric: true }),
  );
}
