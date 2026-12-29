// Class timings are plain text ("Monday - Friday, 9:30 AM - 12:55 PM IST", or
// "Monday to Friday" with no hours) and Broadway matches them by days and
// hours, so whatever is built here must read the way Broadway writes its own.

// The day ranges Broadway knows.
export const TIMING_DAYS = ["Monday - Friday", "Sunday - Thursday", "Sunday - Friday"] as const;
export type TimingDays = (typeof TIMING_DAYS)[number];

export interface ClassTiming {
  days: TimingDays;
  start: string | null; // "09:30"
  end: string | null;
}

export interface TimingOption {
  label: string;
  // Broadway's own grade keys: 1-8, "KG1", "KG2".
  grades: (number | string)[];
}

// Shown only when Broadway can't be reached.
export const FALLBACK_TIMINGS: TimingOption[] = [
  { label: "Monday - Friday, 9:30 AM - 12:55 PM IST", grades: [1, 2, 3] },
  { label: "Sunday - Thursday, 11:20 AM - 2:45 PM IST", grades: [1, 2, 3] },
  { label: "Monday - Friday, 9:30 AM - 1:55 PM IST", grades: [4, 5, 6, 7, 8] },
  { label: "Sunday - Thursday, 9:30 AM - 1:55 PM IST", grades: [4, 5, 6, 7, 8] },
  { label: "Monday to Friday", grades: ["KG1", "KG2"] },
  { label: "Sunday to Thursday", grades: ["KG1", "KG2"] },
];

function to12(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export function formatClassTiming(t: ClassTiming): string {
  return t.start && t.end
    ? `${t.days}, ${to12(t.start)} - ${to12(t.end)} IST`
    : t.days.replace(" - ", " to ");
}

const TIMING_TEXT =
  /^(monday|sunday)\s*(?:-|–|to)\s*(friday|thursday)(?:,?\s*(\d{1,2}):(\d{2})\s*(am|pm)\s*(?:-|–|to)\s*(\d{1,2}):(\d{2})\s*(am|pm)(?:\s*ist)?)?$/i;

// null for text that isn't in either of the two shapes above.
export function parseClassTiming(text: string): ClassTiming | null {
  const m = TIMING_TEXT.exec(text.trim());
  if (!m) return null;
  const days = TIMING_DAYS.find((d) => d.toLowerCase() === `${m[1]} - ${m[2]}`.toLowerCase());
  if (!days) return null;
  if (!m[3]) return { days, start: null, end: null };
  const to24 = (h: string, min: string, half: string) =>
    `${String((Number(h) % 12) + (half.toLowerCase() === "pm" ? 12 : 0)).padStart(2, "0")}:${min}`;
  return { days, start: to24(m[3], m[4], m[5]), end: to24(m[6], m[7], m[8]) };
}

export function classTimingProblem(text: string): string | null {
  const t = parseClassTiming(text);
  return t?.start && t.end && t.start >= t.end ? "The class must end after it starts." : null;
}

// "KG 1" -> "KG1"; "STD 5", "STAGE 5", "G5" -> 5.
export function broadwayGradeKey(grade: string): number | string | null {
  const digits = grade.match(/\d+/)?.[0];
  if (!digits) return null;
  return /kg/i.test(grade) ? `KG${digits}` : Number(digits);
}

export const sameTiming = (a: string, b: string) => {
  const x = parseClassTiming(a);
  const y = parseClassTiming(b);
  return x && y ? formatClassTiming(x) === formatClassTiming(y) : a.trim() === b.trim();
};

// The timings offered to a grade; all of them until a grade is typed.
export function timingsForGrade(options: TimingOption[], grade: string): string[] {
  const key = broadwayGradeKey(grade);
  return [...new Set(options.filter((o) => key === null || o.grades.includes(key)).map((o) => o.label))];
}

// The same, split by days and in order of the clock.
export function timingsByDays(options: TimingOption[], grade: string): { days: TimingDays; timings: string[] }[] {
  const all = timingsForGrade(options, grade).flatMap((label) => {
    const t = parseClassTiming(label);
    return t ? [{ label, days: t.days, order: `${t.start ?? ""}-${t.end ?? ""}` }] : [];
  });
  return TIMING_DAYS.map((days) => ({
    days,
    timings: all
      .filter((t) => t.days === days)
      .sort((a, b) => a.order.localeCompare(b.order))
      .map((t) => t.label),
  })).filter((g) => g.timings.length > 0);
}

// Just the hours, for a list already under its days: "10:00 AM - 11:30 AM".
export function timingHours(text: string): string {
  const t = parseClassTiming(text);
  return t?.start && t.end ? `${to12(t.start)} - ${to12(t.end)}` : "Days only";
}

// Broadway also takes days alone, when the grade has just one timing on them.
export function broadwayAccepts(options: TimingOption[], grade: string, timing: string): boolean {
  const suited = timingsForGrade(options, grade);
  if (suited.some((label) => sameTiming(label, timing))) return true;
  const t = parseClassTiming(timing);
  return Boolean(t && !t.start && suited.filter((label) => parseClassTiming(label)?.days === t.days).length === 1);
}

// Enrolment places a family by comparing their chosen timing with the
// section's, as text. When a section only gains or changes its hours, families
// who chose it and aren't enrolled yet must move to the new text with it. New
// days are a different choice, so theirs is left alone.
export function preferenceFollows(before: string | null, after: string | null): boolean {
  if (!before || !after || before === after) return false;
  const a = parseClassTiming(before);
  const b = parseClassTiming(after);
  return Boolean(a && b && a.days === b.days);
}
