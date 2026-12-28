// Domain types mirroring the database schema (supabase/migrations).
// The Supabase clients are used untyped; query results are cast to these.

import type { Temperature } from "@/lib/lead-scoring";

export type UserRole =
  | "marketing"
  | "parent"
  | "teacher"
  | "admin"
  | "class_teacher"
  | "coo";

export type AppStatus =
  | "LEAD_CREATED"
  | "FORM_SUBMITTED"
  | "ASSESSMENT_SCHEDULED"
  | "ASSESSMENT_COMPLETED"
  | "DETAILS_PENDING"
  | "AGREEMENT_SENT"
  | "PAYMENT_PENDING"
  | "PAYMENT_COMPLETED"
  | "PAYMENT_FAILED"
  | "ABANDONED"
  | "ENROLLED"
  | "NEEDS_ADMIN"
  | "REJECTED";

export type Category = "KG" | "GRADE";
export type Gender = "male" | "female" | "other";
// HOLD (0090): assessed, but not ready yet — waits at ASSESSMENT_COMPLETED
// until someone brings them back, which turns it into PASS.
export type AssessmentOutcome = "PASS" | "FAIL" | "HOLD";
// Display label only — the stored/compared value stays PASS/FAIL everywhere
// (DB column, RPC checks, template params) to avoid a migration; this is
// purely what staff and parents see. Takes a plain string (not
// AssessmentOutcome) since several call sites read `outcome` off a loosely
// typed DB row shape rather than the narrowed union.
export function outcomeLabel(outcome: string): string {
  if (outcome === "HOLD") return "On hold";
  return outcome === "PASS" ? "Eligible" : "Not Eligible";
}
export function outcomeTone(outcome: string): "success" | "warning" | "danger" {
  if (outcome === "HOLD") return "warning";
  return outcome === "PASS" ? "success" : "danger";
}
export type PaymentState =
  | "created"
  | "pending"
  | "completed"
  | "failed"
  | "abandoned"
  | "refunded";
export type NotificationChannel = "email" | "sms" | "whatsapp";
export type NotificationStatus = "queued" | "sent" | "delivered" | "read" | "failed";

export interface AppUser {
  id: string;
  role: UserRole;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  // Zoom account email used to host this teacher's assessment meetings.
  zoom_email: string | null;
  // Set when an admin removes this staff member's access (see removeStaff).
  disabled: boolean;
  // Off for an account that shouldn't get role-broadcast alerts (fanToStaff)
  // — e.g. an "admin" account that exists purely for elevated permissions,
  // held by someone whose actual working phone/email is their separate
  // marketing account. Doesn't affect messages sent to them individually
  // (like notifyLeadCreator), only broadcasts to every member of a role.
  notify_broadcasts: boolean;
  created_at: string;
  updated_at: string;
}

export interface Parent {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  created_at: string;
  updated_at: string;
}

export interface Student {
  id: string;
  parent_id: string;
  full_name: string;
  dob: string;
  gender: Gender | null;
  previous_school: string | null;
  curriculum: string | null;
  country_of_residence: string | null;
  current_address: string | null;
  permanent_address: string | null;
  father_name: string | null;
  father_phone: string | null;
  mother_name: string | null;
  mother_phone: string | null;
  pen_number: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentRef {
  category: string; // e.g. "passport", "birth_certificate"
  type: string; // MIME type
  path: string;
  name: string;
  size: number;
}

export interface Application {
  id: string;
  parent_id: string;
  student_id: string | null;
  status: AppStatus;
  category: Category | null;
  grade_applying: string | null;
  lead_student_name: string | null;
  reported_age: number | null;
  preferred_class_timing: string | null;
  preferred_curriculum: string | null;
  lead_source: string | null;
  lead_source_other: string | null;
  external_contact_id: string | null;
  lead_message: string | null;
  preferred_assessment_date: string | null;
  preferred_assessment_date_alt: string | null;
  preferred_assessment_tz: string | null;
  documents: DocumentRef[];
  consent_accepted: boolean;
  consent_at: string | null;
  agreement_accepted: boolean;
  agreement_accepted_at: string | null;
  agreement_signature: string | null;
  agreement_ip: string | null;
  section_id: string | null;
  admission_number: string | null;
  study_material_paid: boolean;
  broadway_status: "pending" | "no_mapping" | "send_failed" | "synced" | "cancelled";
  broadway_student_id: string | null;
  broadway_admission_no: string | null;
  broadway_class_id: string | null;
  broadway_class_name: string | null;
  broadway_warning: string | null;
  google_sheet_synced: boolean;
  access_token: string;
  token_expires_at: string;
  created_by: string | null;
  withdrawn_at: string | null;
  withdrawal_type: WithdrawalType | null;
  withdrawal_reason: string | null;
  withdrawn_by: string | null;
  // Held for a later academic year (0089): paid and admitted, but not in any
  // class until an admin brings them back. Layered on `status` like a
  // withdrawal; section_id is cleared while held.
  on_hold_at: string | null;
  on_hold_for_year: number | null;
  on_hold_reason: string | null;
  on_hold_by: string | null;
  on_hold_from_section_id: string | null;
  on_hold_from_grade: string | null;
  dismissed_at: string | null;
  dismissed_by: string | null;
  marketing_remarks: string | null;
  lead_score_answers: Record<string, string> | null;
  lead_score_points: number | null;
  lead_temperature: Temperature | null;
  lead_temperature_override: Temperature | null;
  lead_scored_by: string | null;
  lead_scored_at: string | null;
  next_follow_up_at: string | null;
  next_follow_up_reminder_sent: boolean;
  next_follow_up_completed_at: string | null;
  created_at: string;
  updated_at: string;
}

// A withdrawal is layered on top of whatever funnel status the application
// already reached — it never overwrites `status`, since the family DID reach
// that milestone (payment, admission, added to course) before backing out.
// Pre- vs post-admission is derived from broadway_status at the moment of
// withdrawal (added to the class roster yet, or not), not chosen by the rep,
// so there's no room to misclassify it.
export type WithdrawalType = "pre_admission" | "post_admission";
export const WITHDRAWAL_TYPE_LABEL: Record<WithdrawalType, string> = {
  pre_admission: "Pre-admission withdrawal",
  post_admission: "Post-admission withdrawal",
};

export interface Section {
  id: string;
  grade: string;
  name: string;
  batch: string | null;
  class_timing: string | null;
  // Only ever set for a KG section — every other grade's name (STAGE vs
  // STD) already disambiguates curriculum on its own. Enforced in
  // enroll_application so a KG section never auto-enrolls the wrong
  // curriculum's applicant.
  curriculum: "CBSE" | "Cambridge" | null;
  // The admin-typed name sent to Broadway as `erpClassName` (the field that
  // encodes curriculum). Separate from broadway_class_name (Broadway's own
  // returned, prettified name) since the two can differ in format and only
  // this one is safe to resend.
  broadway_input_name: string | null;
  broadway_class_id: string | null;
  broadway_class_name: string | null;
  broadway_sync_status: "pending" | "synced" | "failed";
  broadway_warning: string | null;
  broadway_error: string | null;
  capacity: number;
  filled: number;
  created_at: string;
  updated_at: string;
}

// One "Change class" request (supabase/migrations/0085_class_change.sql) —
// the other curriculum, or one class up, after an assessment.
export interface ApplicationClassChange {
  id: string;
  application_id: string;
  kind: "curriculum" | "next_class" | "other";
  from_grade: string | null;
  from_preferred_curriculum: string | null;
  from_student_curriculum: string | null;
  from_status: AppStatus;
  to_grade: string;
  to_curriculum: string | null;
  needs_assessment: boolean;
  status: "awaiting_assessment" | "applied" | "failed" | "cancelled";
  old_result: { outcome?: string; remarks?: string | null } | null;
  new_result: { outcome?: string; remarks?: string | null } | null;
  reason: string | null;
  requested_by: string | null;
  finished_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface AssessmentSlot {
  id: string;
  teacher_id: string | null;
  starts_at: string;
  ends_at: string;
  is_open: boolean;
  application_id: string | null;
  // Set when a teacher self-claims the slot from the open pool (see
  // claim_assessment_slot) — null for an admin-assigned-at-creation slot or
  // one still sitting unclaimed.
  claimed_at: string | null;
  claimed_by_teacher: boolean;
  created_at: string;
  updated_at: string;
}

export interface SubjectResult {
  subject: string;
  score: number | null;
  maxScore: number | null; // out-of value, e.g. 100, 50, 10
  comment: string | null;
  file: DocumentRef | null; // uploaded PDF / Excel for this subject
}

export interface AssessmentResult {
  id: string;
  application_id: string;
  slot_id: string | null;
  teacher_id: string | null;
  outcome: AssessmentOutcome;
  remarks: string | null;
  subjects: SubjectResult[];
  created_at: string;
  updated_at: string;
}

export interface Payment {
  id: string;
  application_id: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  razorpay_signature: string | null;
  amount: number;
  currency: string;
  status: PaymentState;
  receipt: string | null;
  notes: Record<string, unknown> | null;
  includes_admission: boolean;
  includes_study_material: boolean;
  admission_amount: number;
  study_material_amount: number;
  refunded_at: string | null;
  refund_reason: string | null;
  refunded_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationRow {
  id: string;
  application_id: string | null;
  event: string;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  body: string | null;
  payload: Record<string, unknown> | null;
  status: NotificationStatus;
  error: string | null;
  created_at: string;
}

// Human-friendly labels + badge tones for statuses.
export const STATUS_LABEL: Record<AppStatus, string> = {
  LEAD_CREATED: "Lead created",
  FORM_SUBMITTED: "Form submitted",
  ASSESSMENT_SCHEDULED: "Assessment scheduled",
  ASSESSMENT_COMPLETED: "Assessment completed",
  DETAILS_PENDING: "Awaiting full details",
  AGREEMENT_SENT: "Agreement sent",
  PAYMENT_PENDING: "Payment pending",
  PAYMENT_COMPLETED: "Payment completed",
  PAYMENT_FAILED: "Payment failed",
  ABANDONED: "Payment abandoned",
  ENROLLED: "Enrolled",
  NEEDS_ADMIN: "Needs admin",
  REJECTED: "Not eligible",
};

export const LEAD_SOURCES = [
  "instagram",
  "facebook",
  "whatsapp",
  "google",
  "google_ads",
  "meta_ads",
  "chatgpt",
  "referral",
  "other",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
  google: "Google",
  google_ads: "G-Ads",
  meta_ads: "Meta Ads",
  chatgpt: "ChatGPT",
  referral: "Referral",
  other: "Other",
};
// otherDetail is the free-text typed in when source is "other" (e.g.
// "Newspaper ad") — shown in place of the generic "Other" label wherever
// one's on file, so a source of "other" is never a dead end for the reader.
export function leadSourceLabel(source: string | null, otherDetail?: string | null): string {
  if (!source) return "—";
  if (source === "other" && otherDetail?.trim()) return otherDetail.trim();
  return (LEAD_SOURCE_LABEL as Record<string, string>)[source] ?? source;
}

export type BadgeTone = "neutral" | "info" | "warning" | "success" | "danger";

export const STATUS_TONE: Record<AppStatus, BadgeTone> = {
  LEAD_CREATED: "neutral",
  FORM_SUBMITTED: "info",
  ASSESSMENT_SCHEDULED: "info",
  ASSESSMENT_COMPLETED: "info",
  DETAILS_PENDING: "warning",
  AGREEMENT_SENT: "warning",
  PAYMENT_PENDING: "warning",
  PAYMENT_COMPLETED: "success",
  PAYMENT_FAILED: "danger",
  ABANDONED: "danger",
  ENROLLED: "success",
  NEEDS_ADMIN: "danger",
  REJECTED: "danger",
};
