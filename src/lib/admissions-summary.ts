import { STATUS_LABEL, leadSourceLabel, type AppStatus } from "@/lib/types";
import type { AdmissionsReportRow } from "@/lib/admissions-report";

// Totals printed above the admissions report table (PDF and Excel). The
// four headline numbers use the admin dashboard's own rules, applied to the
// records in the report — so with no filter they match the dashboard cards.

export interface CountLine {
  label: string;
  count: number;
}

export interface AdmissionsSummary {
  total: number;
  enrolled: number; // ENROLLED and not withdrawn (dashboard "Enrolled")
  awaitingPayment: number; // agreement sent or payment pending (dashboard)
  needsAdmin: number;
  byStatus: CountLine[]; // pipeline order; withdrawn counted on their own
  bySource: CountLine[]; // most first
}

type SummaryRow = Pick<AdmissionsReportRow, "status" | "withdrawnAt" | "leadSource" | "leadSourceOther">;

const STATUS_ORDER = Object.keys(STATUS_LABEL) as AppStatus[];

export function summarizeAdmissions(rows: SummaryRow[]): AdmissionsSummary {
  const byStatus = new Map<string, number>();
  // Free-text "Other" sources differ only in case or spacing ("Sibling" /
  // "sibling ") — counted together under the first spelling seen.
  const bySource = new Map<string, CountLine>();
  for (const r of rows) {
    const statusKey = r.withdrawnAt ? "WITHDRAWN" : r.status;
    byStatus.set(statusKey, (byStatus.get(statusKey) ?? 0) + 1);

    const label = r.leadSource ? leadSourceLabel(r.leadSource, r.leadSourceOther).replace(/\s+/g, " ") : "Not recorded";
    const key = label.toLowerCase();
    const line = bySource.get(key) ?? { label, count: 0 };
    line.count += 1;
    bySource.set(key, line);
  }

  const statusLines: CountLine[] = STATUS_ORDER.filter((s) => byStatus.has(s)).map((s) => ({
    label: STATUS_LABEL[s],
    count: byStatus.get(s)!,
  }));
  if (byStatus.has("WITHDRAWN")) statusLines.push({ label: "Withdrawn", count: byStatus.get("WITHDRAWN")! });

  return {
    total: rows.length,
    enrolled: rows.filter((r) => r.status === "ENROLLED" && !r.withdrawnAt).length,
    awaitingPayment: rows.filter((r) => r.status === "AGREEMENT_SENT" || r.status === "PAYMENT_PENDING").length,
    needsAdmin: rows.filter((r) => r.status === "NEEDS_ADMIN").length,
    byStatus: statusLines,
    bySource: [...bySource.values()].sort(
      (a, b) =>
        Number(a.label === "Not recorded") - Number(b.label === "Not recorded") ||
        b.count - a.count ||
        a.label.localeCompare(b.label),
    ),
  };
}

// "Instagram 162  ·  Referral 103  ·  Google 9"
export function countList(lines: CountLine[]): string {
  return lines.map((l) => `${l.label} ${l.count}`).join("  ·  ");
}
