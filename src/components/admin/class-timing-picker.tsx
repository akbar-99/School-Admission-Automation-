"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Pencil } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  broadwayAccepts,
  classTimingProblem,
  formatClassTiming,
  parseClassTiming,
  sameTiming,
  TIMING_DAYS,
  timingHours,
  timingsByDays,
  type TimingDays,
  type TimingOption,
} from "@/lib/class-timing";
import { cn } from "@/lib/utils";

const PANEL_BUTTON =
  "rounded-md border px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// Pick the days, then one of Broadway's times for the typed grade; the pencil
// opens plain day and time fields for anything else.
export function ClassTimingPicker({
  id,
  grade,
  options,
  live,
  initialValue,
  broadwayTiming,
  compact,
}: {
  id: string;
  grade: string;
  options: TimingOption[];
  // False when Broadway couldn't be asked and `options` is the built-in list.
  live: boolean;
  initialValue: string;
  // What this section's class has in Broadway now, if anything.
  broadwayTiming: string | null;
  compact: boolean;
}) {
  const [picked, setPicked] = useState(initialValue);
  const [custom, setCustom] = useState<{ days: TimingDays; start: string; end: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TimingDays | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const value = custom ? (custom.start && custom.end ? formatClassTiming(custom) : "") : picked;
  const problem = value ? classTimingProblem(value) : null;
  const groups = timingsByDays(options, grade);
  const current = parseClassTiming(picked) ?? (broadwayTiming ? parseClassTiming(broadwayTiming) : null);
  const shown = groups.find((g) => g.days === (tab ?? current?.days)) ?? groups[0];
  const height = compact ? "h-9 " : "";
  const forGrade = grade.trim();

  const pick = (timing: string) => {
    setPicked(timing);
    setCustom(null);
    setOpen(false);
  };
  const openEditor = () => {
    setCustom({ days: current?.days ?? TIMING_DAYS[0], start: current?.start ?? "", end: current?.end ?? "" });
    setOpen(false);
  };

  return (
    <div className={compact ? "space-y-1" : "space-y-1.5"}>
      <div className="flex items-baseline gap-3">
        <Label htmlFor={id} className={compact ? "text-xs" : undefined}>
          Class timing
        </Label>
        {broadwayTiming && !sameTiming(value, broadwayTiming) && (
          <button
            type="button"
            onClick={() => pick(broadwayTiming)}
            title={broadwayTiming}
            className="text-xs leading-none text-primary underline-offset-2 hover:underline"
          >
            Use Broadway&apos;s timing
          </button>
        )}
      </div>
      <input type="hidden" name="class_timing" value={value} />
      {custom ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            id={id}
            aria-label="Class days"
            value={custom.days}
            onChange={(e) => setCustom({ ...custom, days: e.target.value as TimingDays })}
            className={`${height}w-48 text-sm`}
          >
            {TIMING_DAYS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
          <Input
            type="time"
            required
            aria-label="Class starts at (IST)"
            value={custom.start}
            onChange={(e) => setCustom({ ...custom, start: e.target.value })}
            className={height + "w-32"}
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="time"
            required
            aria-label="Class ends at (IST)"
            value={custom.end}
            onChange={(e) => setCustom({ ...custom, end: e.target.value })}
            className={height + "w-32"}
          />
          <span className="text-sm text-muted-foreground">IST</span>
          <button
            type="button"
            onClick={() => setCustom(null)}
            className="px-1 text-xs text-primary underline-offset-2 hover:underline"
          >
            Back to list
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <div ref={rootRef} className="relative">
            <button
              ref={triggerRef}
              id={id}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => {
                setTab(null);
                setOpen((o) => !o);
              }}
              className={cn(
                "flex w-88 max-w-[80vw] items-center justify-between gap-2 rounded-md border border-input bg-card px-3.5 text-left text-sm shadow-soft transition-colors focus-visible:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                compact ? "h-9" : "h-11",
              )}
            >
              <span className={cn("truncate", !picked && "text-muted-foreground")}>{picked || "No timing set"}</span>
              <ChevronDown className={cn("size-4 shrink-0 opacity-50 transition-transform", open && "rotate-180")} />
            </button>

            {open && (
              <div
                role="dialog"
                aria-label="Choose a class timing"
                className="absolute left-0 z-30 mt-1 w-88 max-w-[85vw] rounded-md border border-border bg-card shadow-luxe"
              >
                {!live && (
                  <p className="border-b border-border/70 px-3 py-2 text-xs text-warning">
                    Couldn&apos;t reach Broadway, so its timings aren&apos;t shown. Reload the page to try again.
                  </p>
                )}
                {shown ? (
                  <>
                    <div className="flex gap-1 border-b border-border/70 p-2">
                      {groups.map((g) => (
                        <button
                          key={g.days}
                          type="button"
                          aria-pressed={g === shown}
                          onClick={() => setTab(g.days)}
                          className={cn(
                            "flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                            g === shown ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
                          )}
                        >
                          {g.days}
                        </button>
                      ))}
                    </div>
                    <div className="grid max-h-72 grid-cols-2 gap-1.5 overflow-auto p-2">
                      {shown.timings.map((t) => {
                        const selected = sameTiming(t, picked);
                        const inBroadway = Boolean(broadwayTiming && sameTiming(t, broadwayTiming));
                        return (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => pick(t)}
                            className={cn(
                              PANEL_BUTTON,
                              selected
                                ? "border-primary bg-primary/10 font-medium"
                                : inBroadway
                                  ? "border-emerald-300 bg-emerald-50 hover:bg-emerald-100"
                                  : "border-border hover:bg-muted",
                            )}
                          >
                            <span className="flex items-center justify-between gap-1 whitespace-nowrap text-xs tabular-nums">
                              {timingHours(t)}
                              {selected && <Check className="size-3.5 shrink-0 text-primary" />}
                            </span>
                            {inBroadway && (
                              <span className="mt-0.5 block text-[11px] font-medium text-emerald-700">In Broadway now</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <p className="p-3 text-sm text-muted-foreground">
                    Broadway has no timings for {forGrade || "this grade"} yet.
                  </p>
                )}
                <div className="flex items-center justify-between border-t border-border/70 px-3 py-2 text-xs">
                  <button type="button" onClick={openEditor} className="text-primary underline-offset-2 hover:underline">
                    Set another time…
                  </button>
                  <button
                    type="button"
                    onClick={() => pick("")}
                    className="text-muted-foreground underline-offset-2 hover:underline"
                  >
                    No timing
                  </button>
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={openEditor}
            title="Change the days or time"
            aria-label="Change the days or time"
            className={cn(
              "flex shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
              compact ? "size-9" : "size-11",
            )}
          >
            <Pencil className="size-4" />
          </button>
        </div>
      )}
      {problem ? (
        <p className="text-xs text-destructive">{problem}</p>
      ) : (
        live &&
        forGrade &&
        value &&
        value !== initialValue &&
        !broadwayAccepts(options, grade, value) && (
          <p className="max-w-md text-xs text-warning">
            Broadway has no such timing for {forGrade}. Add it in Broadway under Class timings first, or it
            won&apos;t be set there.
          </p>
        )
      )}
    </div>
  );
}
