import type { AssessmentOutcome, SubjectResult } from "@/lib/types";

export interface AssessmentSummary {
  total: number;
  pass: number;
  fail: number;
  hold: number;
  passPct: number;
  failPct: number;
  holdPct: number;
  // Mean of each assessment's overall percentage (all its scored subjects
  // together); null when nothing in the set has a score.
  averagePct: number | null;
  // Per subject, in the order subjects first appear.
  subjectAverages: { subject: string; pct: number; count: number }[];
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function scored(subjects: SubjectResult[] | null) {
  return (subjects ?? []).filter((s) => typeof s.score === "number" && Number.isFinite(s.score));
}

export function summarizeAssessments(
  rows: readonly { outcome: AssessmentOutcome; subjects: SubjectResult[] | null }[],
): AssessmentSummary {
  const pass = rows.filter((r) => r.outcome === "PASS").length;
  const hold = rows.filter((r) => r.outcome === "HOLD").length;
  const fail = rows.length - pass - hold;

  const overall: number[] = [];
  const bySubject = new Map<string, number[]>();
  for (const r of rows) {
    const subjects = scored(r.subjects);
    if (subjects.length === 0) continue;
    let got = 0;
    let max = 0;
    for (const s of subjects) {
      const outOf = s.maxScore && s.maxScore > 0 ? s.maxScore : 100;
      got += s.score!;
      max += outOf;
      const list = bySubject.get(s.subject) ?? [];
      list.push((s.score! / outOf) * 100);
      bySubject.set(s.subject, list);
    }
    overall.push((got / max) * 100);
  }
  const mean = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

  return {
    total: rows.length,
    pass,
    fail,
    hold,
    passPct: percent(pass, rows.length),
    failPct: hold ? percent(fail, rows.length) : rows.length ? 100 - percent(pass, rows.length) : 0,
    holdPct: percent(hold, rows.length),
    averagePct: overall.length ? mean(overall) : null,
    subjectAverages: [...bySubject].map(([subject, xs]) => ({ subject, pct: mean(xs), count: xs.length })),
  };
}
