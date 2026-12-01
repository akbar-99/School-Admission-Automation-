import "server-only";
import { GREEN, GREY, INK, LINE, PdfFlow, RED, SOFT, TEAL, type Field } from "@/lib/pdf-flow";
import { fitText } from "@/lib/pdf-text";
import { ageOn } from "@/lib/enrolled-export-paths";
import type { EnrolledStudentRow } from "@/lib/enrolled-students-report";
import { rgb } from "pdf-lib";

// Per-student PDFs for the enrolled-students ZIP: the Admission record (one
// document with everything on file for the student) and the Admission
// agreement (the same agreement the parent accepted at /api/agreement, as a
// PDF, with the admission number added).

export interface AdmissionDocsContext {
  schoolName: string;
  schoolPhone: string;
  schoolEmail: string;
  logo: Uint8Array | null;
  academicYear: string | number;
  timeZone: string;
  timezoneLabel: string;
  today: string; // "YYYY-MM-DD" in the school's zone
  generatedAt: string; // already formatted
  admissionFeePaise: number;
  studyMaterialFees: Record<string, number>; // by grade
  agreementTerms: string;
}

export interface RecordFile {
  label: string;
  fileName: string | null; // null: not uploaded
  included: boolean; // false: uploaded but couldn't be downloaded
}

const GREEN_FILL = rgb(0xec / 255, 0xfd / 255, 0xf5 / 255);

// ---- formatting ----------------------------------------------------------

// "Rs 6,000" — Helvetica has no rupee sign.
export function pdfRupees(paise: number): string {
  return `Rs ${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function formatters(ctx: AdmissionDocsContext) {
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: ctx.timeZone });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: ctx.timeZone });
  const calendar = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return {
    // A moment, shown as the school's local date.
    day: (iso: string | null | undefined) => (iso ? date.format(new Date(iso)) : null),
    // A moment with its time and zone.
    moment: (iso: string | null | undefined) =>
      iso ? `${date.format(new Date(iso))}, ${time.format(new Date(iso)).toLowerCase()} ${ctx.timezoneLabel}` : null,
    // A calendar date with no time ("YYYY-MM-DD", e.g. date of birth).
    calendar: (ymd: string | null | undefined) =>
      ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? calendar.format(new Date(`${ymd.slice(0, 10)}T00:00:00Z`)) : null,
  };
}

const capital = (v: string | null) => (v ? v[0].toUpperCase() + v.slice(1) : null);
const classLine = (r: EnrolledStudentRow) =>
  [r.grade, r.section && r.section !== "—" ? `Section ${r.section}` : null, r.batch, r.classTiming].filter(Boolean).join("  ·  ");
const categoryLabel = (c: string | null) => (c === "GRADE" ? "Grade" : c);
const isKg = (r: EnrolledStudentRow) => r.category === "KG" || /^KG\b/i.test(r.grade);

// ---- Admission record ----------------------------------------------------

export async function generateAdmissionRecordPdf(
  ctx: AdmissionDocsContext,
  r: EnrolledStudentRow,
  extra: { photoJpeg: Uint8Array | null; files: RecordFile[]; agreementFile: string },
): Promise<Uint8Array> {
  const f = formatters(ctx);
  const admission = r.admissionNumber ?? "—";
  const flow = await PdfFlow.create(
    {
      schoolName: ctx.schoolName,
      schoolPhone: ctx.schoolPhone,
      schoolEmail: ctx.schoolEmail,
      logo: ctx.logo,
      title: "ADMISSION RECORD",
      subtitle: `Academic year ${ctx.academicYear}`,
      runningHeader: `Admission record  ·  ${r.studentName}  ·  Admission no. ${admission}`,
      footer: `Admission record  ·  Admission no. ${admission}  ·  Confidential, computer-generated ${ctx.generatedAt}`,
    },
    `Admission record: ${r.studentName} (${admission})`,
  );

  // ---- Summary box: name, admission number, class, photo ----
  const boxH = 116;
  const top = flow.y;
  const page = flow.page;
  page.drawRectangle({ x: flow.left, y: top - boxH, width: flow.width, height: boxH, color: SOFT, borderColor: LINE, borderWidth: 0.75 });
  page.drawRectangle({ x: flow.left, y: top - boxH, width: 4, height: boxH, color: TEAL });
  let textRight = flow.right - 14;
  if (extra.photoJpeg) {
    try {
      const img = await flow.doc.embedJpg(extra.photoJpeg);
      const scale = Math.min(80 / img.width, 100 / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const x = flow.right - 10 - w;
      page.drawImage(img, { x, y: top - (boxH + h) / 2, width: w, height: h });
      page.drawRectangle({ x, y: top - (boxH + h) / 2, width: w, height: h, borderColor: LINE, borderWidth: 0.75 });
      textRight = x - 14;
    } catch {
      // No photo rather than no record.
    }
  }
  const x = flow.left + 18;
  const maxW = textRight - x;
  flow.text("STUDENT", x, top - 18, 7, flow.bold, GREY);
  flow.text(fitText(flow.safe(r.studentName), flow.bold, 17, maxW), x, top - 36, 17, flow.bold, INK);
  flow.text("ADMISSION NO.", x, top - 54, 7, flow.bold, GREY);
  flow.text(flow.safe(admission), x, top - 71, 16, flow.bold, TEAL);
  flow.text(fitText(flow.safe(classLine(r)), flow.font, 9.5, maxW), x, top - 88, 9.5, flow.font, INK);
  const enrolled = f.day(r.enrolledAt);
  flow.text(enrolled ? `Enrolled on ${enrolled}` : "Enrolled", x, top - 102, 8.5, flow.font, GREY);
  flow.y = top - boxH - 6;

  // ---- Student ----
  const age = ageOn(r.dob, ctx.today);
  const dob = f.calendar(r.dob);
  flow.heading("Student");
  flow.fields([
    { label: "Full name", value: r.studentName, bold: true },
    { label: "Date of birth", value: dob ? `${dob}${age != null ? `  (age ${age})` : ""}` : null },
    { label: "Gender", value: capital(r.gender) },
    { label: "Curriculum", value: r.curriculum },
    { label: "PEN number", value: r.penNumber },
    { label: "Category", value: categoryLabel(r.category) },
    { label: "Previous school", value: r.previousSchool },
    { label: "Country of residence", value: r.countryOfResidence },
  ]);

  // ---- Class ----
  flow.heading("Class placement");
  flow.fields([
    { label: "Grade", value: r.grade },
    { label: "Section", value: r.section },
    { label: "Batch", value: r.batch },
    { label: "Class timing", value: r.classTiming },
    { label: "Broadway class", value: r.broadwayClass },
    { label: "Admission no.", value: r.admissionNumber, bold: true },
    { label: "Enquiry / application started", value: f.day(r.appliedAt) },
    { label: "Enrolled on", value: f.moment(r.enrolledAt) },
  ]);

  // ---- Family ----
  flow.heading("Parents and contact");
  flow.fields([
    { label: "Parent / guardian (account)", value: r.parentName },
    { label: "Parent phone", value: r.parentPhone },
    { label: "Father's name", value: r.fatherName },
    { label: "Father's phone", value: r.fatherPhone },
    { label: "Mother's name", value: r.motherName },
    { label: "Mother's phone", value: r.motherPhone },
    { label: "Parent email", value: r.parentEmail, full: true },
    { label: "Current address", value: r.currentAddress, full: true },
    { label: "Permanent address", value: r.permanentAddress, full: true },
  ]);

  // ---- Assessment ----
  flow.heading("Assessment");
  const a = r.assessment;
  if (a) {
    const pass = a.outcome === "PASS";
    const scoreFields: Field[] = a.subjects.map((s) => ({
      label: s.subject,
      value:
        (s.score != null ? `${s.score}${s.maxScore != null ? ` / ${s.maxScore}` : ""}` : "No score") +
        (s.comment ? `  —  ${s.comment}` : ""),
    }));
    flow.fields([
      { label: "Result", value: pass ? "Eligible" : "Not eligible", bold: true, color: pass ? GREEN : RED },
      { label: "Assessed on", value: f.moment(a.assessedAt) },
      { label: "Teacher", value: a.teacher },
      ...(scoreFields.length ? [] : [{ label: "Scores", value: "None recorded" }]),
      ...scoreFields,
      ...(a.remarks ? [{ label: "Remarks", value: a.remarks, full: true }] : []),
    ]);
  } else {
    flow.paragraph(isKg(r) ? "No assessment on record — KG admissions don't need one." : "No assessment on record.", {
      color: GREY,
    });
  }

  // ---- Agreement ----
  flow.heading("Admission agreement");
  if (r.agreement) {
    flow.fields([
      { label: "Accepted by (typed signature)", value: r.agreement.signature },
      { label: "Accepted on", value: f.moment(r.agreement.acceptedAt) },
      { label: "Signed from (IP address)", value: r.agreement.ip },
      { label: "Copy", value: `${extra.agreementFile}, in this folder` },
    ]);
  } else {
    flow.paragraph("Not accepted in the app.", { color: GREY });
  }

  // ---- Payment (read-only summary) ----
  flow.heading("Payment");
  if (r.payments.length) {
    r.payments.forEach((p, i) => {
      if (r.payments.length > 1) flow.paragraph(`Payment ${i + 1}`, { font: flow.bold, size: 9, after: 0 });
      const forWhat =
        p.includesAdmission && p.includesStudyMaterial
          ? "Admission fee + study material"
          : p.includesStudyMaterial
            ? "Study material"
            : "Admission fee";
      const both = p.includesAdmission && p.includesStudyMaterial;
      flow.fields([
        { label: "Amount paid", value: pdfRupees(p.amount), bold: true },
        { label: "For", value: forWhat },
        ...(both
          ? [
              { label: "Admission fee", value: pdfRupees(p.admissionAmount) },
              { label: "Study material", value: pdfRupees(p.studyMaterialAmount) },
            ]
          : []),
        { label: "Paid on", value: f.moment(p.paidAt) },
        { label: "Method", value: p.manual ? "Recorded manually by staff" : "Online (Razorpay)" },
        { label: p.manual ? "Reference" : "Payment ID", value: p.reference },
        { label: "Receipt no.", value: p.receipt },
        ...(p.refundedAt ? [{ label: "Refunded on", value: f.moment(p.refundedAt), color: RED, bold: true }] : []),
      ]);
    });
  } else {
    flow.paragraph("No completed payment on record.", { color: GREY });
  }

  // ---- Documents ----
  flow.heading("Documents in this folder");
  flow.fields([
    ...extra.files.map((file) => ({
      label: file.label,
      value: !file.fileName ? "Not uploaded" : file.included ? file.fileName : "Uploaded, but couldn't be downloaded — open it on the application page",
      color: !file.fileName ? GREY : file.included ? INK : RED,
    })),
    { label: "Admission agreement", value: extra.agreementFile },
  ]);

  flow.space(4);
  flow.paragraph(`Application reference: ${r.applicationId}`, { size: 7.5, color: GREY });

  return flow.finish();
}

// ---- Admission agreement -------------------------------------------------

// Admin-typed terms: blank lines split paragraphs; a short first line like
// "3) Fees" is that paragraph's heading (same rules as /api/agreement).
export function termsParagraphs(raw: string): { heading: string | null; body: string }[] {
  return raw
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      const isHeading = /^\d+\)/.test(lines[0]) && lines[0].length < 60;
      return isHeading ? { heading: lines[0], body: lines.slice(1).join("\n") } : { heading: null, body: block };
    });
}

export async function generateAgreementPdf(ctx: AdmissionDocsContext, r: EnrolledStudentRow): Promise<Uint8Array> {
  const f = formatters(ctx);
  const admission = r.admissionNumber ?? "—";
  const flow = await PdfFlow.create(
    {
      schoolName: ctx.schoolName,
      schoolPhone: ctx.schoolPhone,
      schoolEmail: ctx.schoolEmail,
      logo: ctx.logo,
      title: "ADMISSION AGREEMENT",
      subtitle: `Academic year ${ctx.academicYear}`,
      runningHeader: `Admission agreement  ·  ${r.studentName}  ·  Admission no. ${admission}`,
      footer: `Admission agreement  ·  Confidential  ·  Admission no. ${admission}  ·  Ref: ${r.applicationId}`,
    },
    `Admission agreement: ${r.studentName} (${admission})`,
  );

  flow.text("Admission Agreement", flow.left, flow.y - 20, 20, flow.bold, INK);
  flow.y -= 30;
  const accepted = r.agreement?.acceptedAt ? f.day(r.agreement.acceptedAt) : null;
  flow.paragraph(
    `Academic year ${ctx.academicYear}  ·  ${accepted ? `Accepted ${accepted}` : `Issued ${f.day(new Date().toISOString())}`}`,
    { size: 9, color: GREY, after: 8 },
  );
  if (r.agreement) {
    flow.banner(
      `Digitally accepted by ${r.agreement.signature ?? "—"}${r.agreement.acceptedAt ? ` on ${f.moment(r.agreement.acceptedAt)}` : ""}.`,
      GREEN,
      GREEN_FILL,
    );
  }
  flow.paragraph(
    `This agreement records the admission of the student named below for the academic year ${ctx.academicYear}, ` +
      "subject to the school's policies and payment of the admission fee.",
    { after: 10 },
  );

  const studyMaterial = r.gradeApplying ? (ctx.studyMaterialFees[r.gradeApplying] ?? 0) : 0;
  const contact = [r.parentPhone, r.parentEmail].filter(Boolean).join("  ·  ");
  flow.fields([
    { label: "Student's name", value: r.studentName, bold: true },
    { label: "Admission no.", value: r.admissionNumber, bold: true, color: TEAL },
    { label: "Date of birth", value: f.calendar(r.dob) },
    { label: "Category", value: categoryLabel(r.category) },
    { label: "Grade applying", value: r.gradeApplying },
    { label: "Preferred class timing", value: r.preferredClassTiming ?? "No preference" },
    { label: "Curriculum", value: r.curriculum },
    { label: "PEN number", value: r.penNumber },
    { label: "Parent / guardian", value: r.parentName },
    { label: "Contact", value: contact || null },
    { label: "Admission fee", value: pdfRupees(ctx.admissionFeePaise), bold: true, color: TEAL },
    ...(studyMaterial > 0
      ? [{ label: "Study material (optional)", value: pdfRupees(studyMaterial), bold: true, color: TEAL }]
      : []),
    { label: "Application reference", value: r.applicationId, full: true },
  ]);

  flow.heading("Terms & Conditions");
  for (const p of termsParagraphs(ctx.agreementTerms)) {
    if (p.heading) flow.paragraph(p.heading, { font: flow.bold, after: 1 });
    if (p.body) flow.paragraph(p.body, { after: 8 });
  }

  // ---- Signatures ----
  flow.ensure(90);
  flow.space(40);
  const colW = (flow.width - 40) / 2;
  const lineY = flow.y;
  const sigLine = (x: number) =>
    flow.page.drawLine({ start: { x, y: lineY }, end: { x: x + colW, y: lineY }, thickness: 0.75, color: INK });
  sigLine(flow.left);
  sigLine(flow.left + colW + 40);
  if (r.agreement) {
    flow.text(fitText(flow.safe(r.agreement.signature), flow.bold, 12, colW), flow.left, lineY - 16, 12, flow.bold, INK);
    flow.text(
      fitText(`Digitally signed${r.agreement.acceptedAt ? `  ·  ${f.moment(r.agreement.acceptedAt)}` : ""}`, flow.font, 8.5, colW),
      flow.left,
      lineY - 29,
      8.5,
      flow.font,
      GREY,
    );
  } else {
    flow.text("Parent / Guardian signature", flow.left, lineY - 14, 9, flow.font, GREY);
  }
  flow.text(fitText(flow.safe(ctx.schoolName), flow.bold, 12, colW), flow.left + colW + 40, lineY - 16, 12, flow.bold, INK);
  flow.text("For the School", flow.left + colW + 40, lineY - 29, 8.5, flow.font, GREY);
  flow.y = lineY - 40;

  return flow.finish();
}
