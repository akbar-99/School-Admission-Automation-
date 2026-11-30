import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fitText, pdfSafeText } from "./pdf-text";

test("keeps Latin text, drops what Helvetica can't draw, never throws", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  assert.equal(pdfSafeText("Fathima – Hasna · Zoë", font), "Fathima – Hasna · Zoë");
  assert.equal(pdfSafeText("Shafniya 😊🌸", font), "Shafniya");
  assert.equal(pdfSafeText("محمد عاصف", font), "—");
  assert.equal(pdfSafeText("line one\nline two", font), "line one line two");
  assert.equal(pdfSafeText(null, font, ""), "");
  for (const s of ["محمد عاصف", "Zoë 😊", "a\nb"]) {
    assert.doesNotThrow(() => page.drawText(pdfSafeText(s, font), { x: 10, y: 10, size: 9, font }));
  }
});

test("fitText shortens with an ellipsis to the given width", async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  const long = "A very long parent name that will not fit";
  const fitted = fitText(long, font, 9, 60);
  assert.ok(fitted.endsWith("…"));
  assert.ok(font.widthOfTextAtSize(fitted, 9) <= 60);
  assert.equal(fitText("Short", font, 9, 60), "Short");
});

test("wrapText breaks on words and marks cut text with an ellipsis", async () => {
  const { wrapText } = await import("./pdf-text");
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  const lines = wrapText("Good reasoning, needs more practice with fractions and word problems", font, 9, 100, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith("…"));
  for (const l of lines) assert.ok(font.widthOfTextAtSize(l, 9) <= 100);
  assert.deepEqual(wrapText("Short note", font, 9, 100, 3), ["Short note"]);
  assert.deepEqual(wrapText("", font, 9, 100, 3), []);
});
