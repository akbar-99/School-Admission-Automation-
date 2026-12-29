import assert from "node:assert/strict";
import { test } from "node:test";
import {
  broadwayAccepts,
  broadwayGradeKey,
  classTimingProblem,
  FALLBACK_TIMINGS,
  formatClassTiming,
  parseClassTiming,
  preferenceFollows,
  timingsForGrade,
} from "./class-timing";

test("every built-in timing reads back exactly as written", () => {
  for (const { label } of FALLBACK_TIMINGS) assert.equal(formatClassTiming(parseClassTiming(label)!), label);
});

test("a KG timing takes hours, noon included", () => {
  assert.equal(
    formatClassTiming({ days: "Sunday - Thursday", start: "10:00", end: "12:00" }),
    "Sunday - Thursday, 10:00 AM - 12:00 PM IST",
  );
  assert.deepEqual(parseClassTiming("Sunday - Thursday, 12:15 PM - 1:00 PM IST"), {
    days: "Sunday - Thursday",
    start: "12:15",
    end: "13:00",
  });
});

test("free text and unknown days aren't guessed at", () => {
  assert.equal(parseClassTiming("Weekends only"), null);
  assert.equal(parseClassTiming("Monday to Thursday"), null);
});

test("the end must be after the start", () => {
  assert.ok(classTimingProblem("Monday - Friday, 1:00 PM - 9:00 AM IST"));
  assert.equal(classTimingProblem("Monday - Friday, 9:00 AM - 1:00 PM IST"), null);
  assert.equal(classTimingProblem("Monday to Friday"), null);
});

test("a grade sees its own timings first", () => {
  assert.equal(broadwayGradeKey("KG 1"), "KG1");
  assert.equal(broadwayGradeKey("STAGE 6"), 6);
  assert.equal(broadwayGradeKey("G1"), 1);
  assert.equal(broadwayGradeKey(""), null);
  assert.deepEqual(timingsForGrade(FALLBACK_TIMINGS, "KG 2").suited, ["Monday to Friday", "Sunday to Thursday"]);
});

test("days alone are accepted only when they point to one timing", () => {
  const one = [{ label: "Sunday - Thursday, 9:30 AM - 11:00 AM IST", grades: ["KG1"] }];
  const two = [...one, { label: "Sunday - Thursday, 11:30 AM - 1:00 PM IST", grades: ["KG1"] }];
  assert.equal(broadwayAccepts(one, "KG 1", "Sunday to Thursday"), true);
  assert.equal(broadwayAccepts(two, "KG 1", "Sunday to Thursday"), false);
  assert.equal(broadwayAccepts(two, "KG 1", "Sunday - Thursday, 11:30 AM - 1:00 PM IST"), true);
  assert.equal(broadwayAccepts(two, "KG 2", "Sunday - Thursday, 11:30 AM - 1:00 PM IST"), false);
});

test("a family's choice follows new hours, not new days", () => {
  assert.equal(preferenceFollows("Monday to Friday", "Monday - Friday, 9:30 AM - 11:00 AM IST"), true);
  assert.equal(preferenceFollows("Monday to Friday", "Sunday - Thursday, 9:30 AM - 11:00 AM IST"), false);
  assert.equal(preferenceFollows("Monday to Friday", null), false);
});
