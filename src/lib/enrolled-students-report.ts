import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import type { AssessmentOutcome, DocumentRef, Gender } from "@/lib/types";

export interface EnrolledAssessment {
  outcome: AssessmentOutcome;
  remarks: string | null;
  assessedAt: string; // slot start, else when the result was recorded
  teacher: string | null;
  subjects: { subject: string; score: number | null; maxScore: number | null; comment: string | null }[];
}

// A completed payment, read-only — shown on the admission record.
export interface EnrolledPayment {
  amount: number; // paise
  admissionAmount: number;
  studyMaterialAmount: number;
  includesAdmission: boolean;
  includesStudyMaterial: boolean;
  paidAt: string;
  manual: boolean;
  reference: string | null; // Razorpay payment id, or the manual reference
  receipt: string | null;
  refundedAt: string | null;
}

export interface EnrolledStudentRow {
  applicationId: string;
  grade: string;
  section: string;
  batch: string | null;
  curriculum: string | null;
  classTiming: string | null;
  broadwayClass: string | null;
  admissionNumber: string | null;
  studentName: string;
  dob: string | null;
  gender: Gender | null;
  penNumber: string | null;
  previousSchool: string | null;
  countryOfResidence: string | null;
  currentAddress: string | null;
  permanentAddress: string | null;
  parentName: string | null;
  parentPhone: string | null;
  parentEmail: string | null;
  fatherName: string | null;
  fatherPhone: string | null;
  motherName: string | null;
  motherPhone: string | null;
  documents: DocumentRef[];
  category: string | null;
  gradeApplying: string | null;
  preferredClassTiming: string | null;
  appliedAt: string;
  enrolledAt: string | null;
  agreement: { signature: string | null; acceptedAt: string | null; ip: string | null } | null;
  assessment: EnrolledAssessment | null;
  payments: EnrolledPayment[];
}

interface Raw {
  id: string;
  admission_number: string | null;
  preferred_curriculum: string | null;
  documents: DocumentRef[] | null;
  category: string | null;
  grade_applying: string | null;
  preferred_class_timing: string | null;
  created_at: string;
  agreement_accepted: boolean;
  agreement_accepted_at: string | null;
  agreement_signature: string | null;
  agreement_ip: string | null;
  assessment_results: {
    outcome: AssessmentOutcome;
    remarks: string | null;
    subjects: { subject?: string; score?: number | null; maxScore?: number | null; comment?: string | null }[] | null;
    created_at: string;
    users: { full_name: string | null } | null;
    assessment_slots: { starts_at: string } | null;
  } | null;
  payments: {
    status: string;
    amount: number;
    admission_amount: number;
    study_material_amount: number;
    includes_admission: boolean;
    includes_study_material: boolean;
    razorpay_payment_id: string | null;
    receipt: string | null;
    notes: { manual?: boolean; reference?: string } | null;
    created_at: string;
    updated_at: string | null;
    refunded_at: string | null;
  }[] | null;
  sections: {
    grade: string;
    name: string;
    batch: string | null;
    curriculum: string | null;
    class_timing: string | null;
    broadway_class_name: string | null;
    broadway_input_name: string | null;
  } | null;
  students: {
    full_name: string;
    dob: string | null;
    gender: Gender | null;
    pen_number: string | null;
    previous_school: string | null;
    curriculum: string | null;
    country_of_residence: string | null;
    current_address: string | null;
    permanent_address: string | null;
    father_name: string | null;
    father_phone: string | null;
    mother_name: string | null;
    mother_phone: string | null;
  } | null;
  parents: { full_name: string | null; phone: string | null; email: string | null } | null;
}

const PAGE = 1000;

// Every student placed in a section and not withdrawn — the same students
// the Sections page counts as enrolled. Throws on a database error so the
// download fails loudly instead of quietly coming back empty.
export async function fetchEnrolledStudents(): Promise<EnrolledStudentRow[]> {
  const admin = createSupabaseAdminClient();
  const raw: Raw[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("applications")
      .select(
        `id, admission_number, preferred_curriculum, documents, category, grade_applying, preferred_class_timing,
         created_at, agreement_accepted, agreement_accepted_at, agreement_signature, agreement_ip,
         assessment_results(outcome, remarks, subjects, created_at, users(full_name), assessment_slots(starts_at)),
         payments(status, amount, admission_amount, study_material_amount, includes_admission, includes_study_material,
                  razorpay_payment_id, receipt, notes, created_at, updated_at, refunded_at),
         sections(grade, name, batch, curriculum, class_timing, broadway_class_name, broadway_input_name),
         students(full_name, dob, gender, pen_number, previous_school, curriculum, country_of_residence,
                  current_address, permanent_address, father_name, father_phone, mother_name, mother_phone),
         parents(full_name, phone, email)`,
      )
      .not("section_id", "is", null)
      .is("withdrawn_at", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Couldn't load enrolled students: ${error.message}`);
    raw.push(...((data ?? []) as unknown as Raw[]));
    if (!data || data.length < PAGE) break;
  }

  // When each was enrolled: the "enrollment.completed" audit entry. (No
  // column holds it.) Falls back to the admission payment's time below.
  const enrolledLogs = await selectInChunks<{ entity_id: string; created_at: string }>(
    raw.map((r) => r.id),
    (chunk) =>
      admin
        .from("audit_logs")
        .select("entity_id, created_at")
        .eq("entity", "application")
        .eq("action", "enrollment.completed")
        .in("entity_id", chunk),
  );
  const enrolledAt = new Map<string, string>();
  for (const log of enrolledLogs) {
    const seen = enrolledAt.get(log.entity_id);
    if (!seen || log.created_at < seen) enrolledAt.set(log.entity_id, log.created_at);
  }

  const text = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  return raw.map((r) => {
    const s = r.students;
    const result = r.assessment_results;
    const payments: EnrolledPayment[] = (r.payments ?? [])
      .filter((p) => p.status === "completed")
      .map((p) => ({
        amount: p.amount,
        admissionAmount: p.admission_amount,
        studyMaterialAmount: p.study_material_amount,
        includesAdmission: p.includes_admission,
        includesStudyMaterial: p.includes_study_material,
        paidAt: p.updated_at ?? p.created_at,
        manual: Boolean(p.notes?.manual) || !p.razorpay_payment_id,
        reference: text(p.razorpay_payment_id) ?? text(p.notes?.reference),
        receipt: text(p.receipt),
        refundedAt: p.refunded_at,
      }))
      .sort((a, b) => a.paidAt.localeCompare(b.paidAt));
    const admissionPayment = payments.find((p) => p.includesAdmission);
    return {
      applicationId: r.id,
      grade: r.sections?.grade ?? "—",
      section: r.sections?.name ?? "—",
      batch: text(r.sections?.batch),
      curriculum: text(s?.curriculum) ?? text(r.sections?.curriculum) ?? text(r.preferred_curriculum),
      classTiming: text(r.sections?.class_timing),
      broadwayClass: text(r.sections?.broadway_class_name) ?? text(r.sections?.broadway_input_name),
      admissionNumber: text(r.admission_number),
      studentName: text(s?.full_name) ?? "—",
      dob: s?.dob ?? null,
      gender: s?.gender ?? null,
      penNumber: text(s?.pen_number),
      previousSchool: text(s?.previous_school),
      countryOfResidence: text(s?.country_of_residence),
      currentAddress: text(s?.current_address),
      permanentAddress: text(s?.permanent_address),
      parentName: text(r.parents?.full_name),
      parentPhone: text(r.parents?.phone),
      parentEmail: text(r.parents?.email),
      fatherName: text(s?.father_name),
      fatherPhone: text(s?.father_phone),
      motherName: text(s?.mother_name),
      motherPhone: text(s?.mother_phone),
      documents: Array.isArray(r.documents) ? r.documents : [],
      category: text(r.category),
      gradeApplying: text(r.grade_applying),
      preferredClassTiming: text(r.preferred_class_timing),
      appliedAt: r.created_at,
      enrolledAt: enrolledAt.get(r.id) ?? admissionPayment?.paidAt ?? null,
      agreement: r.agreement_accepted
        ? { signature: text(r.agreement_signature), acceptedAt: r.agreement_accepted_at, ip: text(r.agreement_ip) }
        : null,
      assessment: result
        ? {
            outcome: result.outcome,
            remarks: text(result.remarks),
            assessedAt: result.assessment_slots?.starts_at ?? result.created_at,
            teacher: text(result.users?.full_name),
            subjects: (result.subjects ?? [])
              .filter((sub) => sub?.subject)
              .map((sub) => ({
                subject: sub.subject!,
                score: sub.score ?? null,
                maxScore: sub.maxScore ?? null,
                comment: text(sub.comment),
              })),
          }
        : null,
      payments,
    };
  });
}
