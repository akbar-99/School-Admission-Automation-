import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeAssessments } from "./assessment-stats";

const sub = (subject: string, score: number | null, maxScore: number | null = 100) => ({
  subject,
  score,
  maxScore,
  comment: null,
  file: null,
});

test("counts, percentages and averages across assessments", () => {
  const s = summarizeAssessments([
    { outcome: "PASS", subjects: [sub("Maths", 90), sub("English", 70)] }, // 80%
    { outcome: "PASS", subjects: [sub("Maths", 40, 50), sub("English", 30, 50)] }, // 70%
    { outcome: "FAIL", subjects: [sub("Maths", 30)] }, // 30%
  ]);
  assert.deepEqual([s.total, s.pass, s.fail, s.passPct, s.failPct], [3, 2, 1, 67, 33]);
  assert.equal(s.averagePct, 60);
  assert.deepEqual(s.subjectAverages, [
    { subject: "Maths", pct: 67, count: 3 },
    { subject: "English", pct: 65, count: 2 },
  ]);
});

test("nothing recorded: zeros and no average", () => {
  const s = summarizeAssessments([]);
  assert.deepEqual([s.total, s.passPct, s.failPct, s.averagePct], [0, 0, 0, null]);
  const unscored = summarizeAssessments([{ outcome: "PASS", subjects: [sub("Maths", null)] }]);
  assert.equal(unscored.averagePct, null);
  assert.deepEqual(unscored.subjectAverages, []);
});

test("on hold is counted on its own, not as not eligible", () => {
  const s = summarizeAssessments([
    { outcome: "PASS", subjects: null },
    { outcome: "PASS", subjects: null },
    { outcome: "HOLD", subjects: null },
    { outcome: "FAIL", subjects: null },
  ]);
  assert.deepEqual([s.pass, s.fail, s.hold, s.passPct, s.failPct, s.holdPct], [2, 1, 1, 50, 25, 25]);
});
