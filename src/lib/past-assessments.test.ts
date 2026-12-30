import { test } from "node:test";
import assert from "node:assert/strict";
import { withPastAssessments, type PastAssessmentRow } from "./past-assessments";
import type { TeacherSlotRow } from "./teacher-stats";

const child = { lead_student_name: "Child", students: null };
const slot = (id: string, teacher: string, application: string | null): TeacherSlotRow => ({
  id,
  teacher_id: teacher,
  starts_at: "2026-12-06T06:30:00Z",
  application_id: application,
  claimed_by_teacher: true,
  unavailable_reported: false,
  applications: application ? child : null,
});
const past = (id: string, slotId: string | null, teacher: string): PastAssessmentRow => ({
  id,
  slot_id: slotId,
  teacher_id: teacher,
  outcome: "FAIL",
  created_at: "2026-12-07T10:00:00Z",
  applications: child,
});

test("the first teacher keeps their assessment after a retest by another", () => {
  const out = withPastAssessments(
    [slot("s1", "first", null), slot("s2", "second", "app")],
    [{ application_id: "app", teacher_id: "second", outcome: "PASS" }],
    [past("p1", "s1", "first")],
  );
  assert.deepEqual(out.results.map((r) => [r.application_id, r.teacher_id, r.outcome]), [
    ["app", "second", "PASS"],
    ["p1", "first", "FAIL"],
  ]);
  assert.deepEqual(out.slots.map((s) => [s.application_id, s.applications?.lead_student_name]), [
    ["p1", "Child"],
    ["app", "Child"],
  ]);
});

test("the same teacher doing both is counted for both", () => {
  const out = withPastAssessments(
    [slot("s1", "t", null), slot("s2", "t", "app")],
    [{ application_id: "app", teacher_id: "t", outcome: "PASS" }],
    [past("p1", "s1", "t")],
  );
  assert.equal(out.results.filter((r) => r.teacher_id === "t").length, 2);
  assert.equal(out.slots.filter((s) => s.application_id).length, 2);
});

test("only assessments in the dates shown", () => {
  // Its slot isn't among the slots of these dates.
  assert.equal(withPastAssessments([], [], [past("p1", "s1", "t")]).results.length, 0);
  const noSlot = [past("p2", null, "t")];
  assert.equal(withPastAssessments([], [], noSlot, { from: "2026-12-01", to: "2026-12-31" }).results.length, 1);
  assert.equal(withPastAssessments([], [], noSlot, { from: "2026-12-08" }).results.length, 0);
  assert.equal(withPastAssessments([], [], noSlot, { to: "2026-12-06" }).results.length, 0);
});
