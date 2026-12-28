import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import type { AssessmentSummary } from "@/lib/assessment-stats";
import { fitText, pdfSafeText, wrapText } from "@/lib/pdf-text";
import { outcomeLabel, type AssessmentOutcome } from "@/lib/types";

// Brand palette (matches admissions-pdf.ts / result-pdf.ts / the web theme).
const TEAL = rgb(0x1b / 255, 0x7e / 255, 0x9a / 255);
const INK = rgb(0x14 / 255, 0x32 / 255, 0x3b / 255);
const GREY = rgb(0x5c / 255, 0x72 / 255, 0x7a / 255);
const GREEN = rgb(0x2f / 255, 0x8f / 255, 0x6b / 255);
const RED = rgb(0xc0 / 255, 0x39 / 255, 0x2b / 255);
const AMBER = rgb(0xb4 / 255, 0x76 / 255, 0x12 / 255);
const LINE = rgb(0xe0 / 255, 0xe9 / 255, 0xea / 255);
const SOFT = rgb(0xf4 / 255, 0xf7 / 255, 0xf7 / 255);
const WHITE = rgb(1, 1, 1);

export interface TeacherHistoryPdfRow {
  date: string; // e.g. "23 Nov 2026"
  time: string; // e.g. "11:30 pm"
  student: string;
  grade: string;
  parent: string;
  scores: string[]; // one line per subject, e.g. "Maths: 78/100"
  outcome: AssessmentOutcome;
  remarks: string | null;
}

export interface TeacherHistoryPdfInput {
  schoolName: string;
  schoolPhone: string;
  schoolEmail: string;
  logo: Uint8Array | null;
  generatedAt: string; // already formatted, with time zone
  teacherName: string;
  periodLabel: string; // "23 Nov – 29 Nov 2026", "All time"
  timezoneLabel: string; // "IST"
  summary: AssessmentSummary;
  rows: TeacherHistoryPdfRow[];
}

// Landscape A4: the table needs the width.
const W = 841.89;
const H = 595.28;
const M = 40;
const RIGHT = W - M;
const CONTENT_W = RIGHT - M;
const FOOTER_SPACE = 52;

const COLS = [
  { key: "n", label: "#", w: 24 },
  { key: "when", label: "DATE & TIME", w: 86 },
  { key: "student", label: "STUDENT", w: 128 },
  { key: "grade", label: "GRADE", w: 58 },
  { key: "parent", label: "PARENT", w: 118 },
  { key: "scores", label: "SCORES", w: 150 },
  { key: "result", label: "RESULT", w: 72 },
  { key: "remarks", label: "REMARKS", w: CONTENT_W - 636 },
] as const;
type ColKey = (typeof COLS)[number]["key"];

const CELL_PAD = 6;
const SIZE = 8.5;
const LEAD = 11; // line height in table cells

export async function generateTeacherHistoryPdf(input: TeacherHistoryPdfInput): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const safe = (s: string | null | undefined, fallback = "—") => pdfSafeText(s, font, fallback);
  // Document properties are Unicode — no font limits there.
  doc.setTitle(`Assessment report: ${input.teacherName} (${input.periodLabel})`);
  doc.setAuthor(input.schoolName);

  const teacher = safe(input.teacherName);
  const period = safe(input.periodLabel);

  let page = doc.addPage([W, H]);
  let y = H - M;

  const text = (s: string, x: number, yy: number, size: number, f: PDFFont = font, color: RGB = INK) =>
    page.drawText(s, { x, y: yy, size, font: f, color });
  const textRight = (s: string, rightX: number, yy: number, size: number, f: PDFFont = font, color: RGB = INK) =>
    text(s, rightX - f.widthOfTextAtSize(s, size), yy, size, f, color);

  // ---- Letterhead: logo, school, contact | title, generated ----
  let nameX = M;
  if (input.logo) {
    try {
      const png = await doc.embedPng(input.logo);
      const h = 40;
      const w = (png.width / png.height) * h;
      page.drawImage(png, { x: M, y: y - h, width: w, height: h });
      nameX = M + w + 14;
    } catch {
      // A bad logo image just leaves the school name on its own.
    }
  }
  text(safe(input.schoolName), nameX, y - 18, 16, bold, TEAL);
  text(safe(`${input.schoolPhone}  ·  ${input.schoolEmail}`, ""), nameX, y - 34, 9, font, GREY);
  textRight("ASSESSMENT REPORT", RIGHT, y - 16, 14, bold, INK);
  textRight(safe(`Generated ${input.generatedAt}`), RIGHT, y - 30, 9, font, GREY);
  y -= 50;
  page.drawLine({ start: { x: M, y }, end: { x: RIGHT, y }, thickness: 1.5, color: TEAL });
  y -= 22;

  // ---- Who / when ----
  const details: [string, string][] = [
    ["TEACHER", teacher],
    ["PERIOD", period],
    ["TIMES SHOWN IN", safe(input.timezoneLabel)],
  ];
  const detailW = CONTENT_W / details.length;
  details.forEach(([label, value], i) => {
    const x = M + i * detailW;
    text(label, x, y, 7.5, bold, GREY);
    text(fitText(value, bold, 12, detailW - 16), x, y - 16, 12, bold, INK);
  });
  y -= 36;

  // ---- Summary tiles ----
  const s = input.summary;
  const tiles: { label: string; value: string; note: string; color: RGB }[] = [
    { label: "ASSESSED", value: String(s.total), note: s.total === 1 ? "assessment" : "assessments", color: INK },
    { label: "ELIGIBLE", value: String(s.pass), note: `${s.passPct}%`, color: GREEN },
    { label: "NOT ELIGIBLE", value: String(s.fail), note: `${s.failPct}%`, color: RED },
    // Only when there are any, so other reports look as before.
    ...(s.hold > 0 ? [{ label: "ON HOLD", value: String(s.hold), note: `${s.holdPct}%`, color: AMBER }] : []),
    {
      label: "AVERAGE SCORE",
      value: s.averagePct == null ? "—" : `${s.averagePct}%`,
      note: s.averagePct == null ? "no scores" : "across all subjects",
      color: TEAL,
    },
  ];
  const gap = 12;
  const tileW = (CONTENT_W - gap * (tiles.length - 1)) / tiles.length;
  const tileH = 56;
  tiles.forEach((t, i) => {
    const x = M + i * (tileW + gap);
    page.drawRectangle({ x, y: y - tileH, width: tileW, height: tileH, color: SOFT, borderColor: LINE, borderWidth: 0.75 });
    page.drawRectangle({ x, y: y - tileH, width: 3, height: tileH, color: t.color });
    text(t.label, x + 14, y - 16, 7.5, bold, GREY);
    text(t.value, x + 14, y - 42, 22, bold, t.color);
    text(t.note, x + 18 + bold.widthOfTextAtSize(t.value, 22), y - 41, 9, font, GREY);
  });
  y -= tileH + 16;

  if (s.subjectAverages.length > 0) {
    const label = "Subject averages:";
    text(label, M, y, 9, bold, INK);
    const list = s.subjectAverages.map((a) => `${safe(a.subject)} ${a.pct}%`).join("   ·   ");
    text(fitText(list, font, 9, CONTENT_W - bold.widthOfTextAtSize(label, 9) - 8), M + bold.widthOfTextAtSize(label, 9) + 8, y, 9, font, INK);
    y -= 20;
  } else {
    y -= 4;
  }

  // ---- Table ----
  const colX = new Map<ColKey, number>();
  COLS.reduce((x, c) => (colX.set(c.key, x), x + c.w), M);
  const inner = (key: ColKey) => COLS.find((c) => c.key === key)!.w - CELL_PAD * 2;

  const headerRow = () => {
    page.drawRectangle({ x: M, y: y - 20, width: CONTENT_W, height: 20, color: TEAL });
    for (const c of COLS) text(c.label, colX.get(c.key)! + CELL_PAD, y - 13.5, 7.5, bold, WHITE);
    y -= 20;
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = H - M;
    text(fitText(`Assessment report  ·  ${teacher}  ·  ${period} (continued)`, font, 9, CONTENT_W), M, y - 4, 9, font, GREY);
    y -= 18;
    headerRow();
  };
  headerRow();

  if (input.rows.length === 0) {
    const msg = "No assessments were recorded in this period.";
    page.drawRectangle({ x: M, y: y - 36, width: CONTENT_W, height: 36, color: SOFT });
    text(msg, M + (CONTENT_W - font.widthOfTextAtSize(msg, 10)) / 2, y - 22, 10, font, GREY);
    y -= 36;
  }

  input.rows.forEach((r, i) => {
    const cells: Record<ColKey, { lines: string[]; f: PDFFont; color: RGB }> = {
      n: { lines: [String(i + 1)], f: font, color: GREY },
      when: { lines: [safe(r.date), safe(r.time, "")].filter(Boolean), f: font, color: INK },
      student: { lines: wrapText(safe(r.student), bold, SIZE, inner("student"), 2), f: bold, color: INK },
      grade: { lines: wrapText(safe(r.grade), font, SIZE, inner("grade"), 2), f: font, color: INK },
      parent: { lines: wrapText(safe(r.parent), font, SIZE, inner("parent"), 2), f: font, color: INK },
      scores: {
        lines: r.scores.length
          ? r.scores.slice(0, 4).map((line, j) =>
              j === 3 && r.scores.length > 4
                ? `+${r.scores.length - 3} more`
                : fitText(safe(line), font, SIZE, inner("scores")),
            )
          : ["—"],
        f: font,
        color: INK,
      },
      result: {
        lines: [outcomeLabel(r.outcome)],
        f: bold,
        color: r.outcome === "PASS" ? GREEN : r.outcome === "HOLD" ? AMBER : RED,
      },
      remarks: { lines: wrapText(safe(r.remarks), font, SIZE, inner("remarks"), 4), f: font, color: GREY },
    };
    const lineCount = Math.max(...Object.values(cells).map((c) => c.lines.length || 1));
    const rowH = Math.max(24, lineCount * LEAD + 12);

    if (y - rowH < FOOTER_SPACE) newPage();
    if (i % 2 === 1) page.drawRectangle({ x: M, y: y - rowH, width: CONTENT_W, height: rowH, color: SOFT });
    for (const c of COLS) {
      const cell = cells[c.key];
      cell.lines.forEach((line, j) => {
        const color = c.key === "when" && j === 1 ? GREY : cell.color;
        text(line, colX.get(c.key)! + CELL_PAD, y - 14 - j * LEAD, SIZE, cell.f, color);
      });
    }
    y -= rowH;
    page.drawLine({ start: { x: M, y }, end: { x: RIGHT, y }, thickness: 0.5, color: LINE });
  });

  // ---- Footer on every page ----
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: 36 }, end: { x: RIGHT, y: 36 }, thickness: 0.5, color: LINE });
    const foot = fitText(
      `${safe(input.schoolName)}  ·  Assessment report for ${teacher}  ·  Confidential, computer-generated.`,
      font,
      7.5,
      CONTENT_W - 80,
    );
    p.drawText(foot, { x: M, y: 24, size: 7.5, font, color: GREY });
    const num = `Page ${i + 1} of ${pages.length}`;
    p.drawText(num, { x: RIGHT - font.widthOfTextAtSize(num, 7.5), y: 24, size: 7.5, font, color: GREY });
  });

  return Buffer.from(await doc.save());
}
