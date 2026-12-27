import "server-only";
import { after } from "next/server";
import { config } from "@/lib/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { logAudit } from "@/lib/audit";
import { largestPdfPicture } from "@/lib/pdf-photo";
import { sendBroadwayDocuments, uploadBroadwayFile, type BroadwayDocumentOutcome } from "@/lib/broadway";
import {
  BROADWAY_PHOTO_SIZE,
  documentsKey,
  planBroadwayDocuments,
  squareCrop,
  type StoredDocument,
} from "@/lib/broadway-documents-plan";

// ---------------------------------------------------------------------------
// An enrolled student's photo and birth certificate, sent to Broadway once
// the admission itself is there: the photo becomes the student's profile
// photo, the certificate their birth certificate record (seen only by the
// admin team, the COO, the MD and the class teacher — never families).
// The Passport/Aadhaar is not sent.
//
// What was sent is kept in the audit log ("broadway.documents_sent", with
// the storage paths as a key), so the same files are never sent twice and a
// re-upload in the tracker goes again. No table change is needed. Never
// throws: a failure is logged ("broadway.documents_failed") and shown on
// Admin → Broadway, where "Send documents" tries again.
// ---------------------------------------------------------------------------

export const DOCS_SENT = "broadway.documents_sent";
export const DOCS_FAILED = "broadway.documents_failed";

export type DocumentsSendResult =
  | {
      status: "sent";
      photo: BroadwayDocumentOutcome | null;
      birthCertificate: BroadwayDocumentOutcome | null;
      notes: string[];
    }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

/**
 * Upright, cropped square and 320 px, as Broadway's own photo upload makes
 * them. A photo uploaded as a PDF gives up the picture inside it first.
 * Null when there's no readable image.
 */
export async function photoForBroadway(file: Uint8Array, type = ""): Promise<Uint8Array | null> {
  try {
    const { default: sharp } = await import("sharp");
    let bytes = file;
    if (type === "application/pdf") {
      const pic = await largestPdfPicture(file);
      if (!pic) return null;
      bytes =
        pic.kind === "encoded"
          ? pic.data
          : new Uint8Array(
              await sharp(pic.data, { raw: { width: pic.width, height: pic.height, channels: pic.channels } })
                .png()
                .toBuffer(),
            );
    }
    const meta = await sharp(bytes, { failOn: "none" }).metadata();
    if (!meta.width || !meta.height) return null;
    // EXIF orientations 5–8 are stored sideways: rotate() turns them, so the
    // crop is worked out on the turned size.
    const sideways = (meta.orientation ?? 1) >= 5;
    const crop = squareCrop(sideways ? meta.height : meta.width, sideways ? meta.width : meta.height);
    const size = Math.min(BROADWAY_PHOTO_SIZE, crop.side);
    const out = await sharp(bytes, { failOn: "none" })
      .rotate()
      .extract({ left: crop.left, top: crop.top, width: crop.side, height: crop.side })
      .resize(size, size)
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 86 })
      .toBuffer();
    return new Uint8Array(out);
  } catch (err) {
    console.error("[broadway] photo not usable:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** A file name Broadway shows and downloads with: "Birth certificate - Riya Thomas.pdf". */
function fileName(label: string, studentName: string | null, ext: string) {
  const who = (studentName ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  return `${label}${who ? ` - ${who}` : ""}.${ext}`;
}

const extOf = (d: StoredDocument) =>
  d.type === "application/pdf" ? "pdf" : d.type === "image/png" ? "png" : d.type === "image/webp" ? "webp" : "jpg";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

/** The key of the last successful send for this application, if any. */
async function lastSentKey(admin: AdminClient, applicationId: string): Promise<string | null> {
  const { data } = await admin
    .from("audit_logs")
    .select("details")
    .eq("entity_id", applicationId)
    .eq("action", DOCS_SENT)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const key = (data?.details as { key?: unknown } | null)?.key;
  return typeof key === "string" ? key : null;
}

export async function sendDocumentsToBroadway(
  applicationId: string,
  opts: { force?: boolean } = {},
): Promise<DocumentsSendResult> {
  if (!config.broadway.enabled) return { status: "skipped", reason: "Broadway is not connected" };
  const admin = createSupabaseAdminClient();

  const { data: app, error } = await admin
    .from("applications")
    .select("id, admission_number, documents, broadway_student_id, on_hold_at, withdrawn_at, students(full_name)")
    .eq("id", applicationId)
    .maybeSingle();
  if (error || !app) return { status: "skipped", reason: error?.message ?? "Application not found" };
  if (!app.broadway_student_id) return { status: "skipped", reason: "Not in Broadway yet" };
  if (app.withdrawn_at) return { status: "skipped", reason: "Withdrawn" };
  if (app.on_hold_at) return { status: "skipped", reason: "On hold for a later year" };

  const plan = planBroadwayDocuments(app.documents);
  if (!plan.photo && !plan.birthCertificate.length) return { status: "skipped", reason: plan.notes.join("; ") };
  const key = documentsKey(plan);
  if (!opts.force && (await lastSentKey(admin, app.id)) === key) return { status: "skipped", reason: "Already sent" };

  const studentName = (app.students as unknown as { full_name: string | null } | null)?.full_name ?? null;
  const notes = [...plan.notes];
  try {
    // A file missing from storage can't be fixed by trying again — it's
    // noted. Not reaching Broadway can, so that fails the whole send and
    // nothing is attached half-way.
    const download = async (d: StoredDocument): Promise<Uint8Array | null> => {
      const { data, error: dlError } = await admin.storage.from("documents").download(d.path);
      if (dlError || !data) {
        notes.push(`${d.category === "photo" ? "The photo" : "A birth certificate file"} could not be read from storage: add it in Broadway`);
        return null;
      }
      return new Uint8Array(await data.arrayBuffer());
    };

    let photoId: string | undefined;
    if (plan.photo) {
      const original = await download(plan.photo);
      const square = original ? await photoForBroadway(original, plan.photo.type) : null;
      if (original && !square) {
        notes.push(
          plan.photo.type === "application/pdf"
            ? "The photo is a PDF with no picture inside that could be used: add the photo in Broadway"
            : "The photo could not be opened as an image: add it in Broadway",
        );
      }
      if (square) {
        const up = await uploadBroadwayFile({
          purpose: "photo",
          name: fileName("Photo", studentName, "jpg"),
          type: "image/jpeg",
          data: square,
        });
        if (!up.ok) throw new Error(`Photo upload failed: ${up.error}`);
        photoId = up.id;
      }
    }

    const certIds: string[] = [];
    for (const [i, d] of plan.birthCertificate.entries()) {
      const bytes = await download(d);
      if (!bytes) continue;
      const label = plan.birthCertificate.length > 1 ? `Birth certificate ${i + 1}` : "Birth certificate";
      const up = await uploadBroadwayFile({
        purpose: "birth-certificate",
        name: fileName(label, studentName, extOf(d)),
        type: d.type,
        data: bytes,
      });
      if (!up.ok) throw new Error(`Birth certificate upload failed: ${up.error}`);
      certIds.push(up.id);
    }

    if (!photoId && !certIds.length) {
      // Nothing usable — recorded as done (with why), so it isn't retried
      // until the files change in the tracker.
      await logAudit({
        action: DOCS_SENT,
        entity: "application",
        entityId: app.id,
        details: { key, photo: null, birth_certificate: null, warnings: [], notes },
      });
      return { status: "sent", photo: null, birthCertificate: null, notes };
    }

    const res = await sendBroadwayDocuments({
      id: app.id,
      ...(photoId ? { photo: photoId } : {}),
      ...(certIds.length ? { birthCertificate: certIds } : {}),
    });
    if (!res.ok) throw new Error(res.error);

    await logAudit({
      action: DOCS_SENT,
      entity: "application",
      entityId: app.id,
      details: { key, photo: res.photo, birth_certificate: res.birthCertificate, warnings: res.warnings, notes },
    });
    return { status: "sent", photo: res.photo, birthCertificate: res.birthCertificate, notes: [...notes, ...res.warnings] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[broadway] documents send failed", app.id, message);
    await logAudit({ action: DOCS_FAILED, entity: "application", entityId: app.id, details: { error: message } });
    return { status: "failed", error: message };
  }
}

/**
 * Right after an admission reaches Broadway: send its documents once the
 * response has gone, so enrolment never waits on file uploads. Outside a
 * request (a script) it just runs.
 */
export function scheduleDocumentsToBroadway(applicationId: string) {
  const run = async () => {
    await sendDocumentsToBroadway(applicationId);
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

// ---------------------------------------------------------------------------
// Admin → Broadway: where every enrolled student's documents stand, and
// sending the ones not there yet.
// ---------------------------------------------------------------------------
export interface DocumentsRow {
  applicationId: string;
  studentName: string;
  admissionNumber: string | null;
  state: "sent" | "failed" | "pending";
  /** Why something couldn't go, or the last error. */
  attention: string[];
}

export async function documentsOverview(): Promise<DocumentsRow[]> {
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("applications")
    .select("id, admission_number, documents, students(full_name)")
    .not("broadway_student_id", "is", null)
    .is("withdrawn_at", null)
    .is("on_hold_at", null)
    .order("admission_number", { ascending: true });
  const apps = (data ?? []) as unknown as {
    id: string;
    admission_number: string | null;
    documents: unknown;
    students: { full_name: string | null } | null;
  }[];

  const logs = await selectInChunks(
    apps.map((a) => a.id),
    (chunk) =>
      admin
        .from("audit_logs")
        .select("entity_id, action, details, created_at")
        .in("entity_id", chunk)
        .in("action", [DOCS_SENT, DOCS_FAILED])
        .order("created_at", { ascending: false }),
  );
  const latest = new Map<string, { action: string; details: Record<string, unknown> | null; created_at: string }>();
  for (const l of logs as { entity_id: string; action: string; details: Record<string, unknown> | null; created_at: string }[]) {
    const had = latest.get(l.entity_id);
    if (!had || l.created_at > had.created_at) latest.set(l.entity_id, l);
  }

  return apps.map((a) => {
    const plan = planBroadwayDocuments(a.documents);
    const last = latest.get(a.id);
    const base = {
      applicationId: a.id,
      studentName: a.students?.full_name ?? "—",
      admissionNumber: a.admission_number,
    };
    if (last?.action === DOCS_FAILED) {
      return { ...base, state: "failed" as const, attention: [String(last.details?.error ?? "Failed")] };
    }
    if (last?.action === DOCS_SENT && last.details?.key === documentsKey(plan)) {
      const notes = Array.isArray(last.details?.notes) ? (last.details.notes as string[]) : [];
      return { ...base, state: "sent" as const, attention: notes };
    }
    return { ...base, state: "pending" as const, attention: plan.notes };
  });
}

/** Send every student's documents that aren't in Broadway yet (or failed last time), a few at a time. */
export async function sendPendingDocumentsToBroadway(): Promise<{ sent: number; failed: number; skipped: number }> {
  const rows = (await documentsOverview()).filter((r) => r.state !== "sent");
  const counts = { sent: 0, failed: 0, skipped: 0 };
  const queue = [...rows];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const res = await sendDocumentsToBroadway(r.applicationId);
      counts[res.status] += 1;
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));
  return counts;
}
