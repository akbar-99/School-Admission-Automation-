import { test } from "node:test";
import assert from "node:assert/strict";
import { documentsKey, planBroadwayDocuments, squareCrop } from "./broadway-documents-plan";

const doc = (category: string, type: string, path = `${category}-${type}`) => ({ category, type, path, name: path, size: 1000 });

test("the photo and the birth certificate are sent; the Passport/Aadhaar is not", () => {
  const plan = planBroadwayDocuments([
    doc("passport", "application/pdf"),
    doc("birth_certificate", "application/pdf"),
    doc("photo", "image/jpeg"),
  ]);
  assert.equal(plan.photo?.category, "photo");
  assert.deepEqual(plan.birthCertificate.map((d) => d.category), ["birth_certificate"]);
  assert.deepEqual(plan.notes, []);
});

test("a photo uploaded as a PDF is taken (the picture inside is used); another kind of file is noted", () => {
  const pdf = planBroadwayDocuments([doc("birth_certificate", "image/png"), doc("photo", "application/pdf")]);
  assert.equal(pdf.photo?.type, "application/pdf");
  assert.deepEqual(pdf.notes, []);
  const other = planBroadwayDocuments([doc("birth_certificate", "image/png"), doc("photo", "image/heic")]);
  assert.equal(other.photo, null);
  assert.match(other.notes[0], /not an image or a PDF/);
});

test("missing documents and junk entries are noted, not sent", () => {
  assert.deepEqual(planBroadwayDocuments(null), { photo: null, birthCertificate: [], notes: ["No photo uploaded", "No birth certificate uploaded"] });
  const plan = planBroadwayDocuments([{ category: "photo" }, "x", doc("photo", "image/jpg")]);
  assert.equal(plan.photo?.type, "image/jpeg", "image/jpg is read as JPEG");
});

test("the type comes from the file name when it wasn't recorded", () => {
  const plan = planBroadwayDocuments([{ category: "photo", type: "", path: "a/b/face.PNG", name: "face.PNG", size: 1 }]);
  assert.equal(plan.photo?.type, "image/png");
});

test("the key changes only when different files would be sent", () => {
  const a = planBroadwayDocuments([doc("photo", "image/jpeg", "p1"), doc("birth_certificate", "application/pdf", "c1")]);
  const same = planBroadwayDocuments([doc("passport", "image/jpeg", "x"), doc("birth_certificate", "application/pdf", "c1"), doc("photo", "image/jpeg", "p1")]);
  const reuploaded = planBroadwayDocuments([doc("photo", "image/jpeg", "p2"), doc("birth_certificate", "application/pdf", "c1")]);
  assert.equal(documentsKey(a), documentsKey(same));
  assert.notEqual(documentsKey(a), documentsKey(reuploaded));
});

test("photos are cropped square the way Broadway crops its own: centred, a little above centre on a portrait", () => {
  assert.deepEqual(squareCrop(600, 800), { side: 600, left: 0, top: 60 });
  assert.deepEqual(squareCrop(800, 600), { side: 600, left: 100, top: 0 });
  assert.deepEqual(squareCrop(500, 500), { side: 500, left: 0, top: 0 });
});
