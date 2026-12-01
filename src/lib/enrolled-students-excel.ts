import "server-only";
import ExcelJS from "exceljs";
import { ageOn, STANDARD_DOCUMENTS, type PlannedStudent } from "@/lib/enrolled-export-paths";
import type { EnrolledStudentRow } from "@/lib/enrolled-students-report";

const TEAL = "FF1B7E9A";
const INK = "FF14323B";
const GREY = "FF5C727A";
const RED = "FFC0392B";
const SOFT = "FFEEF3F3";
const LINE = "FFE0E9EA";
const WHITE = "FFFFFFFF";

export interface EnrolledStudentsExcelInput {
  schoolName: string;
  schoolPhone: string;
  schoolEmail: string;
  logo: Uint8Array | null;
  generatedAt: string; // already formatted
  today: string; // "YYYY-MM-DD" in the school's time zone, for ages
  timeZone: string; // the school's, for the enrolment date
  students: PlannedStudent<EnrolledStudentRow>[];
  // Paths (as in PlannedDocument.path) that couldn't be downloaded, so
  // aren't in the ZIP.
  missing: Set<string>;
}

type Column = { key: string; header: string; width: number; wrap?: boolean };

const HEADER_ROW = 7;

// A relative link from the spreadsheet (at the ZIP's top) to a file or
// folder beside it. Works once the ZIP is extracted.
const relativeLink = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// One row per enrolled student with everything the admission form collected,
// plus a link to each of their documents in the ZIP.
export async function generateEnrolledStudentsExcel(input: EnrolledStudentsExcelInput): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = input.schoolName;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet("Enrolled students", {
    views: [{ state: "frozen", xSplit: 2, ySplit: HEADER_ROW }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const hasOtherDocs = input.students.some((s) =>
    s.documents.some((d) => !STANDARD_DOCUMENTS.some((std) => std.category === d.category)),
  );
  const columns: Column[] = [
    { key: "n", header: "#", width: 5 },
    { key: "student", header: "Student name", width: 26 },
    { key: "admission", header: "Admission No.", width: 14 },
    { key: "grade", header: "Grade", width: 10 },
    { key: "section", header: "Section", width: 9 },
    { key: "batch", header: "Batch", width: 13 },
    { key: "curriculum", header: "Curriculum", width: 12 },
    { key: "timing", header: "Class timing", width: 20 },
    { key: "broadway", header: "Broadway class", width: 24 },
    { key: "enrolled", header: "Enrolled on", width: 14 },
    { key: "dob", header: "Date of birth", width: 14 },
    { key: "age", header: "Age", width: 6 },
    { key: "gender", header: "Gender", width: 9 },
    { key: "pen", header: "PEN number", width: 14 },
    { key: "previous", header: "Previous school", width: 24 },
    { key: "parent", header: "Parent (account)", width: 22 },
    { key: "parentPhone", header: "Parent phone", width: 16 },
    { key: "parentEmail", header: "Parent email", width: 28 },
    { key: "father", header: "Father's name", width: 22 },
    { key: "fatherPhone", header: "Father's phone", width: 16 },
    { key: "mother", header: "Mother's name", width: 22 },
    { key: "motherPhone", header: "Mother's phone", width: 16 },
    { key: "country", header: "Country of residence", width: 18 },
    { key: "current", header: "Current address", width: 38, wrap: true },
    { key: "permanent", header: "Permanent address", width: 38, wrap: true },
    { key: "record", header: "Admission record", width: 26 },
    { key: "agreementDoc", header: "Admission agreement", width: 28 },
    ...STANDARD_DOCUMENTS.map((d) => ({ key: `doc:${d.category}`, header: d.label, width: 24 })),
    ...(hasOtherDocs ? [{ key: "otherDocs", header: "Other documents", width: 28, wrap: true }] : []),
    { key: "folder", header: "Folder in this download", width: 40 },
  ];
  sheet.columns = columns.map((c) => ({ key: c.key, width: c.width }));
  const lastCol = sheet.getColumn(columns.length).letter;

  // ---- Letterhead ----
  if (input.logo) {
    try {
      const imageId = workbook.addImage({ buffer: input.logo as unknown as ExcelJS.Buffer, extension: "png" });
      sheet.addImage(imageId, { tl: { col: 0.15, row: 0.15 }, ext: { width: 120, height: 78 } });
    } catch {
      // logo is optional
    }
  }
  // Title text starts in column C, clear of the logo.
  const titleCell = (row: number, value: string, font: Partial<ExcelJS.Font>) => {
    sheet.mergeCells(`C${row}:${lastCol}${row}`);
    const cell = sheet.getCell(`C${row}`);
    cell.value = value;
    cell.font = font;
  };
  titleCell(1, input.schoolName, { size: 16, bold: true, color: { argb: TEAL } });
  titleCell(2, `${input.schoolPhone}  ·  ${input.schoolEmail}`, { size: 10, color: { argb: GREY } });
  titleCell(3, "ENROLLED STUDENTS — FULL DETAILS", { size: 12, bold: true, color: { argb: INK } });

  const count = input.students.length;
  const classes = new Set(input.students.map((s) => s.classFolder)).size;
  const documents =
    input.students.reduce((n, s) => n + s.documents.length + 2, 0) - input.missing.size; // +2: record, agreement
  sheet.mergeCells(`A5:${lastCol}5`);
  sheet.getCell("A5").value =
    `Generated: ${input.generatedAt}   ·   ${count} student${count === 1 ? "" : "s"} in ${classes} class${classes === 1 ? "" : "es"}   ·   ` +
    `${documents} document${documents === 1 ? "" : "s"} — extract the ZIP, then click a document name to open it.`;
  sheet.getCell("A5").font = { size: 10, italic: true, color: { argb: GREY } };

  // ---- Header row ----
  const headerRow = sheet.getRow(HEADER_ROW);
  columns.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };
    cell.alignment = { vertical: "middle" };
  });
  headerRow.height = 20;
  sheet.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: columns.length } };

  // ---- One row per student ----
  const enrolledDate = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: input.timeZone,
  });
  input.students.forEach((planned, i) => {
    const r = planned.row;
    const age = ageOn(r.dob, input.today);
    const values: Record<string, ExcelJS.CellValue> = {
      n: i + 1,
      student: r.studentName,
      admission: r.admissionNumber ?? "—",
      grade: r.grade,
      section: r.section,
      batch: r.batch ?? "—",
      curriculum: r.curriculum ?? "—",
      timing: r.classTiming ?? "—",
      broadway: r.broadwayClass ?? "—",
      enrolled: r.enrolledAt ? enrolledDate.format(new Date(r.enrolledAt)) : "—",
      dob: r.dob ? DATE_FORMAT.format(new Date(`${r.dob.slice(0, 10)}T00:00:00Z`)) : "—",
      age: age ?? "—",
      gender: r.gender ? r.gender[0].toUpperCase() + r.gender.slice(1) : "—",
      pen: r.penNumber ?? "—",
      previous: r.previousSchool ?? "—",
      parent: r.parentName ?? "—",
      parentPhone: r.parentPhone ?? "—",
      parentEmail: r.parentEmail ?? "—",
      father: r.fatherName ?? "—",
      fatherPhone: r.fatherPhone ?? "—",
      mother: r.motherName ?? "—",
      motherPhone: r.motherPhone ?? "—",
      country: r.countryOfResidence ?? "—",
      current: r.currentAddress ?? "—",
      permanent: r.permanentAddress ?? "—",
    };
    const row = sheet.addRow(values);
    const zebra = i % 2 === 1;
    columns.forEach((c, ci) => {
      const cell = row.getCell(ci + 1);
      cell.font = { color: { argb: INK }, size: 10.5, bold: c.key === "student" };
      cell.alignment = { vertical: "top", wrapText: c.wrap ?? false };
      cell.border = { bottom: { style: "thin", color: { argb: LINE } } };
      if (zebra) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } };
    });

    const link = (key: string, text: string, path: string) => {
      const cell = row.getCell(key);
      cell.value = { text, hyperlink: relativeLink(path) };
      cell.font = { color: { argb: TEAL }, underline: true, size: 10.5 };
    };
    const note = (key: string, text: string, color: string) => {
      const cell = row.getCell(key);
      cell.value = text;
      cell.font = { color: { argb: color }, italic: true, size: 10.5 };
    };

    for (const [key, file] of [["record", planned.record], ["agreementDoc", planned.agreement]] as const) {
      if (input.missing.has(file.path)) note(key, "Couldn't create — see the application page", RED);
      else link(key, file.fileName, file.path);
    }
    for (const std of STANDARD_DOCUMENTS) {
      const key = `doc:${std.category}`;
      const docs = planned.documents.filter((d) => d.category === std.category);
      const present = docs.filter((d) => !input.missing.has(d.path));
      if (present.length) {
        link(key, present.length > 1 ? `${present[0].fileName} (+${present.length - 1} more)` : present[0].fileName, present[0].path);
      } else if (docs.length) {
        note(key, "Couldn't download — open it on the application page", RED);
      } else {
        note(key, "Not uploaded", GREY);
      }
    }
    if (hasOtherDocs) {
      const others = planned.documents.filter((d) => !STANDARD_DOCUMENTS.some((std) => std.category === d.category));
      row.getCell("otherDocs").value = others.length
        ? others.map((d) => (input.missing.has(d.path) ? `${d.fileName} (couldn't download)` : d.fileName)).join("\n")
        : "—";
    }
    link("folder", planned.folder, `${planned.folder}/`);
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
