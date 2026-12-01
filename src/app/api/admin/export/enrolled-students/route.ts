import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { prepareEnrolledStudentsZip } from "@/lib/enrolled-students-zip";

export const dynamic = "force-dynamic";

// Admin/COO only: every enrolled student's details, documents, admission
// record and agreement as one ZIP (see prepareEnrolledStudentsZip). Each
// download is recorded in the audit log, since it holds every child's
// passport and birth certificate.
export async function GET() {
  const { profile } = await requireRole(["admin", "coo"]);
  const zip = await prepareEnrolledStudentsZip();

  await logAudit({
    actorId: profile.id,
    actorRole: profile.role,
    action: "admin.export_enrolled_students",
    entity: "applications",
    details: { students: zip.students, documents: zip.documents },
  });

  return new Response(zip.stream(), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${zip.filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
