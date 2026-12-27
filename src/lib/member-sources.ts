import { LEAD_SOURCES, LEAD_SOURCE_LABEL } from "@/lib/types";

// One team member's leads split by source, with how many of each were
// admitted. Kept out of marketing-stats.ts because that module is
// server-only and the Team dashboard computes this in the browser.

export interface MemberSource {
  source: string;
  label: string;
  leads: number;
  admitted: number;
}

// Leads saved without a source, or with one we no longer list.
export const UNKNOWN_SOURCE = "unknown";

export function sourceKey(leadSource: string | null): string {
  return leadSource && (LEAD_SOURCES as readonly string[]).includes(leadSource) ? leadSource : UNKNOWN_SOURCE;
}

// Pass the member's "enquiries" and "admissionCompleted" bucket rows, so
// "admitted" always follows the dashboard's own rule and the sources add up
// to exactly the member's headline numbers. Sources with no leads are left out.
export function computeMemberSources(
  enquiries: { lead_source: string | null }[],
  admitted: { lead_source: string | null }[],
): MemberSource[] {
  const bySource = new Map<string, MemberSource>();
  const entryFor = (leadSource: string | null) => {
    const source = sourceKey(leadSource);
    let entry = bySource.get(source);
    if (!entry) {
      const label = (LEAD_SOURCE_LABEL as Record<string, string>)[source] ?? "Not recorded";
      entry = { source, label, leads: 0, admitted: 0 };
      bySource.set(source, entry);
    }
    return entry;
  };
  for (const r of enquiries) entryFor(r.lead_source).leads += 1;
  for (const r of admitted) entryFor(r.lead_source).admitted += 1;
  return [...bySource.values()].sort(
    (a, b) => b.leads - a.leads || b.admitted - a.admitted || a.label.localeCompare(b.label),
  );
}
