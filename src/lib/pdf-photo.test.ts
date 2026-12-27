import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { largestPdfPicture } from "./pdf-photo";

const picture = (w: number, h: number, colour: string) =>
  sharp({ create: { width: w, height: h, channels: 3, background: colour } });

test("a JPEG saved into a PDF comes out whole; the largest picture wins", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const banner = await pdf.embedJpg(await picture(300, 40, "#0000ff").jpeg().toBuffer());
  const photo = await pdf.embedJpg(await picture(400, 500, "#00ff00").jpeg().toBuffer());
  page.drawImage(banner, { x: 0, y: 760 });
  page.drawImage(photo, { x: 100, y: 100 });
  const pic = await largestPdfPicture(await pdf.save());
  assert.equal(pic?.kind, "encoded");
  assert.deepEqual([pic?.width, pic?.height], [400, 500]);
  const meta = await sharp(pic!.data).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["jpeg", 400, 500]);
});

test("plain pixels in a PDF (a PNG saved into it) come out as raw RGB", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const png = await pdf.embedPng(await picture(120, 90, "#ff0000").png().toBuffer());
  page.drawImage(png, { x: 0, y: 0 });
  const pic = await largestPdfPicture(await pdf.save());
  assert.equal(pic?.kind, "raw");
  assert.deepEqual([pic?.width, pic?.height], [120, 90]);
  if (pic?.kind !== "raw") return;
  assert.equal(pic.channels, 3);
  assert.deepEqual([...pic.data.subarray(0, 3)], [255, 0, 0]);
});

test("a PDF with no picture, or not a PDF at all, gives nothing", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText("Photo attached separately", { font: await pdf.embedFont(StandardFonts.Helvetica) });
  assert.equal(await largestPdfPicture(await pdf.save()), null);
  assert.equal(await largestPdfPicture(new TextEncoder().encode("not a pdf")), null);
});
