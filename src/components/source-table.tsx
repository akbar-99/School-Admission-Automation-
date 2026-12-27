import { SourceIcon } from "@/components/icons/lead-source-icons";
import type { MemberSource } from "@/lib/member-sources";

// One person's leads by source — shared by the Team dashboard's member cards
// and each marketing user's own "Your performance" page. `convertedLabel`
// names what counts as converted. The member cards also use it for leads by
// temperature, with their own `heading` and `renderIcon`.

export function percent(part: number, whole: number): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";
}

export function SourceLegend({ convertedLabel, whose }: { convertedLabel: string; whose: string }) {
  return (
    <div className="hidden flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground sm:flex">
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-primary" /> {convertedLabel}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-primary/30" /> Not {convertedLabel.toLowerCase()}
      </span>
      <span>Bar length = share of {whose} leads</span>
    </div>
  );
}

export function SourceTable({
  sources,
  convertedLabel,
  owner,
  heading = "Source",
  renderIcon = (s) => <SourceIcon source={s.source} className="size-4 shrink-0" />,
  onSelect,
}: {
  sources: MemberSource[];
  convertedLabel: string;
  owner: string;
  heading?: string;
  renderIcon?: (row: MemberSource) => React.ReactNode;
  // Client callers only: makes the counts clickable.
  onSelect?: (kind: "leads" | "admitted", row: MemberSource) => void;
}) {
  const total = sources.reduce((n, s) => n + s.leads, 0);
  const count = (s: MemberSource, kind: "leads" | "admitted") => {
    const value = s[kind];
    if (!onSelect || value === 0) {
      return <span className={`tabular-nums ${value === 0 ? "text-muted-foreground" : "font-medium"}`}>{value}</span>;
    }
    return (
      <button
        type="button"
        className="-mr-1.5 rounded-md px-1.5 py-0.5 font-medium tabular-nums underline-offset-2 hover:bg-secondary hover:underline"
        aria-label={`${value} ${kind === "leads" ? "leads" : convertedLabel.toLowerCase()} from ${s.label} for ${owner}`}
        onClick={() => onSelect(kind, s)}
      >
        {value}
      </button>
    );
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th className="w-32 py-1.5 text-left font-medium">{heading}</th>
            <th className="py-1.5 text-left font-medium">
              Share<span className="hidden sm:inline"> of leads</span>
            </th>
            <th className="w-14 py-1.5 text-right font-medium">Leads</th>
            <th className="w-18 py-1.5 text-right font-medium">{convertedLabel}</th>
            <th className="w-22 py-1.5 text-right font-medium">Conversion</th>
          </tr>
        </thead>
        <tbody>
          {sources.map((s) => {
            const share = Math.round((s.leads / total) * 100);
            return (
              <tr
                key={s.source}
                className="hover:bg-muted/40"
                title={`${s.label}: ${s.leads} of ${total} leads, ${s.admitted} ${convertedLabel.toLowerCase()}`}
              >
                <th scope="row" className="py-1.5 text-left font-medium">
                  <span className="flex items-center gap-1.5 whitespace-nowrap">
                    {renderIcon(s)}
                    {s.label}
                  </span>
                </th>
                <td className="py-1.5">
                  <div className="flex items-center gap-2">
                    {/* Pale = all leads, solid = the converted part of them. */}
                    <div className="hidden h-2.5 w-full overflow-hidden rounded-r bg-muted sm:block" aria-hidden>
                      <div
                        className="h-full overflow-hidden rounded-r bg-primary/30"
                        style={{ width: `${(s.leads / total) * 100}%` }}
                      >
                        <div
                          className="h-full bg-primary"
                          style={{ width: `${s.leads > 0 ? (s.admitted / s.leads) * 100 : 0}%` }}
                        />
                      </div>
                    </div>
                    <span className="w-9 shrink-0 text-xs tabular-nums text-muted-foreground sm:text-right">
                      {share === 0 && s.leads > 0 ? "<1" : share}%
                    </span>
                  </div>
                </td>
                <td className="py-1.5 text-right">{count(s, "leads")}</td>
                <td className="py-1.5 text-right">{count(s, "admitted")}</td>
                <td className="py-1.5 text-right font-medium tabular-nums">{percent(s.admitted, s.leads)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
