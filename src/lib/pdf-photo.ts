import { constants, inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFObject } from "pdf-lib";

// A "photo" uploaded as a PDF is nearly always a phone photo or a scan
// saved into a PDF: the picture is inside it, whole. This finds the largest
// picture in the file and gives it back as image bytes, so it can become a
// profile photo like any JPEG. Only what can be read without drawing the
// page: a JPEG inside the PDF (most of them), or plain 8-bit grey/RGB
// pixels. Anything else (CMYK, indexed colours, a page of text) → null.

export type PdfPicture =
  | { kind: "encoded"; data: Uint8Array; width: number; height: number }
  | { kind: "raw"; data: Uint8Array; width: number; height: number; channels: 1 | 3 };

// Some PDF writers leave a zipped stream a few bytes short of its proper
// end; reading what's there (as PDF viewers do) still gives every byte.
const unzip = (data: Uint8Array) => new Uint8Array(inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH }));

const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : null);
const numberOf = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : null);

function filters(dict: PDFDict): string[] | null {
  const f = dict.lookup(PDFName.of("Filter"));
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) {
    const names = f.asArray().map((x) => nameOf(x instanceof PDFRef ? dict.context.lookup(x) : x));
    return names.every((n): n is string => Boolean(n)) ? (names as string[]) : null;
  }
  return null;
}

/** Colour channels of DeviceGray/DeviceRGB or an ICC profile of 1 or 3 components; null for anything else. */
function channelsOf(dict: PDFDict): 1 | 3 | null {
  const cs = dict.lookup(PDFName.of("ColorSpace"));
  const plain = nameOf(cs);
  if (plain === "DeviceRGB") return 3;
  if (plain === "DeviceGray") return 1;
  if (cs instanceof PDFArray && nameOf(cs.lookup(0)) === "ICCBased") {
    const profile = cs.lookup(1);
    const n = profile instanceof PDFRawStream ? numberOf(profile.dict.lookup(PDFName.of("N"))) : null;
    return n === 3 ? 3 : n === 1 ? 1 : null;
  }
  return null;
}

/** Undo PNG row filters (FlateDecode with /Predictor 10–15). */
function unPredict(data: Uint8Array, rowBytes: number, bpp: number): Uint8Array | null {
  const stride = rowBytes + 1;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = data[r * stride];
    const src = data.subarray(r * stride + 1, (r + 1) * stride);
    const row = out.subarray(r * rowBytes, (r + 1) * rowBytes);
    const up = r > 0 ? out.subarray((r - 1) * rowBytes, r * rowBytes) : new Uint8Array(rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = up[i];
      const c = i >= bpp ? up[i - bpp] : 0;
      let v: number;
      if (type === 0) v = 0;
      else if (type === 1) v = a;
      else if (type === 2) v = b;
      else if (type === 3) v = (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else return null;
      row[i] = (src[i] + v) & 0xff;
    }
  }
  return out;
}

function decode(stream: PDFRawStream): PdfPicture | null {
  const dict = stream.dict;
  if (nameOf(dict.lookup(PDFName.of("Subtype"))) !== "Image") return null;
  if (dict.lookup(PDFName.of("ImageMask"))?.toString() === "true") return null;
  const width = numberOf(dict.lookup(PDFName.of("Width")));
  const height = numberOf(dict.lookup(PDFName.of("Height")));
  const f = filters(dict);
  if (!width || !height || !f) return null;
  const contents = stream.contents;

  // A JPEG (or JPEG 2000) kept whole inside the PDF, sometimes zipped as well.
  const last = f.at(-1);
  if ((last === "DCTDecode" || last === "JPXDecode") && f.slice(0, -1).every((x) => x === "FlateDecode")) {
    if (last === "JPXDecode") return null; // sharp can't read JPEG 2000
    let data: Uint8Array = contents;
    for (let i = 0; i < f.length - 1; i++) data = unzip(data);
    return { kind: "encoded", data, width, height };
  }

  // Plain pixels, zipped.
  if (f.length === 1 && f[0] === "FlateDecode") {
    if (numberOf(dict.lookup(PDFName.of("BitsPerComponent"))) !== 8) return null;
    const channels = channelsOf(dict);
    if (!channels) return null;
    let data: Uint8Array = unzip(contents);
    const parms = dict.lookup(PDFName.of("DecodeParms"));
    const predictor = parms instanceof PDFDict ? numberOf(parms.lookup(PDFName.of("Predictor"))) ?? 1 : 1;
    if (predictor >= 10) {
      const un = unPredict(data, width * channels, channels);
      if (!un) return null;
      data = un;
    } else if (predictor !== 1) return null;
    if (data.length < width * height * channels) return null;
    return { kind: "raw", data: data.subarray(0, width * height * channels), width, height, channels };
  }
  return null;
}

/** The largest picture in the PDF that can be read, or null. */
export async function largestPdfPicture(bytes: Uint8Array): Promise<PdfPicture | null> {
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    let best: PdfPicture | null = null;
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      let pic: PdfPicture | null = null;
      try {
        pic = decode(obj);
      } catch {
        pic = null;
      }
      if (pic && (!best || pic.width * pic.height > best.width * best.height)) best = pic;
    }
    return best;
  } catch {
    return null;
  }
}
