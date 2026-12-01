import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { DocumentRef, Gender } from "@/lib/types";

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
}

interface Raw {
  id: string;
  admission_number: string | null;
  preferred_curriculum: string | null;
  documents: DocumentRef[] | null;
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
        `id, admission_number, preferred_curriculum, documents,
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

  return raw.map((r) => {
    const s = r.students;
    const text = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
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
    };
  });
}
