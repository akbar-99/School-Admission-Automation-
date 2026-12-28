import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { AppStatus, WithdrawalType } from "@/lib/types";
import type { Temperature } from "@/lib/lead-scoring";

export interface AdmissionsReportFilters {
  status?: AppStatus;
  category?: "KG" | "GRADE";
  grade?: string;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  createdBy?: string; // restrict to leads created by this staff user (marketing scoping)
}

export interface AdmissionsReportRow {
  id: string;
  status: AppStatus;
  category: string | null;
  gradeApplying: string | null;
  admissionNumber: string | null;
  createdAt: string;
  parentName: string;
  parentPhone: string;
  studentName: string;
  leadSource: string | null;
  leadSourceOther: string | null;
  sectionGrade: string | null;
  sectionName: string | null;
  withdrawnAt: string | null;
  withdrawalType: WithdrawalType | null;
  withdrawalReason: string | null;
  // Held for a later academic year (0089); null when not on hold.
  onHoldForYear: number | null;
  // On hold after the assessment, not ready yet (0090).
  assessmentHold: boolean;
  marketingRemarks: string | null;
  leadTemperature: Temperature | null;
  leadTemperatureOverride: Temperature | null;
  leadScorePoints: number | null;
  createdBy: string | null;
  parentId: string;
  externalContactId: string | null;
}

// Reads the same filter keys the admin overview page's filter form submits.
export function parseAdmissionsFilters(sp: {
  status?: string;
  category?: string;
  grade?: string;
  from?: string;
  to?: string;
}): AdmissionsReportFilters {
  return {
    status: (sp.status as AppStatus) || undefined,
    category: sp.category === "KG" || sp.category === "GRADE" ? sp.category : undefined,
    grade: sp.grade || undefined,
    from: sp.from || undefined,
    to: sp.to || undefined,
  };
}

export function describeFilters(filters: AdmissionsReportFilters): string {
  const parts: string[] = [];
  if (filters.status) parts.push(`Status: ${filters.status.replaceAll("_", " ")}`);
  if (filters.category) parts.push(`Category: ${filters.category}`);
  if (filters.grade) parts.push(`Grade: ${filters.grade}`);
  if (filters.from || filters.to) {
    parts.push(`Created: ${filters.from ?? "any"} to ${filters.to ?? "any"}`);
  }
  return parts.length ? parts.join(" · ") : "All applications";
}

// Shared by the on-screen table (capped) and the PDF/Excel exports
// (effectively unbounded, capped generously for safety).
export async function fetchAdmissionsReportRows(
  filters: AdmissionsReportFilters,
  limit: number,
): Promise<AdmissionsReportRow[]> {
  const admin = createSupabaseAdminClient();
  let query = admin
    .from("applications")
    .select(
      "id, created_by, parent_id, external_contact_id, status, category, grade_applying, admission_number, lead_source, lead_source_other, created_at, lead_student_name, withdrawn_at, withdrawal_type, withdrawal_reason, on_hold_at, on_hold_for_year, marketing_remarks, lead_temperature, lead_temperature_override, lead_score_points, parents(full_name, phone), students(full_name), sections(grade, name), assessment_results(outcome)",
    )
    .order("created_at", { ascending: false })
    .limit(limit);

  if (filters.status) query = query.eq("status", filters.status);
  if (filters.category) query = query.eq("category", filters.category);
  if (filters.grade) query = query.eq("grade_applying", filters.grade);
  if (filters.from) query = query.gte("created_at", `${filters.from}T00:00:00`);
  if (filters.to) query = query.lte("created_at", `${filters.to}T23:59:59`);
  if (filters.createdBy) query = query.eq("created_by", filters.createdBy);

  const { data } = await query;
  return ((data ?? []) as unknown as {
    id: string;
    status: AppStatus;
    category: string | null;
    grade_applying: string | null;
    admission_number: string | null;
    lead_source: string | null;
    lead_source_other: string | null;
    created_at: string;
    lead_student_name: string | null;
    withdrawn_at: string | null;
    withdrawal_type: WithdrawalType | null;
    withdrawal_reason: string | null;
    on_hold_at: string | null;
    on_hold_for_year: number | null;
    marketing_remarks: string | null;
    lead_temperature: Temperature | null;
    lead_temperature_override: Temperature | null;
    lead_score_points: number | null;
    created_by: string | null;
    parent_id: string;
    external_contact_id: string | null;
    parents: { full_name: string; phone: string } | null;
    students: { full_name: string } | null;
    sections: { grade: string; name: string } | null;
    assessment_results: { outcome: string } | null; // one per application
  }[]).map((r) => ({
    id: r.id,
    status: r.status,
    category: r.category,
    gradeApplying: r.grade_applying,
    admissionNumber: r.admission_number,
    leadSource: r.lead_source,
    leadSourceOther: r.lead_source_other,
    createdAt: r.created_at,
    parentName: r.parents?.full_name ?? "—",
    parentPhone: r.parents?.phone ?? "—",
    // Before the full details form is submitted there's no students row yet
    // — fall back to the name captured at lead creation rather than "—", so
    // an in-progress applicant is still identifiable on the table/exports.
    studentName: r.students?.full_name ?? r.lead_student_name ?? "—",
    sectionGrade: r.sections?.grade ?? null,
    sectionName: r.sections?.name ?? null,
    withdrawnAt: r.withdrawn_at,
    withdrawalType: r.withdrawal_type,
    withdrawalReason: r.withdrawal_reason,
    onHoldForYear: r.on_hold_at ? r.on_hold_for_year : null,
    assessmentHold: r.assessment_results?.outcome === "HOLD",
    marketingRemarks: r.marketing_remarks,
    leadTemperature: r.lead_temperature,
    leadTemperatureOverride: r.lead_temperature_override,
    leadScorePoints: r.lead_score_points,
    createdBy: r.created_by,
    parentId: r.parent_id,
    externalContactId: r.external_contact_id,
  }));
}
