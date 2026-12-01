// Folder and file names for the "enrolled students + documents" ZIP, and the
// order students appear in it. Pure (no storage, no database), so the naming
// rules are unit-tested on their own.
//
// Layout, relative to the ZIP's top folder:
//   KG 1 - A - PANSY/Ayaan Khan (260123)/Passport or Aadhaar.jpeg
//   KG 1 - A - PANSY/Ayaan Khan (260123)/Birth certificate.pdf
//   KG 1 - A - PANSY/Ayaan Khan (260123)/Photo.jpeg
//   KG 1 - A - PANSY/Ayaan Khan (260123)/Admission record.pdf
//   KG 1 - A - PANSY/Ayaan Khan (260123)/Admission agreement.pdf

import type { DocumentRef } from "@/lib/types";

// The three documents the admission form asks for, in spreadsheet column
// order. Labels match the admin application page ("Passport/Aadhaar"), with
// "or" because a slash can't go in a file name.
export const STANDARD_DOCUMENTS: { category: string; label: string }[] = [
  { category: "passport", label: "Passport or Aadhaar" },
  { category: "birth_certificate", label: "Birth certificate" },
  { category: "photo", label: "Photo" },
];

export function documentLabel(category: string): string {
  const known = STANDARD_DOCUMENTS.find((d) => d.category === category);
  if (known) return known.label;
  const words = category.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Document";
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

// One folder or file name: no slashes, no characters Windows refuses, no
// control characters, no leading/trailing dots or spaces, and not too long.
// Letters in any script (Arabic, Malayalam…) are kept as they are.
export function safePathPart(value: string | null | undefined, fallback: string, max = 80): string {
  const cleaned = (value ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  // Array.from so an emoji or accented letter is never cut in half.
  const cut = Array.from(cleaned).slice(0, max).join("").trim();
  if (!cut) return fallback;
  return WINDOWS_RESERVED.test(cut) ? `${cut}_` : cut;
}

const MIME_EXTENSION: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

// The uploaded file's own extension when it has a sensible one, else one
// from its type.
export function fileExtension(name: string, mime: string): string {
  const own = name.match(/\.([a-z0-9]{1,5})$/i)?.[1];
  return own ? own.toLowerCase() : (MIME_EXTENSION[mime] ?? "bin");
}

// `stem` + `ext`, or "stem (2)ext", "stem (3)ext"… — whichever is still free
// in `used`. Compared ignoring case, as Windows and Mac folders do.
export function claimUnique(stem: string, ext: string, used: Set<string>): string {
  let candidate = `${stem}${ext}`;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

// KG first, then STD (CBSE), then STAGE (Cambridge), each by number.
const GRADE_FAMILIES = ["KG", "STD", "STAGE"];

export function compareGrades(a: string, b: string): number {
  const key = (grade: string): [number, number] => {
    const match = grade.trim().toUpperCase().match(/^([A-Z]+)\s*(\d+)?/);
    const family = match ? GRADE_FAMILIES.indexOf(match[1]) : -1;
    return [family === -1 ? GRADE_FAMILIES.length : family, match?.[2] ? Number(match[2]) : 0];
  };
  const [familyA, numberA] = key(a);
  const [familyB, numberB] = key(b);
  return familyA - familyB || numberA - numberB || a.localeCompare(b, "en", { numeric: true });
}

// Whole years old on `today` (both "YYYY-MM-DD"); null without a birth date.
export function ageOn(dob: string | null, today: string): number | null {
  const birth = dob?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const now = today.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!birth || !now) return null;
  const [by, bm, bd] = birth.slice(1).map(Number);
  const [ny, nm, nd] = now.slice(1).map(Number);
  const age = ny - by - (nm < bm || (nm === bm && nd < bd) ? 1 : 0);
  return age >= 0 ? age : null;
}

export interface ZipPlanInput {
  grade: string;
  section: string;
  batch: string | null;
  studentName: string;
  admissionNumber: string | null;
  documents: DocumentRef[];
}

export interface PlannedDocument {
  category: string;
  storagePath: string;
  fileName: string;
  path: string; // relative to the ZIP's top folder: "<class>/<student>/<file>"
}

export interface PlannedFile {
  fileName: string;
  path: string; // relative to the ZIP's top folder
}

export interface PlannedStudent<T extends ZipPlanInput> {
  row: T;
  classFolder: string;
  folder: string; // "<class>/<student>", relative to the ZIP's top folder
  documents: PlannedDocument[];
  // Made for the download, not uploaded.
  record: PlannedFile;
  agreement: PlannedFile;
}

// Students in class order (grade, section, then name), each with a unique
// folder and uniquely named document files.
export function planEnrolledZip<T extends ZipPlanInput>(rows: T[]): PlannedStudent<T>[] {
  const sorted = [...rows].sort(
    (a, b) =>
      compareGrades(a.grade, b.grade) ||
      a.section.localeCompare(b.section, "en", { numeric: true }) ||
      (a.batch ?? "").localeCompare(b.batch ?? "") ||
      a.studentName.localeCompare(b.studentName, "en", { sensitivity: "base" }),
  );

  const studentFoldersByClass = new Map<string, Set<string>>();
  return sorted.map((row) => {
    const classFolder = safePathPart(
      [row.grade, row.section, row.batch].filter((part) => part && part.trim()).join(" - "),
      "Unknown class",
    );
    const usedInClass = studentFoldersByClass.get(classFolder) ?? new Set<string>();
    studentFoldersByClass.set(classFolder, usedInClass);

    const name = safePathPart(row.studentName, "Student", 60);
    const admission = row.admissionNumber ? safePathPart(row.admissionNumber, "", 30) : "";
    const studentFolder = claimUnique(admission ? `${name} (${admission})` : name, "", usedInClass);
    const folder = `${classFolder}/${studentFolder}`;

    const usedFiles = new Set<string>();
    const made = (stem: string): PlannedFile => {
      const fileName = claimUnique(stem, ".pdf", usedFiles);
      return { fileName, path: `${folder}/${fileName}` };
    };
    const record = made("Admission record");
    const agreement = made("Admission agreement");
    const documents = (row.documents ?? [])
      .filter((doc) => doc?.path)
      .map((doc) => {
        const fileName = claimUnique(
          safePathPart(documentLabel(doc.category), "Document"),
          `.${fileExtension(doc.name ?? "", doc.type ?? "")}`,
          usedFiles,
        );
        return { category: doc.category, storagePath: doc.path, fileName, path: `${folder}/${fileName}` };
      });

    return { row, classFolder, folder, documents, record, agreement };
  });
}
