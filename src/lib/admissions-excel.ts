import "server-only";
import ExcelJS from "exceljs";
import { STATUS_LABEL, leadSourceLabel } from "@/lib/types";
import { withHold } from "@/lib/admission-hold";
import { TEMPERATURE_LABEL } from "@/lib/lead-scoring";
import type { AdmissionsReportRow } from "@/lib/admissions-report";
import { countList, summarizeAdmissions, type CountLine } from "@/lib/admissions-summary";

const TEAL = "FF1B7E9A";
const INK = "FF14323B";
const GREY = "FF5C727A";
const SOFT = "FFEEF3F3";
const WHITE = "FFFFFFFF";

export interface AdmissionsReportExcelInput {
  schoolName: string;
  schoolPhone: string;
  schoolEmail: string;
  logo: Uint8Array | null;
  generatedAt: string; // already formatted
  filterSummary: string;
  rows: AdmissionsReportRow[];
}

const COLUMNS: { key: string; header: string; width: number }[] = [
  { key: "student", header: "Student", width: 24 },
  { key: "parent", header: "Parent", width: 22 },
  { key: "phone", header: "Phone", width: 16 },
  { key: "category", header: "Category", width: 12 },
  { key: "grade", header: "Grade", width: 10 },
  { key: "status", header: "Status", width: 20 },
  { key: "lead_source", header: "Lead source", width: 16 },
  { key: "lead_score", header: "Lead score", width: 16 },
  { key: "admission_no", header: "Admission No.", width: 16 },
  { key: "section", header: "Section", width: 12 },
  { key: "created", header: "Created", width: 16 },
  { key: "remarks", header: "Remarks", width: 30 },
];

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export async function generateAdmissionsReportExcel(
  input: AdmissionsReportExcelInput,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = input.schoolName;
  workbook.created = new Date();

  // Rows 1–3 letterhead, 4 filters, 5–7 summary, 8 column headers (frozen
  // with everything above it), data from 9.
  const HEADER_ROW = 8;
  const sheet = workbook.addWorksheet("Admissions Report", {
    views: [{ state: "frozen", ySplit: HEADER_ROW }],
  });
  sheet.columns = COLUMNS.map((c) => ({ key: c.key, width: c.width }));

  if (input.logo) {
    try {
      const imageId = workbook.addImage({ buffer: input.logo as unknown as ExcelJS.Buffer, extension: "png" });
      sheet.addImage(imageId, {
        tl: { col: 0.15, row: 0.15 },
        ext: { width: 120, height: 78 },
      });
    } catch {
      // logo is optional
    }
  }

  const lastCol = String.fromCharCode(64 + COLUMNS.length); // e.g. "I"
  sheet.mergeCells(`B1:${lastCol}1`);
  sheet.getCell("B1").value = input.schoolName;
  sheet.getCell("B1").font = { size: 16, bold: true, color: { argb: TEAL } };

  sheet.mergeCells(`B2:${lastCol}2`);
  sheet.getCell("B2").value = `${input.schoolPhone}  ·  ${input.schoolEmail}`;
  sheet.getCell("B2").font = { size: 10, color: { argb: GREY } };

  sheet.mergeCells(`B3:${lastCol}3`);
  sheet.getCell("B3").value = "ADMISSIONS REPORT";
  sheet.getCell("B3").font = { size: 12, bold: true, color: { argb: INK } };

  const records = `${input.rows.length} record${input.rows.length === 1 ? "" : "s"}`;
  sheet.mergeCells(`B4:${lastCol}4`);
  sheet.getCell("B4").value = `Filters: ${input.filterSummary}   ·   Generated: ${input.generatedAt}   ·   ${records}`;
  sheet.getCell("B4").font = { size: 10, color: { argb: GREY } };

  // ---- Summary box, same as the PDF: the dashboard's four totals, then
  // counts by status and by lead source for the records below ----
  const summary = summarizeAdmissions(input.rows);
  const summaryRows: [string, string, boolean][] = [
    [
      "Totals",
      `Total applications ${summary.total}   ·   Enrolled ${summary.enrolled}   ·   ` +
        `Awaiting payment ${summary.awaitingPayment}   ·   Needs admin ${summary.needsAdmin}`,
      true,
    ],
    ["By status", countList(summary.byStatus) || "—", false],
    ["By lead source", countList(summary.bySource) || "—", false],
  ];
  summaryRows.forEach(([label, value, strong], i) => {
    const rowNo = 5 + i;
    sheet.mergeCells(`C${rowNo}:${lastCol}${rowNo}`);
    const labelCell = sheet.getCell(`B${rowNo}`);
    const valueCell = sheet.getCell(`C${rowNo}`);
    labelCell.value = label;
    labelCell.font = { size: 10.5, bold: true, color: { argb: TEAL } };
    valueCell.value = value;
    valueCell.font = { size: strong ? 11 : 10.5, bold: strong, color: { argb: INK } };
    for (const cell of [labelCell, valueCell]) {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } };
      cell.alignment = { vertical: "middle", wrapText: true };
    }
    // Merged cells don't grow to fit, so give a long list room for its
    // wrapped lines (about 150 characters fit across columns C–L).
    sheet.getRow(rowNo).height = 16 * Math.max(1, Math.ceil(value.length / 150)) + 4;
  });

  // ---- Header row ----
  const headerRow = sheet.getRow(HEADER_ROW);
  COLUMNS.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };
    cell.alignment = { vertical: "middle" };
    cell.border = { bottom: { style: "thin", color: { argb: TEAL } } };
  });
  headerRow.height = 20;
  headerRow.commit();
  sheet.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: COLUMNS.length } };

  // ---- Data rows ----
  input.rows.forEach((r, i) => {
    const row = sheet.addRow({
      student: r.studentName,
      parent: r.parentName,
      phone: r.parentPhone,
      category: r.category ?? "—",
      grade: r.gradeApplying ?? "—",
      status: withHold(STATUS_LABEL[r.status] ?? r.status, r.onHoldForYear, r.assessmentHold),
      lead_source: leadSourceLabel(r.leadSource, r.leadSourceOther),
      lead_score: (() => {
        const effective = r.leadTemperatureOverride ?? r.leadTemperature;
        if (!effective) return "—";
        const pts = r.leadScorePoints != null ? ` (${r.leadScorePoints}/100)` : "";
        return `${TEMPERATURE_LABEL[effective]}${pts}`;
      })(),
      admission_no: r.admissionNumber ?? "—",
      section: r.sectionGrade ? `${r.sectionGrade}-${r.sectionName}` : "—",
      created: fmtDate(r.createdAt),
      remarks: r.marketingRemarks ?? "—",
    });
    const zebra = i % 2 === 1;
    row.eachCell((cell) => {
      cell.font = { color: { argb: INK }, size: 10.5 };
      cell.border = { bottom: { style: "thin", color: { argb: "FFE0E9EA" } } };
      if (zebra) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } };
      }
    });
    row.getCell("remarks").alignment = { wrapText: true, vertical: "top" };
  });

  addSummarySheet(workbook, input, summary);

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// Second sheet: the dashboard's four totals, then counts by status and by
// lead source, each as a small two-column table.
function addSummarySheet(
  workbook: ExcelJS.Workbook,
  input: AdmissionsReportExcelInput,
  summary: ReturnType<typeof summarizeAdmissions>,
) {
  const sheet = workbook.addWorksheet("Summary");
  sheet.columns = [{ width: 30 }, { width: 12 }];

  sheet.getCell("A1").value = `${input.schoolName} — admissions summary`;
  sheet.getCell("A1").font = { size: 14, bold: true, color: { argb: TEAL } };
  sheet.getCell("A2").value = `Filters: ${input.filterSummary}`;
  sheet.getCell("A2").font = { size: 10, color: { argb: GREY } };
  sheet.getCell("A3").value = `Generated: ${input.generatedAt}`;
  sheet.getCell("A3").font = { size: 10, italic: true, color: { argb: GREY } };

  let rowNo = 5;
  const table = (title: string, lines: CountLine[]) => {
    const header = sheet.getRow(rowNo++);
    [title, "Count"].forEach((value, i) => {
      const cell = header.getCell(i + 1);
      cell.value = value;
      cell.font = { bold: true, color: { argb: WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };
      cell.alignment = { horizontal: i === 1 ? "right" : "left" };
    });
    lines.forEach((line, i) => {
      const row = sheet.getRow(rowNo++);
      row.getCell(1).value = line.label;
      row.getCell(2).value = line.count;
      row.eachCell((cell) => {
        cell.font = { color: { argb: INK }, size: 10.5 };
        cell.border = { bottom: { style: "thin", color: { argb: "FFE0E9EA" } } };
        if (i % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } };
      });
    });
    if (!lines.length) sheet.getRow(rowNo++).getCell(1).value = "—";
    rowNo += 1;
  };

  table("Totals", [
    { label: "Total applications", count: summary.total },
    { label: "Enrolled", count: summary.enrolled },
    { label: "Awaiting payment", count: summary.awaitingPayment },
    { label: "Needs admin", count: summary.needsAdmin },
  ]);
  table("By status", summary.byStatus);
  table("By lead source", summary.bySource);
}
