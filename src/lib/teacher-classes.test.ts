import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTeacherClasses } from "./teacher-classes";

const s = (grade_applying: string | null) => ({ applications: { grade_applying } });

test("splits booked assessments and results by class, most booked first", () => {
  assert.deepEqual(
    computeTeacherClasses({
      booked: [s("STD 10"), s("STD 2"), s("STAGE 4"), s("STAGE 4"), s("STAGE 4")],
      eligible: [s("STAGE 4"), s("STD 2")],
      notEligible: [s("STAGE 4")],
      onHold: [s("STAGE 4")],
    }),
    [
      { className: "STAGE 4", booked: 3, eligible: 1, notEligible: 1, onHold: 1 },
      { className: "STD 2", booked: 1, eligible: 1, notEligible: 0, onHold: 0 },
      { className: "STD 10", booked: 1, eligible: 0, notEligible: 0, onHold: 0 },
    ],
  );
});

test("missing class is kept, so totals still add up", () => {
  assert.deepEqual(computeTeacherClasses({ booked: [s(null), { applications: null }], eligible: [s(" ")], notEligible: [], onHold: [] }), [
    { className: "Not recorded", booked: 2, eligible: 1, notEligible: 0, onHold: 0 },
  ]);
});
