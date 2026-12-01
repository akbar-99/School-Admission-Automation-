import "server-only";

// A small, upright JPEG of the student's photo for the admission record.
// Phone photos are often stored sideways with a "rotate me" tag that PDFs
// ignore; rotate() applies it. Shrinking keeps each record PDF small instead
// of carrying a multi-megabyte original. Null when the file isn't an image
// sharp can read (a PDF "photo", a HEIC) — the record is made without one.
export async function photoForPdf(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const { default: sharp } = await import("sharp");
    const out = await sharp(bytes, { failOn: "none" })
      .rotate()
      .resize({ width: 320, height: 400, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82 })
      .toBuffer();
    return new Uint8Array(out);
  } catch (err) {
    console.error("[enrolled-export] photo not usable in the record:", err instanceof Error ? err.message : err);
    return null;
  }
}
