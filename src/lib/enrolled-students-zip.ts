import "server-only";
import { config } from "@/lib/config";
import { getSettings, getStudyMaterialFees } from "@/lib/settings";
import { fetchSchoolLogo } from "@/lib/school-logo";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { zonedYMD } from "@/lib/utils";
import { documentLabel, planEnrolledZip, STANDARD_DOCUMENTS, type PlannedDocument } from "@/lib/enrolled-export-paths";
import { generateAdmissionRecordPdf, generateAgreementPdf, type AdmissionDocsContext } from "@/lib/admission-docs-pdf";
import { photoForPdf } from "@/lib/photo-thumb";
import { fetchEnrolledStudents } from "@/lib/enrolled-students-report";
import { generateEnrolledStudentsExcel } from "@/lib/enrolled-students-excel";
import { zipStream, type ZipEntry } from "@/lib/zip-stream";

// How many documents are fetched from storage ahead of the one being written.
const PREFETCH = 4;

export interface EnrolledStudentsZip {
  filename: string;
  students: number;
  documents: number;
  // Starts building when read; reading nothing costs nothing.
  stream: () => ReadableStream<Uint8Array>;
}

// The "Students + documents" download: one ZIP with every enrolled
// student's full details as an Excel sheet, and a folder per class →
// student holding their uploaded documents plus an Admission record and
// Admission agreement PDF made here. Read-only — loads the students up
// front, then streams the ZIP as the browser takes it, so the server never
// holds the whole archive. The caller checks who may download it.
export async function prepareEnrolledStudentsZip(): Promise<EnrolledStudentsZip> {
  const [rows, settings, logo, studyMaterialFees] = await Promise.all([
    fetchEnrolledStudents(),
    getSettings(),
    fetchSchoolLogo(),
    getStudyMaterialFees(),
  ]);
  const timeZone = config.school.timezone;
  const now = new Date();
  const { y, m, d } = zonedYMD(now, timeZone);
  const today = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const generatedAt = `${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(now)} ${config.school.timezoneLabel}`;

  const docsContext: AdmissionDocsContext = {
    schoolName: settings.schoolName,
    schoolPhone: settings.schoolPhone,
    schoolEmail: settings.schoolEmail,
    logo,
    academicYear: config.admission.year,
    timeZone,
    timezoneLabel: config.school.timezoneLabel,
    today,
    generatedAt,
    admissionFeePaise: settings.feePaise,
    studyMaterialFees,
    agreementTerms: settings.agreementTerms,
  };

  const students = planEnrolledZip(rows);
  const documents = students.flatMap((s) => s.documents);
  const root = `enrolled-students-${today}`;

  const admin = createSupabaseAdminClient();
  const download = async (doc: PlannedDocument): Promise<Uint8Array | null> => {
    try {
      const { data, error } = await admin.storage.from("documents").download(doc.storagePath);
      if (error || !data) throw error ?? new Error("no data");
      return new Uint8Array(await data.arrayBuffer());
    } catch (err) {
      console.error(`[enrolled-export] couldn't download ${doc.storagePath}:`, err instanceof Error ? err.message : err);
      return null;
    }
  };

  // Student by student, in class order: their uploaded documents (a few
  // downloading ahead), then their Admission record and agreement. Anything
  // that can't be fetched or made is left out and marked in the
  // spreadsheet, which goes last so it knows.
  async function* entries(): AsyncGenerator<ZipEntry> {
    const missing = new Set<string>();
    const pending = new Map<number, Promise<Uint8Array | null>>();
    let next = 0;

    for (const student of students) {
      let photo: Uint8Array | null = null;
      for (const doc of student.documents) {
        const i = next++;
        for (let j = i; j < Math.min(documents.length, i + PREFETCH); j++) {
          if (!pending.has(j)) pending.set(j, download(documents[j]));
        }
        const data = await pending.get(i)!;
        pending.delete(i);
        if (!data) {
          missing.add(doc.path);
          continue;
        }
        if (doc.category === "photo" && !photo && /\.(jpe?g|png|webp|heic)$/i.test(doc.fileName)) photo = data;
        yield { path: `${root}/${doc.path}`, data };
      }

      const files = [
        ...STANDARD_DOCUMENTS.map((std) => {
          const doc = student.documents.find((d) => d.category === std.category);
          return { label: std.label, fileName: doc?.fileName ?? null, included: doc ? !missing.has(doc.path) : false };
        }),
        ...student.documents
          .filter((d) => !STANDARD_DOCUMENTS.some((std) => std.category === d.category))
          .map((d) => ({ label: documentLabel(d.category), fileName: d.fileName, included: !missing.has(d.path) })),
      ];
      const made = [
        {
          file: student.record,
          build: async () =>
            generateAdmissionRecordPdf(docsContext, student.row, {
              photoJpeg: photo ? await photoForPdf(photo) : null,
              files,
              agreementFile: student.agreement.fileName,
            }),
        },
        { file: student.agreement, build: () => generateAgreementPdf(docsContext, student.row) },
      ];
      for (const { file, build } of made) {
        try {
          yield { path: `${root}/${file.path}`, data: await build() };
        } catch (err) {
          console.error(`[enrolled-export] couldn't make ${file.path}:`, err instanceof Error ? err.message : err);
          missing.add(file.path);
        }
      }
    }

    const excel = await generateEnrolledStudentsExcel({
      schoolName: settings.schoolName,
      schoolPhone: settings.schoolPhone,
      schoolEmail: settings.schoolEmail,
      logo,
      generatedAt,
      today,
      timeZone,
      students,
      missing,
    });
    yield { path: `${root}/Enrolled students ${today}.xlsx`, data: new Uint8Array(excel) };
  }

  return {
    filename: `${root}.zip`,
    students: students.length,
    documents: documents.length,
    stream: () => zipStream(entries()),
  };
}
