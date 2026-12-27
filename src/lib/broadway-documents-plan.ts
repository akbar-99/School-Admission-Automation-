// Which of an application's uploaded documents go to Broadway, and how —
// pure, so it can be tested without Supabase or Broadway. Only the photo
// (as the student's profile photo) and the birth certificate are sent; the
// Passport/Aadhaar stays in the tracker. See docs/broadway-integration.md.

export interface StoredDocument {
  category: string;
  type: string;
  path: string;
  name: string;
  size: number;
}

/** A photo the tracker can turn into Broadway's profile photo (a JPEG): an image, or a PDF with the photo inside. */
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
/** Broadway's birth certificate: a PDF or photos, up to 4 files. */
const CERT_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
export const BROADWAY_CERT_FILES_MAX = 4;

export interface BroadwayDocumentsPlan {
  photo: StoredDocument | null;
  birthCertificate: StoredDocument[];
  /** What can't be sent and why, for the admin team to do by hand in Broadway. */
  notes: string[];
}

const typeOf = (d: StoredDocument) => {
  const t = (d.type ?? "").toLowerCase();
  if (t) return t === "image/jpg" ? "image/jpeg" : t;
  const ext = (d.name ?? d.path ?? "").split(".").pop()?.toLowerCase();
  return ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "";
};

export function planBroadwayDocuments(raw: unknown): BroadwayDocumentsPlan {
  const docs = (Array.isArray(raw) ? raw : []).filter(
    (d): d is StoredDocument => Boolean(d && typeof d === "object" && typeof (d as StoredDocument).path === "string" && (d as StoredDocument).path),
  );
  const notes: string[] = [];

  // The latest photo upload, if there is more than one.
  const photos = docs.filter((d) => d.category === "photo");
  const photoDoc = photos.at(-1) ?? null;
  let photo: StoredDocument | null = null;
  if (!photoDoc) notes.push("No photo uploaded");
  else if (!PHOTO_TYPES.has(typeOf(photoDoc))) notes.push("The photo is not an image or a PDF: add the photo in Broadway");
  else photo = { ...photoDoc, type: typeOf(photoDoc) };

  const certs = docs.filter((d) => d.category === "birth_certificate");
  const usable = certs.filter((d) => CERT_TYPES.has(typeOf(d))).map((d) => ({ ...d, type: typeOf(d) }));
  if (!certs.length) notes.push("No birth certificate uploaded");
  else if (!usable.length) notes.push("The birth certificate is not a PDF or photo: add it in Broadway");
  if (usable.length > BROADWAY_CERT_FILES_MAX) notes.push(`Only the latest ${BROADWAY_CERT_FILES_MAX} birth certificate files were sent`);

  return { photo, birthCertificate: usable.slice(-BROADWAY_CERT_FILES_MAX), notes };
}

/**
 * Which files a send carried: the same key again means nothing new to send.
 * Storage paths are unique per upload, so a re-upload in the tracker gives a
 * new key and the documents go again.
 */
export function documentsKey(plan: Pick<BroadwayDocumentsPlan, "photo" | "birthCertificate">): string {
  return JSON.stringify({ photo: plan.photo?.path ?? null, birthCertificate: plan.birthCertificate.map((d) => d.path) });
}

/**
 * The square Broadway crops a profile photo to (its own photo upload does
 * the same, src/pages/photos.tsx shrinkPhoto): the full width or height,
 * centred, a little above centre on a portrait, where the face is.
 */
export function squareCrop(width: number, height: number): { left: number; top: number; side: number } {
  const side = Math.min(width, height);
  return {
    side,
    left: Math.floor((width - side) / 2),
    top: height > width ? Math.floor((height - side) * 0.3) : 0,
  };
}

/** Broadway's profile photos are 320 × 320 (smaller only if the photo is). */
export const BROADWAY_PHOTO_SIZE = 320;
