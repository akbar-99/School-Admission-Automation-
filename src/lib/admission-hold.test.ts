import { test } from "node:test";
import assert from "node:assert/strict";
import { academicYearLabel, holdYearOptions, isEarlyReturn, withHold } from "./admission-hold";

test("academic year label", () => {
  assert.equal(academicYearLabel(2028), "2028-29");
  assert.equal(academicYearLabel(2027), "2027-28");
  assert.equal(academicYearLabel(2099), "2099-00");
  assert.equal(academicYearLabel(2008), "2008-09");
});

test("export status text mentions the hold", () => {
  assert.equal(withHold("Enrolled", 2028), "Enrolled (on hold for 2028-29)");
  assert.equal(withHold("Enrolled", null), "Enrolled");
});

test("hold year options start the year after the current admission year", () => {
  assert.deepEqual(holdYearOptions(2027), [2028, 2029, 2030]);
  assert.deepEqual(holdYearOptions(2027, 1), [2028]);
});

test("bringing back before the held-for year is an early return", () => {
  assert.equal(isEarlyReturn(2028, 2027), true);
  assert.equal(isEarlyReturn(2028, 2028), false);
  assert.equal(isEarlyReturn(2028, 2029), false);
  assert.equal(isEarlyReturn(null, 2027), false);
});
