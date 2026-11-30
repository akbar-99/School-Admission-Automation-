import type { PDFFont } from "pdf-lib";

// The PDFs use pdf-lib's built-in Helvetica, which can only draw Latin
// (WinAnsi) characters. One Arabic letter or emoji in a name, such as an
// Instagram display name, makes drawText/widthOfTextAtSize throw and the
// whole PDF fail. This keeps the characters the font can draw, drops the
// rest, and turns newlines into spaces (drawText ignores them). Text left
// with nothing readable becomes `fallback`.
const characterSets = new WeakMap<PDFFont, Set<number>>();

export function pdfSafeText(value: string | null | undefined, font: PDFFont, fallback = "—"): string {
  if (!value) return fallback;
  let supported = characterSets.get(font);
  if (!supported) {
    supported = new Set(font.getCharacterSet());
    characterSets.set(font, supported);
  }
  let out = "";
  for (const ch of value.replace(/\s+/g, " ")) {
    if (supported.has(ch.codePointAt(0)!)) out += ch;
  }
  out = out.replace(/\s+/g, " ").trim();
  return out || fallback;
}

// Shortens text with "…" until it fits `maxWidth` at `size`.
export function fitText(value: string, font: PDFFont, size: number, maxWidth: number): string {
  let v = value;
  while (v.length > 1 && font.widthOfTextAtSize(v, size) > maxWidth) v = v.slice(0, -2) + "…";
  return v;
}

// Breaks text into lines no wider than `maxWidth`, at most `maxLines`; the
// last kept line ends in "…" when text was cut. Pass text through
// pdfSafeText first.
export function wrapText(value: string, font: PDFFont, size: number, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of value.split(" ").filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = fitText(word, font, size, maxWidth);
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = fitText(`${kept[maxLines - 1]}…`, font, size, maxWidth);
  return kept;
}
