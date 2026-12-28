import Link from "next/link";
import { Suspense } from "react";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatDateTime, cn } from "@/lib/utils";
import { resolveSeat } from "./actions";
import { getClassOptions } from "@/lib/classes";
import { needsAssessment } from "@/lib/assessment";
import {
  describeFilters,
  fetchAdmissionsReportRows,
  parseAdmissionsFilters,
  type AdmissionsReportFilters,
} from "@/lib/admissions-report";
import { StatusBadge } from "@/components/status-badge";
import { AdmissionsCharts } from "@/components/admin/admissions-charts";
import { SlotRequestAlert } from "@/components/admin/slot-request-alert";
import { LiveSearchField } from "@/components/marketing/live-search-field";
import { InstagramNameWarning } from "@/components/marketing/instagram-name-warning";
import { retryPlaceholderInstagramNames, socialFallbackName } from "@/lib/workflow";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { FileDown, FileSpreadsheet } from "lucide-react";
import { STATUS_LABEL, leadSourceLabel, type AppStatus, type WithdrawalType } from "@/lib/types";
import { WithdrawalBadge } from "@/components/withdrawal-badge";
import { Badge } from "@/components/ui/badge";
import { academicYearLabel } from "@/lib/admission-hold";
import { LeadTemperatureBadge } from "@/components/lead-temperature-badge";
import type { Temperature } from "@/lib/lead-scoring";

interface Row {
  id: string;
  status: AppStatus;
  category: string | null;
  grade_applying: string | null;
  admission_number: string | null;
  lead_source: string | null;
  lead_source_other: string | null;
  created_at: string;
  parents: { full_name: string } | null;
  students: { full_name: string } | null;
  sections: { grade: string; name: string } | null;
  withdrawn_at: string | null;
  withdrawal_type: WithdrawalType | null;
  withdrawal_reason: string | null;
  on_hold_for_year: number | null;
  assessment_hold: boolean;
  lead_temperature: Temperature | null;
  lead_temperature_override: Temperature | null;
}

// The heading needs no data and used to be the LCP element blocked behind
// ~3s of queries below it — moving the slow sections into their own
// Suspense boundaries lets this (and the rest of the static shell) paint
// immediately, independent of how long those queries take.
export default async function AdminOverview({
  searchParams,
}: {
  searchParams: Promise<{
    ok?: string;
    error?: string;
    status?: string;
    category?: string;
    grade?: string;
    from?: string;
    to?: string;
    q?: string;
  }>;
}) {
  const sp = await searchParams;
  const { ok, error, q } = sp;
  const filters = parseAdmissionsFilters(sp);
  const hasFilters = Object.values(filters).some(Boolean) || Boolean(q);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Admissions overview</h1>
        <p className="text-muted-foreground">Monitor applications, payments and seat allocation.</p>
      </div>

      {ok && <Alert variant="success">{ok}</Alert>}
      {error && <Alert variant="error">{error}</Alert>}

      <Suspense fallback={<OverviewStatsSkeleton />}>
        <OverviewStatsSection />
      </Suspense>

      <Suspense fallback={<ApplicationsTableSkeleton />}>
        <ApplicationsTableSection filters={filters} q={q} hasFilters={hasFilters} />
      </Suspense>
    </div>
  );
}

function OverviewStatsSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i}>
            <CardContent className="space-y-2 pt-6">
              <div className="h-9 w-14 animate-pulse rounded bg-muted" />
              <div className="h-4 w-28 animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardContent className="pt-6">
          <div className="h-64 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    </div>
  );
}

function ApplicationsTableSkeleton() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Applications</CardTitle>
        <CardDescription>Filter the list and export it as a branded PDF or Excel report.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-10 w-full animate-pulse rounded bg-muted" />
        ))}
      </CardContent>
    </Card>
  );
}

interface NeedsAdminRow {
  id: string;
  grade_applying: string | null;
  category: string | null;
  parents: { full_name: string } | null;
  students: { full_name: string } | null;
}

// Stat cards, the funnel/trend charts, and the manual-seat-allocation queue
// — all for the whole account, independent of whatever filter is applied to
// the Applications table below (otherwise filtering to e.g. "Enrolled" would
// make "Needs admin" silently show a stale/wrong count).
async function OverviewStatsSection() {
  const admin = createSupabaseAdminClient();
  // The cards are exact database counts, not a count of some fetched list:
  // they used to count the newest 300 applications only, so the total stuck
  // at 300 and older enrolled/awaiting ones dropped out of the other cards.
  // Everything runs in parallel, so the page still waits for about one
  // round-trip — cross-region latency to the database makes every extra
  // sequential round-trip here add directly to page-load time.
  const applications = () => admin.from("applications").select("id", { count: "exact", head: true });
  const [overview, total, enrolled, awaitingPayment, needsAdminRes, formSubmitted] = await Promise.all([
    // Only the chart rows are used from here (p_limit 0 skips the list).
    // They come oldest first, so the cap must stay above the number of
    // applications or the newest would drop out of the charts.
    admin.rpc("admin_overview_data", { p_limit: 0, p_chart_limit: 20000 }),
    applications(),
    applications().eq("status", "ENROLLED").is("withdrawn_at", null),
    applications().in("status", ["AGREEMENT_SENT", "PAYMENT_PENDING"]),
    admin
      .from("applications")
      .select("id, grade_applying, category, parents(full_name), students(full_name)", { count: "exact" })
      .eq("status", "NEEDS_ADMIN")
      .order("created_at", { ascending: false }),
    // Same count as /api/admin/pending-requests, which the alert polls.
    admin.from("applications").select("grade_applying").eq("status", "FORM_SUBMITTED"),
  ]);
  const result = overview.data as {
    chart_rows: { status: AppStatus; created_at: string; withdrawn_at: string | null; withdrawal_type: WithdrawalType | null }[];
  } | null;
  const chartRows = result?.chart_rows ?? [];

  // A failed count shows "—" rather than a wrong 0.
  const exact = (r: { count: number | null; error: unknown }) => (r.error ? null : r.count ?? 0);
  const stats = [
    { label: "Total applications", value: exact(total) },
    { label: "Enrolled", value: exact(enrolled) },
    { label: "Awaiting payment", value: exact(awaitingPayment) },
    { label: "Needs admin", value: exact(needsAdminRes) },
  ];
  const needsAdmin = (needsAdminRes.data ?? []) as unknown as NeedsAdminRow[];
  const pendingRequests = (formSubmitted.data ?? []).filter((r) => needsAssessment(r.grade_applying ?? "")).length;

  return (
    <>
      <SlotRequestAlert initialCount={pendingRequests} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <Card key={s.label}>
            <CardContent className="pt-6">
              <div className="text-3xl font-bold">{s.value ?? "—"}</div>
              <div className="text-sm text-muted-foreground">{s.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <AdmissionsCharts rows={chartRows} />

      {needsAdmin.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Needs manual seat allocation ({needsAdmin.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {needsAdmin.map((r) => (
              <form
                key={r.id}
                action={resolveSeat}
                className="flex items-center justify-between rounded-md border border-border px-4 py-3"
              >
                <input type="hidden" name="application_id" value={r.id} />
                <div className="text-sm">
                  <span className="font-medium">{r.students?.full_name ?? r.parents?.full_name}</span>
                  <span className="text-muted-foreground"> · {r.grade_applying ?? r.category}</span>
                </div>
                <SubmitButton size="sm" pendingText="Allocating…">
                  Allocate seat
                </SubmitButton>
              </form>
            ))}
            <p className="text-xs text-muted-foreground">
              If all sections are full, add capacity under{" "}
              <a href="/admin/sections" className="underline">Sections</a> first.
            </p>
          </CardContent>
        </Card>
      )}
    </>
  );
}

async function ApplicationsTableSection({
  filters,
  q,
  hasFilters,
}: {
  filters: AdmissionsReportFilters;
  q?: string;
  hasFilters: boolean;
}) {
  const [reportRows, classOptions] = await Promise.all([
    fetchAdmissionsReportRows(filters, 300),
    getClassOptions(),
  ]);

  // Free-text search — applied in-memory (same reasoning as the marketing
  // leads list: the fetch is already bounded, and parent/student names live
  // on joined tables Supabase can't ilike() in one query without a view).
  // Phone compares on digits only, so formatting doesn't matter.
  const needle = q?.trim().toLowerCase() ?? "";
  const needleDigits = needle.replace(/\D/g, "");
  const filteredReportRows = needle
    ? reportRows.filter((r) => {
        const parentName = r.parentName.toLowerCase();
        const studentName = r.studentName.toLowerCase();
        const phoneDigits = r.parentPhone.replace(/\D/g, "");
        return (
          parentName.includes(needle) ||
          studentName.includes(needle) ||
          (needleDigits.length > 0 && phoneDigits.includes(needleDigits))
        );
      })
    : reportRows;

  // Who created each lead — shown under the Created date instead of its own
  // column, since it's supporting info for that same field, not a primary
  // one worth a whole column.
  const creatorNameByAppId = new Map<string, string>();
  let nameLookupError: { message: string; tokenInvalid: boolean } | null = null;
  const admin = createSupabaseAdminClient();

  // Instagram DM leads that came in while Instagram wasn't saying who sent
  // them still read "Instagram enquiry" — look the name up again (same as
  // the marketing lists); once found it's saved and shown in place.
  const placeholder = socialFallbackName("instagram");
  const unnamed = filteredReportRows.filter(
    (r) => r.leadSource === "instagram" && r.parentName === placeholder && r.externalContactId,
  );
  if (unnamed.length > 0) {
    const { names, error } = await retryPlaceholderInstagramNames(
      unnamed.map((r) => ({ applicationId: r.id, parentId: r.parentId, igsid: r.externalContactId! })),
    );
    nameLookupError = error;
    for (const r of filteredReportRows) {
      const found = names.get(r.id);
      if (found) r.parentName = found;
    }
  }

  // Creator ids come with each report row — never send the whole list of
  // application ids back in a second query: past ~200 ids the URL is too
  // long and the server refuses it, which used to blank this column.
  const creatorIds = Array.from(
    new Set(filteredReportRows.map((r) => r.createdBy).filter((id): id is string => Boolean(id))),
  );
  if (creatorIds.length > 0) {
    const { data: creators } = await admin.from("users").select("id, full_name, email").in("id", creatorIds);
    const nameById = new Map((creators ?? []).map((c) => [c.id, c.full_name ?? c.email]));
    for (const r of filteredReportRows) {
      const name = r.createdBy ? nameById.get(r.createdBy) : undefined;
      if (name) creatorNameByAppId.set(r.id, name);
    }
  }

  const rows: Row[] = filteredReportRows.map((r) => ({
    id: r.id,
    status: r.status,
    category: r.category,
    grade_applying: r.gradeApplying,
    admission_number: r.admissionNumber,
    lead_source: r.leadSource,
    lead_source_other: r.leadSourceOther,
    created_at: r.createdAt,
    parents: { full_name: r.parentName },
    students: { full_name: r.studentName },
    sections: r.sectionGrade ? { grade: r.sectionGrade, name: r.sectionName ?? "" } : null,
    withdrawn_at: r.withdrawnAt,
    withdrawal_type: r.withdrawalType,
    withdrawal_reason: r.withdrawalReason,
    on_hold_for_year: r.onHoldForYear,
    assessment_hold: r.assessmentHold,
    lead_temperature: r.leadTemperature,
    lead_temperature_override: r.leadTemperatureOverride,
  }));
  const exportQuery = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as [string, string][],
  ).toString();

  return (
    <Card id="applications">
      <CardHeader>
        <CardTitle>Applications</CardTitle>
        <CardDescription>
          Filter the list and export it as a branded PDF or Excel report.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <InstagramNameWarning error={nameLookupError} />
        <div className="mb-4 flex flex-wrap gap-2 border-b border-border pb-4">
          <Link
            href="/admin#applications"
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
              !filters.status
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-secondary-foreground hover:bg-secondary/70",
            )}
          >
            All
          </Link>
          {(Object.keys(STATUS_LABEL) as AppStatus[]).map((s) => (
            <Link
              key={s}
              href={`/admin?status=${s}#applications`}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                filters.status === s
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-secondary-foreground hover:bg-secondary/70",
              )}
            >
              {STATUS_LABEL[s]}
            </Link>
          ))}
        </div>

        <form action="/admin#applications" method="get" className="mb-4 space-y-4 border-b border-border pb-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="q">Search</Label>
              <LiveSearchField defaultValue={q ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="status">Status</Label>
              <Select id="status" name="status" defaultValue={filters.status ?? ""} className="w-48">
                <option value="">All statuses</option>
                {(Object.keys(STATUS_LABEL) as AppStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="category">Category</Label>
              <Select id="category" name="category" defaultValue={filters.category ?? ""} className="w-28">
                <option value="">All</option>
                <option value="KG">KG</option>
                <option value="GRADE">Grade</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="grade">Grade</Label>
              <Select id="grade" name="grade" defaultValue={filters.grade ?? ""} className="w-28">
                <option value="">All</option>
                {classOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="from">Created from</Label>
              <Input id="from" name="from" type="date" defaultValue={filters.from ?? ""} className="w-40" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to">Created to</Label>
              <Input id="to" name="to" type="date" defaultValue={filters.to ?? ""} className="w-40" />
            </div>
            <div className="flex items-center gap-2">
              <Button type="submit" variant="outline">
                Filter
              </Button>
              {hasFilters && (
                <Link href="/admin#applications" className={buttonVariants({ variant: "ghost" })}>
                  Clear
                </Link>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <p className="text-xs text-muted-foreground">
              Export: <span className="font-medium text-foreground">{describeFilters(filters)}</span>
            </p>
            <div className="flex items-center gap-2">
              <a
                href={`/api/admin/export/pdf${exportQuery ? `?${exportQuery}` : ""}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <FileDown className="size-4" />
                Export PDF
              </a>
              <a
                href={`/api/admin/export/excel${exportQuery ? `?${exportQuery}` : ""}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <FileSpreadsheet className="size-4" />
                Export Excel
              </a>
            </div>
          </div>
        </form>

        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {hasFilters ? "No applications match this filter." : "No applications yet."}
          </p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Student / Parent</TH>
                <TH>Category</TH>
                <TH>Grade</TH>
                <TH>Status</TH>
                <TH>Admission no.</TH>
                <TH>Source</TH>
                <TH>Section</TH>
                <TH>Created</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={`/admin/applications/${r.id}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {r.students?.full_name ?? "View details"}
                      </Link>
                      <LeadTemperatureBadge
                        temperature={r.lead_temperature}
                        override={r.lead_temperature_override}
                      />
                    </div>
                    <div className="text-xs text-muted-foreground">{r.parents?.full_name}</div>
                  </TD>
                  <TD>{r.category ?? "—"}</TD>
                  <TD>{r.grade_applying ?? "—"}</TD>
                  <TD>
                    <div className="space-y-1">
                      <StatusBadge status={r.status} />
                      {r.withdrawn_at && r.withdrawal_type && (
                        <div>
                          <WithdrawalBadge type={r.withdrawal_type} reason={r.withdrawal_reason} />
                        </div>
                      )}
                      {r.assessment_hold && (
                        <div>
                          <Badge tone="warning">On hold</Badge>
                        </div>
                      )}
                      {r.on_hold_for_year && (
                        <div>
                          <Badge tone="warning">On hold for {academicYearLabel(r.on_hold_for_year)}</Badge>
                        </div>
                      )}
                    </div>
                  </TD>
                  <TD className="font-mono text-xs">{r.admission_number ?? "—"}</TD>
                  <TD>{leadSourceLabel(r.lead_source, r.lead_source_other)}</TD>
                  <TD>{r.sections ? `${r.sections.grade}-${r.sections.name}` : "—"}</TD>
                  <TD className="whitespace-nowrap">
                    {creatorNameByAppId.get(r.id) && (
                      <div className="text-xs font-medium text-foreground">
                        {creatorNameByAppId.get(r.id)}
                      </div>
                    )}
                    <div className="text-muted-foreground">{formatDateTime(r.created_at)}</div>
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
