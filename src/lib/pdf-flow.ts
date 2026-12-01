import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { fitText, pdfSafeText, wrapText } from "@/lib/pdf-text";

// A small top-to-bottom layout helper for A4 portrait documents (the
// admission record and the admission agreement): letterhead on page 1, a
// running header on later pages, headings, label/value grids, paragraphs,
// automatic page breaks, and "Page X of Y" footers.

export const TEAL = rgb(0x1b / 255, 0x7e / 255, 0x9a / 255);
export const INK = rgb(0x14 / 255, 0x32 / 255, 0x3b / 255);
export const GREY = rgb(0x5c / 255, 0x72 / 255, 0x7a / 255);
export const GREEN = rgb(0x2f / 255, 0x8f / 255, 0x6b / 255);
export const RED = rgb(0xc0 / 255, 0x39 / 255, 0x2b / 255);
export const LINE = rgb(0xe0 / 255, 0xe9 / 255, 0xea / 255);
export const SOFT = rgb(0xf4 / 255, 0xf7 / 255, 0xf7 / 255);

const W = 595.28;
const H = 841.89;
const M = 48;
const BOTTOM = 58; // keep clear of the footer

export interface Letterhead {
  schoolName: string;
  schoolPhone: string;
  schoolEmail: string;
  logo: Uint8Array | null;
  title: string; // "ADMISSION RECORD"
  subtitle: string; // under the title, right-aligned
  runningHeader: string; // top of pages 2+
  footer: string; // bottom-left of every page
}

export interface Field {
  label: string;
  value: string | null | undefined;
  full?: boolean; // span the whole width (addresses, remarks)
  color?: RGB;
  bold?: boolean;
}

export class PdfFlow {
  readonly left = M;
  readonly right = W - M;
  readonly width = W - 2 * M;
  page!: PDFPage;
  y = H - M;

  private constructor(
    readonly doc: PDFDocument,
    readonly font: PDFFont,
    readonly bold: PDFFont,
    private readonly head: Letterhead,
  ) {}

  static async create(head: Letterhead, title: string): Promise<PdfFlow> {
    const doc = await PDFDocument.create();
    doc.setTitle(title); // document properties are Unicode — no font limits
    doc.setAuthor(head.schoolName);
    const flow = new PdfFlow(
      doc,
      await doc.embedFont(StandardFonts.Helvetica),
      await doc.embedFont(StandardFonts.HelveticaBold),
      head,
    );
    flow.page = doc.addPage([W, H]);
    await flow.letterhead();
    return flow;
  }

  // Text the font can draw (see pdfSafeText).
  safe(value: string | null | undefined, fallback = "—"): string {
    return pdfSafeText(value, this.font, fallback);
  }

  text(s: string, x: number, y: number, size: number, font: PDFFont = this.font, color: RGB = INK): void {
    if (s) this.page.drawText(s, { x, y, size, font, color });
  }

  textRight(s: string, rightX: number, y: number, size: number, font: PDFFont = this.font, color: RGB = INK): void {
    this.text(s, rightX - font.widthOfTextAtSize(s, size), y, size, font, color);
  }

  private async letterhead(): Promise<void> {
    const h = this.head;
    let nameX = M;
    if (h.logo) {
      try {
        const png = await this.doc.embedPng(h.logo);
        const height = 40;
        const width = (png.width / png.height) * height;
        this.page.drawImage(png, { x: M, y: this.y - height, width, height });
        nameX = M + width + 12;
      } catch {
        // A bad logo just leaves the school name on its own.
      }
    }
    const titleW = Math.max(this.bold.widthOfTextAtSize(h.title, 13), this.font.widthOfTextAtSize(h.subtitle, 8.5));
    const nameW = this.right - titleW - 16 - nameX;
    this.text(fitText(this.safe(h.schoolName), this.bold, 15, nameW), nameX, this.y - 17, 15, this.bold, TEAL);
    this.text(
      fitText(this.safe(`${h.schoolPhone}  ·  ${h.schoolEmail}`, ""), this.font, 8.5, nameW),
      nameX,
      this.y - 31,
      8.5,
      this.font,
      GREY,
    );
    this.textRight(this.safe(h.title), this.right, this.y - 16, 13, this.bold, INK);
    this.textRight(this.safe(h.subtitle, ""), this.right, this.y - 29, 8.5, this.font, GREY);
    this.y -= 50;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: this.right, y: this.y }, thickness: 1.5, color: TEAL });
    this.y -= 18;
  }

  newPage(): void {
    this.page = this.doc.addPage([W, H]);
    this.y = H - M;
    this.text(fitText(this.safe(this.head.runningHeader), this.font, 8.5, this.width), M, this.y - 6, 8.5, this.font, GREY);
    this.y -= 14;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: this.right, y: this.y }, thickness: 0.5, color: LINE });
    this.y -= 16;
  }

  // Starts a new page unless `height` more points fit on this one.
  ensure(height: number): void {
    if (this.y - height < BOTTOM) this.newPage();
  }

  space(points: number): void {
    this.y -= points;
  }

  heading(title: string): void {
    this.ensure(60); // never strand a heading at the bottom of a page
    this.y -= 8;
    this.text(this.safe(title).toUpperCase(), M, this.y - 10, 9.5, this.bold, TEAL);
    this.y -= 16;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: this.right, y: this.y }, thickness: 0.75, color: LINE });
    this.y -= 10;
  }

  // Label-over-value cells, two per row; `full` fields take a whole row.
  fields(list: Field[]): void {
    const gap = 20;
    const half = (this.width - gap) / 2;
    const rows: Field[][] = [];
    for (const f of list) {
      const last = rows.at(-1);
      if (!f.full && last && last.length === 1 && !last[0].full) last.push(f);
      else rows.push([f]);
    }
    for (const row of rows) {
      const cellW = row[0].full ? this.width : half;
      const cells = row.map((f) => ({
        f,
        lines: wrapText(this.safe(f.value), f.bold ? this.bold : this.font, 10, cellW, 8),
      }));
      const height = 12 + Math.max(...cells.map((c) => c.lines.length)) * 13 + 7;
      this.ensure(height);
      cells.forEach(({ f, lines }, i) => {
        const x = M + i * (half + gap);
        this.text(this.safe(f.label).toUpperCase(), x, this.y - 8, 7, this.bold, GREY);
        lines.forEach((line, j) => this.text(line, x, this.y - 21 - j * 13, 10, f.bold ? this.bold : this.font, f.color ?? INK));
      });
      this.y -= height;
    }
  }

  // A wrapped paragraph; newlines in `value` start new lines.
  paragraph(value: string, options: { size?: number; font?: PDFFont; color?: RGB; indent?: number; after?: number } = {}): void {
    const size = options.size ?? 10;
    const font = options.font ?? this.font;
    const indent = options.indent ?? 0;
    const leading = size * 1.45;
    for (const raw of value.split("\n")) {
      const lines = wrapText(this.safe(raw, ""), font, size, this.width - indent, 200);
      for (const line of lines.length ? lines : [""]) {
        this.ensure(leading);
        this.text(line, M + indent, this.y - size, size, font, options.color ?? INK);
        this.y -= leading;
      }
    }
    this.y -= options.after ?? 6;
  }

  // A tinted box holding one line of text — for status banners.
  banner(value: string, color: RGB, fill: RGB): void {
    const size = 9.5;
    const lines = wrapText(this.safe(value), this.font, size, this.width - 24, 4);
    const height = lines.length * 13 + 12;
    this.ensure(height + 6);
    this.page.drawRectangle({ x: M, y: this.y - height, width: this.width, height, color: fill, borderColor: color, borderWidth: 0.75 });
    lines.forEach((line, i) => this.text(line, M + 12, this.y - 16 - i * 13, size, this.font, color));
    this.y -= height + 10;
  }

  async finish(): Promise<Uint8Array> {
    const pages = this.doc.getPages();
    const footer = this.safe(this.head.footer, "");
    pages.forEach((p, i) => {
      p.drawLine({ start: { x: M, y: 40 }, end: { x: this.right, y: 40 }, thickness: 0.5, color: LINE });
      const num = `Page ${i + 1} of ${pages.length}`;
      p.drawText(fitText(footer, this.font, 7.5, this.width - 70), { x: M, y: 28, size: 7.5, font: this.font, color: GREY });
      p.drawText(num, { x: this.right - this.font.widthOfTextAtSize(num, 7.5), y: 28, size: 7.5, font: this.font, color: GREY });
    });
    return this.doc.save();
  }
}
