import Link from "next/link";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatINR } from "@/lib/utils";
import { AdmissionsCharts } from "@/components/admin/admissions-charts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button, buttonVariants } from "@/components/ui/button";
import { computeMarketingStatsByCreator, EMPTY_MARKETING_STATS, REACHED_PAYMENT } from "@/lib/marketing-stats";
import { SourceLegend, SourceTable, percent } from "@/components/source-table";
import { computeMemberSources } from "@/lib/member-sources";
import type { AppStatus, WithdrawalType } from "@/lib/types";

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 86_400_000);
}

export default async function YourPerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { from, to } = await searchParams;

  const presetHref = (f: string, t: string) => `/marketing/performance?from=${f}&to=${t}`;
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
  const hasFilters = Boolean(from || to);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">Your performance</h1>
        <p className="text-muted-foreground">
          Your own leads, funnel progress, and revenue — nobody else&apos;s.
        </p>
      </div>

      <Card>
        <CardContent className="py-4">
          <form
            action="/marketing/performance"
            method="get"
            className="flex flex-wrap items-end gap-3"
          >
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
              <Link href="/marketing/performance" className={buttonVariants({ variant: "ghost" })}>
                Clear
              </Link>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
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
          </form>
        </CardContent>
      </Card>

      <Suspense fallback={<PerformanceBodySkeleton />}>
        <PerformanceBody from={from} to={to} />
      </Suspense>
    </div>
  );
}

function PerformanceBodySkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i}>
            <CardContent className="space-y-2 py-5">
              <div className="h-4 w-24 animate-pulse rounded bg-muted" />
              <div className="h-8 w-16 animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardContent className="pt-6">
          <div className="h-40 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    </div>
  );
}

async function PerformanceBody({ from, to }: { from?: string; to?: string }) {
  const { profile } = await requireRole(["marketing", "admin", "coo"]);
  const admin = createSupabaseAdminClient();

  // Own leads only — date range is cohort-based (when the lead was created),
  // same as the leads page and the admin-wide performance report.
  let query = admin
    .from("applications")
    .select("id, status, created_at, lead_source, withdrawn_at, withdrawal_type, payments(amount, status)")
    .eq("created_by", profile.id);
  if (from) query = query.gte("created_at", `${from}T00:00:00`);
  if (to) query = query.lte("created_at", `${to}T23:59:59`);
  const { data: appsData } = await query;
  // Every row is already scoped to profile.id by the query above — inject it
  // directly rather than selecting created_by, since computeMarketingStatsByCreator
  // groups by that field.
  const rows = ((appsData ?? []) as unknown as {
    status: AppStatus;
    created_at: string;
    lead_source: string | null;
    withdrawn_at: string | null;
    withdrawal_type: WithdrawalType | null;
    payments: { amount: number; status: string }[] | null;
  }[]).map((r) => ({ ...r, created_by: profile.id }));

  const statsByCreator = computeMarketingStatsByCreator(rows);
  const s = statsByCreator.get(profile.id) ?? EMPTY_MARKETING_STATS;
  // Same "admission completed" rule as the Team dashboard (paid and not
  // withdrawn — see computeCooStatsByCreator), so staff and the COO always
  // see the same conversion rate.
  const admitted = rows.filter((r) => REACHED_PAYMENT.has(r.status) && !r.withdrawn_at);
  const conversion = percent(admitted.length, s.leads);
  const sources = computeMemberSources(rows, admitted);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="py-5">
            <div className="text-sm text-muted-foreground">Leads created</div>
            <div className="font-display text-2xl font-semibold">{s.leads}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-5">
            <div className="text-sm text-muted-foreground">Admitted</div>
            <div className="font-display text-2xl font-semibold">{admitted.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-5">
            <div className="text-sm text-muted-foreground">Conversion</div>
            <div className="font-display text-2xl font-semibold">{conversion}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-5">
            <div className="text-sm text-muted-foreground">Revenue</div>
            <div className="font-display text-2xl font-semibold">{formatINR(s.revenuePaise)}</div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Funnel</CardTitle>
          <CardDescription>
            Cumulative — a lead counted in &quot;Payment completed&quot; is also counted in
            &quot;Agreement sent&quot; and &quot;Form submitted&quot;.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <FunnelStat label="Form submitted" value={s.formSubmitted} />
            <FunnelStat label="Agreement sent" value={s.agreementSent} />
            <FunnelStat label="Payment completed" value={s.paymentCompleted} />
            <FunnelStat label="Enrolled" value={s.enrolled} />
          </div>
        </CardContent>
      </Card>

      {s.leads > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Your leads by source</CardTitle>
            <CardDescription>
              Where your own leads came from, and how many from each source were admitted
              (paid and not withdrawn), for the selected range.
            </CardDescription>
            <SourceLegend convertedLabel="Admitted" whose="your" />
          </CardHeader>
          <CardContent>
            <SourceTable sources={sources} convertedLabel="Admitted" owner="you" />
          </CardContent>
        </Card>
      )}

      {s.leads === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No leads yet for this range.
          </CardContent>
        </Card>
      ) : (
        <AdmissionsCharts rows={rows} />
      )}
    </>
  );
}

function FunnelStat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-display text-xl font-semibold">{value}</div>
    </div>
  );
}
