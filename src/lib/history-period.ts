// Day / week / month windows for the teacher's Assessment history filter.
// Pure calendar arithmetic on "YYYY-MM-DD" strings: the caller converts
// instants to school-timezone dates first, so nothing here depends on the
// server's own clock or zone. Weeks run Monday to Sunday, the same as the
// weekly slot ledger.

export type HistoryPeriod = "all" | "day" | "week" | "month";

export const HISTORY_PERIODS: { value: HistoryPeriod; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

export interface PeriodRange {
  period: Exclude<HistoryPeriod, "all">;
  start: string; // first day, inclusive
  end: string; // last day, inclusive
  anchor: string; // the date the window was built from (for the date picker)
  label: string;
  prev: string; // a date inside the previous window
  next: string | null; // a date inside the next window; null once it would start after today
  isCurrent: boolean; // today falls inside this window
}

export function parsePeriod(raw: string | undefined): HistoryPeriod {
  return raw === "day" || raw === "week" || raw === "month" ? raw : "all";
}

const pad = (n: number) => String(n).padStart(2, "0");

function toUtc(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function toYmd(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function shiftDays(ymd: string, days: number): string {
  return toYmd(new Date(toUtc(ymd).getTime() + days * 86_400_000));
}

// Accepts "YYYY-MM-DD" (date picker) or "YYYY-MM" (month picker, read as the
// 1st). Anything else, or an impossible date like 2026-02-30, is null.
export function parseAnchor(raw: string | undefined): string | null {
  const match = raw?.trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!match) return null;
  const ymd = `${match[1]}-${match[2]}-${match[3] ?? "01"}`;
  const year = Number(match[1]);
  if (year < 2000 || year > 2099) return null;
  return toYmd(toUtc(ymd)) === ymd ? ymd : null;
}

function format(ymd: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(toUtc(ymd));
}

function weekLabel(start: string, end: string): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const from = format(start, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  return `${from} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
}

// The window for `period` containing `dateRaw` (today when it's missing,
// invalid or in the future). Null for "all".
export function periodRange(period: HistoryPeriod, dateRaw: string | undefined, today: string): PeriodRange | null {
  if (period === "all") return null;
  const parsed = parseAnchor(dateRaw);
  const anchor = parsed && parsed <= today ? parsed : today;

  let start: string;
  let end: string;
  let prev: string;
  let next: string;
  let label: string;
  if (period === "day") {
    start = end = anchor;
    prev = shiftDays(anchor, -1);
    next = shiftDays(anchor, 1);
    label = format(anchor, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  } else if (period === "week") {
    const weekday = toUtc(anchor).getUTCDay(); // 0 = Sunday
    start = shiftDays(anchor, weekday === 0 ? -6 : 1 - weekday);
    end = shiftDays(start, 6);
    prev = shiftDays(start, -7);
    next = shiftDays(start, 7);
    label = weekLabel(start, end);
  } else {
    const [y, m] = anchor.split("-").map(Number);
    start = `${y}-${pad(m)}-01`;
    end = toYmd(new Date(Date.UTC(y, m, 0))); // day 0 of next month = last day of this one
    prev = toYmd(new Date(Date.UTC(y, m - 2, 1)));
    next = toYmd(new Date(Date.UTC(y, m, 1)));
    label = format(start, { month: "long", year: "numeric" });
  }

  return {
    period,
    start,
    end,
    anchor,
    label,
    prev,
    next: next <= today ? next : null,
    isCurrent: start <= today && today <= end,
  };
}

export function inPeriod(ymd: string, range: PeriodRange | null): boolean {
  return !range || (range.start <= ymd && ymd <= range.end);
}
