import Link from "next/link";
import { Suspense } from "react";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { retryPlaceholderInstagramNames, socialFallbackName } from "@/lib/workflow";
import { requireRole } from "@/lib/auth";
import { applyUrl } from "@/lib/parent";
import { formatDateTime, cn, whatsappLink } from "@/lib/utils";
import { createLead, claimLead, dismissLead, updateLeadDetails, markWithdrawn, restoreWithdrawn, updateLeadRemarks, updateLeadScore, updateLeadFollowUp, markLeadFollowUpDone } from "./actions";
import { LeadSourceSelect } from "@/components/marketing/lead-source-select";
import { CurriculumClassFields } from "@/components/marketing/curriculum-class-fields";
import { LeadRemarksCell } from "@/components/marketing/lead-remarks-cell";
import { LeadEditCell } from "@/components/marketing/lead-edit-cell";
import { LeadScoreCell } from "@/components/marketing/lead-score-cell";
import { LeadTemperatureBadge } from "@/components/lead-temperature-badge";
import { LeadFollowUpCell } from "@/components/marketing/lead-follow-up-cell";
import { LeadFollowUpAlerts } from "@/components/marketing/lead-follow-up-alerts";
import { config } from "@/lib/config";
import { SCORE_QUESTIONS, TEMPERATURE_LABEL, type Temperature } from "@/lib/lead-scoring";
import { getClassOptions } from "@/lib/classes";
import { LiveSearchField } from "@/components/marketing/live-search-field";
import { InstagramNameWarning } from "@/components/marketing/instagram-name-warning";
import { describeFilters, parseAdmissionsFilters } from "@/lib/admissions-report";
import { StatusBadge } from "@/components/status-badge";
import { WithdrawalBadge } from "@/components/withdrawal-badge";
import { Badge } from "@/components/ui/badge";
import { academicYearLabel } from "@/lib/admission-hold";
import { SourceIcon, InstagramIcon, FacebookIcon, WhatsappIcon } from "@/components/icons/lead-source-icons";
import { CopyButton } from "@/components/copy-button";
import { PhoneField } from "@/components/apply/phone-field";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { FileDown, FileSpreadsheet } from "lucide-react";
import { REACHED_PAYMENT } from "@/lib/marketing-stats";
import { STATUS_LABEL, leadSourceLabel, type AppStatus, type WithdrawalType } from "@/lib/types";

interface Row {
  id: string;
  parent_id: string;
  status: AppStatus;
  category: string | null;
  grade_applying: string | null;
  preferred_curriculum: string | null;
  section_id: string | null;
  lead_student_name: string | null;
  lead_source: string | null;
  lead_source_other: string | null;
  external_contact_id: string | null;
  access_token: string;
  created_at: string;
  withdrawn_at: string | null;
  withdrawal_type: WithdrawalType | null;
  withdrawal_reason: string | null;
  on_hold_at: string | null;
  on_hold_for_year: number | null;
  assessment_results: { outcome: string; remarks: string | null } | null;
  payments: { status: string; refunded_at: string | null; refund_reason: string | null }[] | null;
  parents: { full_name: string; phone: string | null; email: string | null } | null;
  students: { full_name: string } | null;
  marketing_remarks: string | null;
  lead_score_answers: Record<string, string> | null;
  lead_score_points: number | null;
  lead_temperature: Temperature | null;
  lead_temperature_override: Temperature | null;
  next_follow_up_at: string | null;
  next_follow_up_completed_at: string | null;
}

interface UnclaimedRow {
  id: string;
  parent_id: string;
  external_contact_id: string | null;
  lead_source: string | null;
  lead_source_other: string | null;
  lead_message: string | null;
  created_at: string;
  parents: { full_name: string } | null;
  // Last reply staff typed straight into the Instagram app (not this app) —
  // means the enquiry is already being handled somewhere else.
  lastAppReply?: string | null;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 86_400_000);
}

export default async function MarketingPage({
  searchParams,
}: {
  searchParams: Promise<{
    created?: string;
    error?: string;
    duplicate?: string;
    status?: string;
    from?: string;
    to?: string;
    claimed?: string;
    dismissed?: string;
    updated?: string;
    view?: string;
    q?: string;
  }>;
}) {
  const { created, error, duplicate, status, from, to, claimed, dismissed, updated, view, q } = await searchParams;
  let duplicateInfo: {
    input: {
      parent_name: string;
      phone: string;
      email: string;
      student_name?: string;
      lead_source: string;
      lead_source_other?: string;
      preferred_curriculum?: string;
      grade_applying?: string;
    };
    matches: {
      id: string;
      status: string;
      createdAt: string;
      parentName: string;
      phone: string | null;
      studentName: string | null;
      grade: string | null;
      matchedOn: "contact" | "student_name";
    }[];
  } | null = null;
  if (duplicate) {
    try {
      duplicateInfo = JSON.parse(duplicate);
    } catch {
      duplicateInfo = null;
    }
  }
  const hasFilters = Boolean(status || from || to || q);
  const classOptions = await getClassOptions();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Leads &amp; Applications</h1>
        <p className="text-muted-foreground">
          Enter a parent lead to generate a secure admission link, then track status.
        </p>
      </div>

      {created && (
        <Alert variant="success" className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span>
            Lead created. Admission link:{" "}
            <span className="font-mono text-xs break-all">{applyUrl(created)}</span>
          </span>
          <CopyButton value={applyUrl(created)} />
        </Alert>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {claimed && <Alert variant="success">Enquiry claimed — it&apos;s now in your leads below.</Alert>}
      {updated && <Alert variant="success">Lead details updated.</Alert>}
      {dismissed && (
        <Alert variant="success">
          Enquiry dismissed. If this parent sends a new message, it&apos;ll come back to the pool automatically.
        </Alert>
      )}

      {duplicateInfo && (
        <Alert variant="warning" className="space-y-3">
          <div>
            <p className="font-semibold">Possible duplicate enquiry</p>
            <p className="text-sm text-muted-foreground">
              We found existing lead(s) matching this phone/email or student name. If this is genuinely
              the same family enquiring again, open the existing lead below instead. If it&apos;s a
              different family (e.g. the other parent enquiring separately), you can still create it.
            </p>
          </div>
          <ul className="space-y-1.5 text-sm">
            {duplicateInfo.matches.map((m) => (
              <li key={m.id} className="rounded-md border border-border bg-muted/40 px-3 py-2">
                <span className="font-medium">{m.parentName}</span>
                {m.phone && <span className="text-muted-foreground"> · {m.phone}</span>}
                {m.studentName && <span className="text-muted-foreground"> · student: {m.studentName}</span>}
                {m.grade && <span className="text-muted-foreground"> · {m.grade}</span>}
                <span className="text-muted-foreground"> · {STATUS_LABEL[m.status as AppStatus] ?? m.status}</span>
                <span className="text-muted-foreground"> · {formatDateTime(m.createdAt)}</span>
                <span className="ml-1 text-xs text-muted-foreground">
                  (matched by {m.matchedOn === "contact" ? "phone/email" : "student name"})
                </span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <form action={createLead}>
              <input type="hidden" name="parent_name" value={duplicateInfo.input.parent_name} />
              <input type="hidden" name="phone" value={duplicateInfo.input.phone} />
              <input type="hidden" name="email" value={duplicateInfo.input.email} />
              <input type="hidden" name="student_name" value={duplicateInfo.input.student_name ?? ""} />
              <input type="hidden" name="lead_source" value={duplicateInfo.input.lead_source} />
              <input type="hidden" name="lead_source_other" value={duplicateInfo.input.lead_source_other ?? ""} />
              <input type="hidden" name="preferred_curriculum" value={duplicateInfo.input.preferred_curriculum ?? ""} />
              <input type="hidden" name="grade_applying" value={duplicateInfo.input.grade_applying ?? ""} />
              <input type="hidden" name="confirm_duplicate" value="on" />
              <SubmitButton pendingText="Creating…" variant="outline">
                It&apos;s a different family — create anyway
              </SubmitButton>
            </form>
            <Link href="/marketing" className={buttonVariants({ variant: "ghost" })}>
              Cancel
            </Link>
          </div>
        </Alert>
      )}

      <Suspense fallback={null}>
        <FollowUpAlertsSection />
      </Suspense>

      <Suspense fallback={null}>
        <UnclaimedLeadsSection />
      </Suspense>

      <Card>
        <CardHeader>
          <CardTitle>New lead</CardTitle>
          <CardDescription>
            The admission link is sent to the parent via WhatsApp, SMS and email (N-1).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={createLead} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="parent_name">Parent&apos;s name *</Label>
              <Input id="parent_name" name="parent_name" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone number *</Label>
              <PhoneField id="phone" name="phone" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" name="email" type="email" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="student_name">Student&apos;s name (optional)</Label>
              <Input id="student_name" name="student_name" />
            </div>
            <CurriculumClassFields classOptions={classOptions} />
            <div className="space-y-1.5">
              <Label htmlFor="lead_source">Source of enquiry *</Label>
              <LeadSourceSelect name="lead_source" />
            </div>
            <div className="sm:col-span-2">
              <details className="rounded-md border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium text-primary">
                  Score this lead now (optional)
                </summary>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Only fill in what you already know from the call — anything left blank counts as 0
                  for now, and you can score or update it any time from the leads list below.
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {SCORE_QUESTIONS.map((q) => (
                    <div key={q.id} className="space-y-1.5">
                      <Label htmlFor={`answer_${q.id}`} className="text-xs">
                        {q.label}
                      </Label>
                      <Select id={`answer_${q.id}`} name={`answer_${q.id}`} defaultValue="" className="h-9 text-sm">
                        <option value="">Not asked yet</option>
                        {q.options.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label} ({o.points})
                          </option>
                        ))}
                      </Select>
                    </div>
                  ))}
                </div>
              </details>
            </div>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Creating…">Create lead &amp; send link</SubmitButton>
            </div>
          </form>
        </CardContent>
      </Card>

      <Suspense fallback={<LeadsTableSkeleton />}>
        <LeadsTableSection status={status} from={from} to={to} view={view} q={q} hasFilters={hasFilters} />
      </Suspense>
    </div>
  );
}

function LeadsTableSkeleton() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Leads</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-10 w-full animate-pulse rounded bg-muted" />
        ))}
      </CardContent>
    </Card>
  );
}

// Popup (bell icon, chime, dismissible) for any of THIS staff member's own
// leads whose follow-up date has arrived — admin/coo included, but only for
// leads they personally created, same targeting as the WhatsApp reminder
// (notifyFollowUpDue). Deliberately independent of
// next_follow_up_reminder_sent (that flag is the cron's own claim lock, not
// a "has this been shown in-app" flag) — LiveAlerts' own per-browser
// localStorage dedupe is what stops this from re-popping every page load.
async function FollowUpAlertsSection() {
  const { profile } = await requireRole(["marketing", "admin", "coo"]);
  const admin = createSupabaseAdminClient();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: config.school.timezone }).format(new Date());

  const { data } = await admin
    .from("applications")
    .select(
      "id, lead_student_name, grade_applying, next_follow_up_at, marketing_remarks, students(full_name), parents(full_name, phone)",
    )
    .eq("created_by", profile.id)
    .not("next_follow_up_at", "is", null)
    .is("next_follow_up_completed_at", null)
    .lte("next_follow_up_at", today);

  const initialAlerts = (
    (data ?? []) as unknown as {
      id: string;
      lead_student_name: string | null;
      grade_applying: string | null;
      next_follow_up_at: string;
      marketing_remarks: string | null;
      students: { full_name: string } | null;
      parents: { full_name: string; phone: string } | null;
    }[]
  ).map((r) => ({
    // Keyed by date, not just application id — re-picking a new date must
    // re-pop this too, same as it re-arms the WhatsApp reminder, so this
    // can't go permanently silent on a lead that keeps getting followed up.
    id: `follow-up-${r.id}-${r.next_follow_up_at}`,
    studentName: r.students?.full_name ?? r.lead_student_name ?? "a lead",
    parentName: r.parents?.full_name ?? null,
    parentPhone: r.parents?.phone ?? null,
    grade: r.grade_applying,
    remarks: r.marketing_remarks,
    followUpAt: r.next_follow_up_at,
  }));

  return <LeadFollowUpAlerts staffId={profile.id} initialAlerts={initialAlerts} />;
}

// DM leads that came in while Instagram wasn't saying who sent them
// (typically an expired INSTAGRAM_TOKEN) still say "Instagram enquiry". Ask
// again; once the token works, the real name is saved and shown in place.
// Returns Instagram's error if it refused, for InstagramNameWarning.
async function fillInstagramPlaceholderNames(
  rows: {
    id: string;
    parent_id: string;
    lead_source: string | null;
    external_contact_id: string | null;
    parents: { full_name: string } | null;
  }[],
) {
  const unnamed = rows.filter(
    (r) => r.lead_source === "instagram" && r.external_contact_id && r.parents?.full_name === socialFallbackName("instagram"),
  );
  if (unnamed.length === 0) return null;
  const { names, error } = await retryPlaceholderInstagramNames(
    unnamed.map((r) => ({ applicationId: r.id, parentId: r.parent_id, igsid: r.external_contact_id! })),
  );
  for (const r of rows) {
    const found = names.get(r.id);
    if (found && r.parents) r.parents.full_name = found;
  }
  return error;
}

async function UnclaimedLeadsSection() {
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("applications")
    .select("id, parent_id, external_contact_id, lead_source, lead_source_other, lead_message, created_at, parents(full_name)")
    .is("created_by", null)
    .is("dismissed_at", null)
    .order("created_at", { ascending: true });
  const rows = (data ?? []) as unknown as UnclaimedRow[];
  if (rows.length === 0) return null;

  const nameLookupError = await fillInstagramPlaceholderNames(rows);

  // Staff replies typed straight into the native app (Instagram or
  // Facebook) arrive as outbound messages with no sender in this app —
  // surface the latest per enquiry. Querying both tables for every id is
  // harmless: an id from the other platform simply matches nothing.
  const appIds = rows.map((r) => r.id);
  const [{ data: igReplies }, { data: fbReplies }] = await Promise.all([
    admin
      .from("instagram_messages")
      .select("application_id, message_text, created_at")
      .in("application_id", appIds)
      .eq("direction", "outbound")
      .is("sent_by", null)
      .order("created_at", { ascending: true }),
    admin
      .from("facebook_messages")
      .select("application_id, message_text, created_at")
      .in("application_id", appIds)
      .eq("direction", "outbound")
      .is("sent_by", null)
      .order("created_at", { ascending: true }),
  ]);
  const lastReplyByApp = new Map<string, string>();
  for (const m of [...(igReplies ?? []), ...(fbReplies ?? [])]) lastReplyByApp.set(m.application_id, m.message_text);
  for (const r of rows) r.lastAppReply = lastReplyByApp.get(r.id) ?? null;

  return (
    <Card className="border-primary/30">
      <CardHeader>
        <CardTitle>Unclaimed enquiries ({rows.length})</CardTitle>
        <CardDescription>
          Captured automatically from social media DMs — first to claim it owns it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <InstagramNameWarning error={nameLookupError} />
        {rows.map((r) => (
          <div
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5"
          >
            <div>
              <div className="font-medium">{r.parents?.full_name ?? "—"}</div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SourceIcon source={r.lead_source ?? "other"} className="size-3.5 shrink-0" />
                {leadSourceLabel(r.lead_source, r.lead_source_other)} · {formatDateTime(r.created_at)}
              </div>
              {r.lead_message && (
                <div className="mt-1 max-w-md text-sm italic text-foreground/80">
                  &quot;{r.lead_message}&quot;
                </div>
              )}
              {r.lastAppReply && (
                <div className="mt-2 max-w-md space-y-1">
                  <Badge tone="warning">
                    Already replied on {leadSourceLabel(r.lead_source, r.lead_source_other)}
                  </Badge>
                  <div className="text-xs text-muted-foreground">
                    Last reply: &quot;{r.lastAppReply}&quot;
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <form action={dismissLead}>
                <input type="hidden" name="application_id" value={r.id} />
                <SubmitButton size="sm" variant="ghost" pendingText="…">
                  Dismiss
                </SubmitButton>
              </form>
              <form action={claimLead}>
                <input type="hidden" name="application_id" value={r.id} />
                <SubmitButton size="sm" pendingText="Claiming…">
                  Claim
                </SubmitButton>
              </form>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

const TEMPERATURE_TONE: Record<Temperature, string> = {
  HOT: "text-destructive",
  WARM: "text-amber-600",
  COLD: "text-primary",
};

// Quick read on lead quality across the current list — total plus a count
// per temperature bucket. A lead that's never been scored counts toward the
// total but not toward any bucket, same as the mockup's "All open" tile.
function LeadTemperatureSummary({ rows }: { rows: Row[] }) {
  const counts = rows.reduce<Record<Temperature, number>>(
    (acc, r) => {
      const effective = r.lead_temperature_override ?? r.lead_temperature;
      if (effective) acc[effective] += 1;
      return acc;
    },
    { HOT: 0, WARM: 0, COLD: 0 },
  );
  const tiles: { label: string; value: number; className?: string }[] = [
    { label: "All open", value: rows.length },
    { label: TEMPERATURE_LABEL.HOT, value: counts.HOT, className: TEMPERATURE_TONE.HOT },
    { label: TEMPERATURE_LABEL.WARM, value: counts.WARM, className: TEMPERATURE_TONE.WARM },
    { label: TEMPERATURE_LABEL.COLD, value: counts.COLD, className: TEMPERATURE_TONE.COLD },
  ];
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-lg border border-border px-4 py-3">
          <div className={cn("font-display text-2xl font-semibold tabular-nums", t.className)}>{t.value}</div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground">{t.label}</div>
        </div>
      ))}
    </div>
  );
}

async function LeadsTableSection({
  status,
  from,
  to,
  view,
  q,
  hasFilters,
}: {
  status?: string;
  from?: string;
  to?: string;
  view?: string;
  q?: string;
  hasFilters: boolean;
}) {
  const { profile } = await requireRole(["marketing", "admin", "coo"]);
  // Marketing only sees leads they created themselves; admin sees everything.
  const scopedToOwn = profile.role === "marketing";
  const admin = createSupabaseAdminClient();
  const classOptions = await getClassOptions();

  let query = admin
    .from("applications")
    .select(
      "id, parent_id, status, category, grade_applying, preferred_curriculum, section_id, lead_student_name, lead_source, lead_source_other, external_contact_id, access_token, created_at, withdrawn_at, withdrawal_type, withdrawal_reason, on_hold_at, on_hold_for_year, marketing_remarks, lead_score_answers, lead_score_points, lead_temperature, lead_temperature_override, next_follow_up_at, next_follow_up_completed_at, payments(status, refunded_at, refund_reason), parents(full_name, phone, email), students(full_name), assessment_results(outcome, remarks)",
    )
    .order("created_at", { ascending: false })
    .limit(100);
  if (scopedToOwn) query = query.eq("created_by", profile.id);
  if (status) query = query.eq("status", status);
  if (from) query = query.gte("created_at", `${from}T00:00:00`);
  if (to) query = query.lte("created_at", `${to}T23:59:59`);

  const { data } = await query;
  const fetchedRows = (data ?? []) as unknown as Row[];
  // Before the search below, so searching by the real name finds it.
  const nameLookupError = await fillInstagramPlaceholderNames(fetchedRows);

  // Free-text search across parent name, student name and phone — applied
  // in-memory since the fetch above is already capped at 100 rows and
  // spread across joined parent/student tables Supabase can't ilike() in
  // one query without a view. Phone compares on digits only, so "99952"
  // matches "+91 99952 24466" regardless of formatting.
  const needle = q?.trim().toLowerCase() ?? "";
  const needleDigits = needle.replace(/\D/g, "");
  const allRows = needle
    ? fetchedRows.filter((r) => {
        const parentName = r.parents?.full_name?.toLowerCase() ?? "";
        const studentName = (r.students?.full_name ?? r.lead_student_name ?? "").toLowerCase();
        const phoneDigits = (r.parents?.phone ?? "").replace(/\D/g, "");
        return (
          parentName.includes(needle) ||
          studentName.includes(needle) ||
          (needleDigits.length > 0 && phoneDigits.includes(needleDigits))
        );
      })
    : fetchedRows;

  // Chat activity, per lead — lets the list show at a glance whether a
  // conversation has started and who sent the last message, instead of
  // having to open each one's Chat page to check. Only leads with a social
  // DM contact id can ever have rows in these tables.
  const chatAppIds = allRows.filter((r) => r.external_contact_id).map((r) => r.id);
  const lastMessageByApp = new Map<string, { direction: "inbound" | "outbound"; created_at: string }>();
  if (chatAppIds.length > 0) {
    const [{ data: igMsgs }, { data: fbMsgs }] = await Promise.all([
      admin
        .from("instagram_messages")
        .select("application_id, direction, created_at")
        .in("application_id", chatAppIds)
        .order("created_at", { ascending: true }),
      admin
        .from("facebook_messages")
        .select("application_id, direction, created_at")
        .in("application_id", chatAppIds)
        .order("created_at", { ascending: true }),
    ]);
    for (const m of [...(igMsgs ?? []), ...(fbMsgs ?? [])]) {
      lastMessageByApp.set(m.application_id, { direction: m.direction, created_at: m.created_at });
    }
  }

  // Assigned assessment teacher, per lead — so marketing can see who's
  // handling a booked assessment without opening each one individually.
  const teacherByApp = new Map<string, string>();
  if (allRows.length > 0) {
    const { data: slotRows } = await admin
      .from("assessment_slots")
      .select("application_id, teacher_id, users(full_name, email, phone)")
      .in(
        "application_id",
        allRows.map((r) => r.id),
      )
      .not("teacher_id", "is", null);
    for (const s of (slotRows ?? []) as unknown as {
      application_id: string;
      users: { full_name: string | null; email: string | null; phone: string | null } | null;
    }[]) {
      const name = s.users?.full_name ?? s.users?.email;
      if (name) teacherByApp.set(s.application_id, s.users?.phone ? `${name} (${s.users.phone})` : name);
    }
  }

  // Instagram/Facebook DMs land here without a phone number yet — they need
  // the rep to fill it in before they look/behave like a normal lead. Mixed
  // into the same list as everyone else, the marketing team kept confusing
  // them for incomplete/broken leads, so they get their own tab instead.
  const isDmNeedsContact = (r: Row) =>
    !r.parents?.phone && (r.lead_source === "instagram" || r.lead_source === "facebook");
  const dmRows = allRows.filter(isDmNeedsContact);
  const mainRows = allRows.filter((r) => !isDmNeedsContact(r));
  const showingDm = view === "dm";
  const rows = showingDm ? dmRows : mainRows;

  // Quick date-range presets — each preserves the current status/view/search filter.
  const presetHref = (f: string, t: string) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (showingDm) params.set("view", "dm");
    if (q) params.set("q", q);
    params.set("from", f);
    params.set("to", t);
    return `/marketing?${params.toString()}#leads`;
  };
  const tabHref = (dm: boolean) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (q) params.set("q", q);
    if (dm) params.set("view", "dm");
    const qs = params.toString();
    return `/marketing${qs ? `?${qs}` : ""}#leads`;
  };
  // "Clear" resets status/date/search but stays on the current tab.
  const clearHref = showingDm ? "/marketing?view=dm#leads" : "/marketing#leads";
  const today = isoDate(new Date());
  const presets = [
    { label: "Today", href: presetHref(today, today) },
    { label: "Last 7 days", href: presetHref(isoDate(daysAgo(6)), today) },
    { label: "Last 30 days", href: presetHref(isoDate(daysAgo(29)), today) },
    {
      label: "This month",
      href: presetHref(isoDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), today),
    },
  ];
  const exportQuery = new URLSearchParams(
    Object.entries({ status, from, to }).filter(([, v]) => v) as [string, string][],
  ).toString();
  const filterSummary = describeFilters(parseAdmissionsFilters({ status, from, to }));

  return (
    <Card id="leads">
      <CardHeader>
        <CardTitle>
          {showingDm ? "Instagram/Facebook — needs contact info" : scopedToOwn ? "Your leads" : "All leads"} (
          {rows.length})
        </CardTitle>
      </CardHeader>
      <CardContent>
        <InstagramNameWarning error={nameLookupError} />
        <div className="mb-4 flex flex-wrap gap-2">
          <Link
            href={tabHref(false)}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
              !showingDm
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-secondary-foreground hover:bg-secondary/70",
            )}
          >
            All leads ({mainRows.length})
          </Link>
          <Link
            href={tabHref(true)}
            className={cn(
              "flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-white transition-opacity",
              showingDm ? "opacity-100 ring-2 ring-offset-2 ring-offset-background ring-foreground/30" : "opacity-70 hover:opacity-90",
            )}
            style={{
              background:
                "linear-gradient(90deg, #1877F2 0%, #405DE6 20%, #833AB4 45%, #C13584 65%, #E1306C 80%, #FD8D32 100%)",
            }}
          >
            <InstagramIcon className="size-3.5 shrink-0" />
            <FacebookIcon className="size-3.5 shrink-0" />
            Instagram/Facebook — needs contact info ({dmRows.length})
          </Link>
        </div>
        {!showingDm && <LeadTemperatureSummary rows={mainRows} />}
        <div className="mb-4 space-y-3 border-b border-border pb-4">
          <form action="/marketing#leads" method="get" className="flex flex-wrap items-end gap-3">
            {showingDm && <input type="hidden" name="view" value="dm" />}
            <div className="space-y-1.5">
              <Label htmlFor="q">Search</Label>
              <LiveSearchField defaultValue={q ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="status">Status</Label>
              <Select id="status" name="status" defaultValue={status ?? ""} className="w-48">
                <option value="">All statuses</option>
                {(Object.keys(STATUS_LABEL) as AppStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="from">Created from</Label>
              <Input id="from" name="from" type="date" defaultValue={from ?? ""} className="w-40" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to">Created to</Label>
              <Input id="to" name="to" type="date" defaultValue={to ?? ""} className="w-40" />
            </div>
            <Button type="submit" variant="outline">
              Filter
            </Button>
            {hasFilters && (
              <Link href={clearHref} className={buttonVariants({ variant: "ghost" })}>
                Clear
              </Link>
            )}
          </form>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Quick range:</span>
            {presets.map((p) => (
              <Link
                key={p.label}
                href={p.href}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {p.label}
              </Link>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <p className="text-xs text-muted-foreground">
              Export: <span className="font-medium text-foreground">{filterSummary}</span>
            </p>
            <div className="flex items-center gap-2">
              <a
                href={`/api/marketing/export/pdf${exportQuery ? `?${exportQuery}` : ""}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <FileDown className="size-4" />
                Export PDF
              </a>
              <a
                href={`/api/marketing/export/excel${exportQuery ? `?${exportQuery}` : ""}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <FileSpreadsheet className="size-4" />
                Export Excel
              </a>
            </div>
          </div>
        </div>

        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {hasFilters
              ? "No leads match this filter."
              : showingDm
                ? "No Instagram/Facebook leads waiting on contact info."
                : "No leads yet."}
          </p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Parent</TH>
                <TH>Student</TH>
                <TH>Category</TH>
                <TH>Source</TH>
                <TH>Grade</TH>
                <TH>Teacher</TH>
                <TH>Status</TH>
                <TH>Lead score</TH>
                <TH>Withdrawal</TH>
                <TH>Remarks</TH>
                <TH className="whitespace-nowrap">Follow-up</TH>
                <TH>Created</TH>
                <TH>Link</TH>
                <TH></TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <div className="flex items-center gap-1.5 font-medium">
                      {r.parents?.full_name ?? "—"}
                      {lastMessageByApp.get(r.id)?.direction === "inbound" ? (
                        <span className="flex items-center gap-1 text-xs font-medium text-red-600">
                          <span className="size-2 shrink-0 rounded-full bg-red-500" />
                          Awaiting reply
                        </span>
                      ) : (
                        lastMessageByApp.get(r.id)?.direction === "outbound" && (
                          <span className="flex items-center gap-1 text-xs font-medium text-emerald-600">
                            <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                            Replied
                          </span>
                        )
                      )}
                    </div>
                    {r.parents?.phone && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        {r.parents.phone}
                        <a
                          href={whatsappLink(r.parents.phone)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Message ${r.parents.full_name ?? "parent"} on WhatsApp`}
                          aria-label={`Message ${r.parents.full_name ?? "parent"} on WhatsApp`}
                          className="shrink-0 rounded-full p-0.5 hover:bg-muted"
                        >
                          <WhatsappIcon className="size-4.5" />
                        </a>
                      </div>
                    )}
                    <LeadEditCell
                      action={updateLeadDetails}
                      applicationId={r.id}
                      parentName={r.parents?.full_name ?? ""}
                      phone={r.parents?.phone ?? null}
                      email={r.parents?.email ?? null}
                      studentName={r.students?.full_name ?? r.lead_student_name ?? null}
                      curriculum={r.preferred_curriculum}
                      grade={r.grade_applying}
                      classOptions={classOptions}
                      canEditClass={!r.section_id && (r.status === "LEAD_CREATED" || r.status === "FORM_SUBMITTED")}
                    />
                  </TD>
                  <TD>
                    <div className="flex items-center gap-1.5">
                      <span>{r.students?.full_name ?? r.lead_student_name ?? "—"}</span>
                      <LeadTemperatureBadge
                        temperature={r.lead_temperature}
                        override={r.lead_temperature_override}
                      />
                    </div>
                  </TD>
                  <TD>{r.category ?? "—"}</TD>
                  <TD>{leadSourceLabel(r.lead_source, r.lead_source_other)}</TD>
                  <TD>{r.grade_applying ?? "—"}</TD>
                  <TD>{teacherByApp.get(r.id) ?? "—"}</TD>
                  <TD>
                    <div className="space-y-1">
                      <StatusBadge status={r.status} />
                      {r.assessment_results?.outcome === "HOLD" && (
                        <Badge tone="warning" className="block w-fit" title={r.assessment_results.remarks ?? undefined}>
                          On hold
                        </Badge>
                      )}
                      {r.on_hold_at && r.on_hold_for_year && (
                        <Badge tone="warning" className="block w-fit">
                          On hold for {academicYearLabel(r.on_hold_for_year)}
                        </Badge>
                      )}
                      {(() => {
                        const refunded = r.payments?.find((p) => p.status === "refunded");
                        return refunded ? (
                          <Badge tone="warning" className="block w-fit" title={refunded.refund_reason ?? undefined}>
                            Refunded
                          </Badge>
                        ) : null;
                      })()}
                    </div>
                  </TD>
                  <TD>
                    <LeadScoreCell
                      action={updateLeadScore}
                      applicationId={r.id}
                      points={r.lead_score_points}
                      temperature={r.lead_temperature}
                      override={r.lead_temperature_override}
                      answers={r.lead_score_answers}
                    />
                  </TD>
                  <TD className="min-w-[180px]">
                    {r.withdrawn_at && r.withdrawal_type ? (
                      <div className="space-y-1">
                        <WithdrawalBadge type={r.withdrawal_type} reason={r.withdrawal_reason} />
                        {profile.role !== "marketing" && (
                          <form action={restoreWithdrawn}>
                            <input type="hidden" name="application_id" value={r.id} />
                            <button type="submit" className="block text-xs text-muted-foreground underline-offset-2 hover:underline">
                              Restore
                            </button>
                          </form>
                        )}
                      </div>
                    ) : REACHED_PAYMENT.has(r.status) ? (
                      <details className="group">
                        <summary className="cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline">
                          Mark as withdrawn
                        </summary>
                        <form action={markWithdrawn} className="mt-1.5 space-y-1.5">
                          <input type="hidden" name="application_id" value={r.id} />
                          <Textarea
                            name="reason"
                            required
                            placeholder="Why are they backing out?"
                            className="h-16 w-56 text-xs"
                          />
                          <SubmitButton size="sm" variant="outline" pendingText="…">
                            Confirm withdrawal
                          </SubmitButton>
                        </form>
                      </details>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TD>
                  <TD>
                    <LeadRemarksCell
                      action={updateLeadRemarks}
                      applicationId={r.id}
                      initialRemarks={r.marketing_remarks}
                    />
                  </TD>
                  <TD>
                    <LeadFollowUpCell
                      action={updateLeadFollowUp}
                      markDoneAction={markLeadFollowUpDone}
                      applicationId={r.id}
                      nextFollowUpAt={r.next_follow_up_at}
                      completedAt={r.next_follow_up_completed_at}
                    />
                  </TD>
                  <TD className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(r.created_at)}
                  </TD>
                  <TD>
                    <CopyButton value={applyUrl(r.access_token)} variant="ghost" />
                  </TD>
                  <TD>
                    {r.external_contact_id && (
                      <div className="space-y-1">
                        <Link href={`/marketing/leads/${r.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                          Chat
                        </Link>
                        {(() => {
                          const last = lastMessageByApp.get(r.id);
                          if (!last) {
                            return <p className="text-xs text-muted-foreground">No messages yet</p>;
                          }
                          return (
                            <div
                              className={cn(
                                "max-w-[140px] rounded-md px-2 py-1 text-[11px] font-medium leading-snug",
                                last.direction === "inbound"
                                  ? "bg-amber-50 text-amber-700"
                                  : "bg-emerald-50 text-emerald-700",
                              )}
                            >
                              {last.direction === "inbound" ? "Awaiting reply" : "Replied"}
                              <br />
                              {formatDateTime(last.created_at)}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
