import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { config } from "@/lib/config";
import { getSettings } from "@/lib/settings";
import { fetchSchoolLogo } from "@/lib/school-logo";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { zonedYMD } from "@/lib/utils";
import { planEnrolledZip, type PlannedDocument } from "@/lib/enrolled-export-paths";
import { fetchEnrolledStudents } from "@/lib/enrolled-students-report";
import { generateEnrolledStudentsExcel } from "@/lib/enrolled-students-excel";
import { zipStream, type ZipEntry } from "@/lib/zip-stream";

export const dynamic = "force-dynamic";

// How many documents are fetched from storage ahead of the one being written.
const PREFETCH = 4;

// Admin/COO only: one ZIP with every enrolled student's full details as an
// Excel sheet, and their uploaded documents in a folder per class → student.
// Streamed, so the download starts at once and the server never holds the
// whole ZIP. Each download is recorded in the audit log, since it holds
// every child's passport and birth certificate.
export async function GET() {
  const { profile } = await requireRole(["admin", "coo"]);

  const [rows, settings, logo] = await Promise.all([fetchEnrolledStudents(), getSettings(), fetchSchoolLogo()]);
  const timeZone = config.school.timezone;
  const now = new Date();
  const { y, m, d } = zonedYMD(now, timeZone);
  const today = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const generatedAt = `${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(now)} ${config.school.timezoneLabel}`;

  const students = planEnrolledZip(rows);
  const documents = students.flatMap((s) => s.documents);
  const root = `enrolled-students-${today}`;

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.export_enrolled_students",
    entity: "applications",
    details: { students: students.length, documents: documents.length },
  });

  const admin = createSupabaseAdminClient();
  const download = async (doc: PlannedDocument): Promise<Uint8Array | null> => {
    try {
      const { data, error } = await admin.storage.from("documents").download(doc.storagePath);
      if (error || !data) throw error ?? new Error("no data");
      return new Uint8Array(await data.arrayBuffer());
    } catch (err) {
      console.error(`[enrolled-export] couldn't download ${doc.storagePath}:`, err instanceof Error ? err.message : err);
      return null;
    }
  };

  // Documents in class order, a few downloading ahead; one that can't be
  // downloaded is left out and marked in the spreadsheet, which goes last
  // so it knows.
  async function* entries(): AsyncGenerator<ZipEntry> {
    const missing = new Set<string>();
    const pending = new Map<number, Promise<Uint8Array | null>>();
    for (let i = 0; i < documents.length; i++) {
      for (let j = i; j < Math.min(documents.length, i + PREFETCH); j++) {
        if (!pending.has(j)) pending.set(j, download(documents[j]));
      }
      const data = await pending.get(i)!;
      pending.delete(i);
      if (data) yield { path: `${root}/${documents[i].path}`, data };
      else missing.add(documents[i].path);
    }

    const excel = await generateEnrolledStudentsExcel({
      schoolName: settings.schoolName,
      schoolPhone: settings.schoolPhone,
      schoolEmail: settings.schoolEmail,
      logo,
      generatedAt,
      today,
      students,
      missing,
    });
    yield { path: `${root}/Enrolled students ${today}.xlsx`, data: new Uint8Array(excel) };
  }

  return new Response(zipStream(entries()), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${root}.zip"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
