import { test } from "node:test";
import assert from "node:assert/strict";
import { inPeriod, parseAnchor, parsePeriod, periodRange } from "./history-period";

const TODAY = "2026-11-30"; // a Monday

test("unknown period means all time, with no date window", () => {
  assert.equal(parsePeriod(undefined), "all");
  assert.equal(parsePeriod("year"), "all");
  assert.equal(periodRange("all", "2026-11-12", TODAY), null);
  assert.equal(inPeriod("2020-01-01", null), true);
});

test("day: one date, previous and next day, no stepping past today", () => {
  const r = periodRange("day", "2026-11-23", TODAY)!;
  assert.deepEqual([r.start, r.end, r.prev, r.next], ["2026-11-23", "2026-11-23", "2026-11-22", "2026-11-24"]);
  assert.equal(r.label, "Mon, 23 Nov 2026");
  const today = periodRange("day", undefined, TODAY)!;
  assert.equal(today.start, TODAY);
  assert.equal(today.next, null);
  assert.equal(today.isCurrent, true);
});

test("week runs Monday to Sunday, including from a Sunday", () => {
  const r = periodRange("week", "2026-11-29", TODAY)!; // Sunday
  assert.deepEqual([r.start, r.end, r.prev, r.next], ["2026-11-23", "2026-11-29", "2026-11-16", "2026-11-30"]);
  assert.equal(r.label, "23 Nov – 29 Nov 2026");
  assert.equal(r.isCurrent, false);
  const across = periodRange("week", "2026-01-01", TODAY)!;
  assert.equal(across.label, "29 Dec 2025 – 4 Jan 2026");
});

test("month covers the whole calendar month, including February", () => {
  const r = periodRange("month", "2026-02-14", TODAY)!;
  assert.deepEqual([r.start, r.end, r.prev, r.next], ["2026-02-01", "2026-02-28", "2026-01-01", "2026-03-01"]);
  assert.equal(r.label, "February 2026");
  const now = periodRange("month", "2026-11", TODAY)!;
  assert.equal(now.end, "2026-11-30");
  assert.equal(now.next, null);
  assert.equal(now.isCurrent, true);
});

test("bad or future dates fall back to today", () => {
  assert.equal(parseAnchor("2026-02-30"), null);
  assert.equal(parseAnchor("hello"), null);
  assert.equal(parseAnchor("2026-11"), "2026-11-01");
  assert.equal(periodRange("day", "2027-05-01", TODAY)!.start, TODAY);
  assert.equal(periodRange("day", "not-a-date", TODAY)!.start, TODAY);
});

test("a date is in the window only between its first and last day", () => {
  const week = periodRange("week", "2026-11-25", TODAY)!;
  assert.equal(inPeriod("2026-11-22", week), false);
  assert.equal(inPeriod("2026-11-23", week), true);
  assert.equal(inPeriod("2026-11-29", week), true);
  assert.equal(inPeriod("2026-11-30", week), false);
});
