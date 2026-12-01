import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageOn,
  claimUnique,
  compareGrades,
  documentLabel,
  fileExtension,
  planEnrolledZip,
  safePathPart,
  type ZipPlanInput,
} from "./enrolled-export-paths";

test("names are safe on Windows and Mac but keep every script", () => {
  assert.equal(safePathPart("Ayaan / Khan: \"Jr\"", "x"), "Ayaan - Khan- -Jr-");
  assert.equal(safePathPart("  ..hidden.  ", "x"), "hidden");
  assert.equal(safePathPart("محمد عاصف", "x"), "محمد عاصف");
  assert.equal(safePathPart("Shafniya 🌸", "x"), "Shafniya 🌸");
  assert.equal(safePathPart("tab\there\nnewline", "x"), "tab here newline");
  assert.equal(safePathPart("", "Student"), "Student");
  assert.equal(safePathPart(null, "Student"), "Student");
  assert.equal(safePathPart("CON", "x"), "CON_");
  assert.equal(Array.from(safePathPart("🌸".repeat(100), "x", 10)).length, 10);
});

test("file extension comes from the uploaded name, else its type", () => {
  assert.equal(fileExtension("WhatsApp Image 2026-11-01 at 10.36.35.JPEG", "image/jpeg"), "jpeg");
  assert.equal(fileExtension("scan", "application/pdf"), "pdf");
  assert.equal(fileExtension("scan.", "image/png"), "png");
  assert.equal(fileExtension("odd", "application/x-unknown"), "bin");
});

test("labels and duplicate names", () => {
  assert.equal(documentLabel("passport"), "Passport or Aadhaar");
  assert.equal(documentLabel("transfer_certificate"), "Transfer certificate");
  assert.equal(documentLabel(""), "Document");
  const used = new Set<string>();
  assert.equal(claimUnique("Photo", ".jpg", used), "Photo.jpg");
  assert.equal(claimUnique("photo", ".jpg", used), "photo (2).jpg");
  assert.equal(claimUnique("Photo", ".jpg", used), "Photo (3).jpg");
  assert.equal(claimUnique("Dr. Ali (1)", "", used), "Dr. Ali (1)");
});

test("grades sort KG, then STD, then STAGE, by number", () => {
  const grades = ["STAGE 6", "STD 10", "KG 2", "STD 2", "STAGE 1", "KG 1", "Other"];
  assert.deepEqual(grades.sort(compareGrades), ["KG 1", "KG 2", "STD 2", "STD 10", "STAGE 1", "STAGE 6", "Other"]);
});

test("age is whole years on the given day", () => {
  assert.equal(ageOn("2021-11-30", "2026-11-30"), 5);
  assert.equal(ageOn("2021-12-01", "2026-11-30"), 4);
  assert.equal(ageOn(null, "2026-11-30"), null);
  assert.equal(ageOn("2027-01-01", "2026-11-30"), null);
});

test("plan: class order, one folder per student, clear file names", () => {
  const doc = (category: string, name: string, type: string) => ({ category, name, type, path: `x/${name}`, size: 1 });
  const row = (over: Partial<ZipPlanInput>): ZipPlanInput => ({
    grade: "KG 1",
    section: "A",
    batch: "PANSY",
    studentName: "Student",
    admissionNumber: null,
    documents: [],
    ...over,
  });
  const plan = planEnrolledZip([
    row({ grade: "STD 2", batch: null, studentName: "Zara", admissionNumber: "260002" }),
    row({ studentName: "Sara", admissionNumber: "260001", documents: [doc("passport", "p.jpeg", "image/jpeg"), doc("photo", "a.png", "image/png"), doc("photo", "b.png", "image/png")] }),
    row({ studentName: "Ali" }),
    row({ studentName: "ali" }),
  ]);
  assert.deepEqual(
    plan.map((p) => p.folder),
    ["KG 1 - A - PANSY/Ali", "KG 1 - A - PANSY/ali (2)", "KG 1 - A - PANSY/Sara (260001)", "STD 2 - A/Zara (260002)"],
  );
  assert.deepEqual(
    plan[2].documents.map((d) => d.path),
    [
      "KG 1 - A - PANSY/Sara (260001)/Passport or Aadhaar.jpeg",
      "KG 1 - A - PANSY/Sara (260001)/Photo.png",
      "KG 1 - A - PANSY/Sara (260001)/Photo (2).png",
    ],
  );
  assert.equal(plan[2].documents[0].storagePath, "x/p.jpeg");
  assert.equal(plan[2].record.path, "KG 1 - A - PANSY/Sara (260001)/Admission record.pdf");
  assert.equal(plan[2].agreement.path, "KG 1 - A - PANSY/Sara (260001)/Admission agreement.pdf");
});
