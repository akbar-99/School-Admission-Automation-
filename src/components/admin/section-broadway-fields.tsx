"use client";

import { useState, type ReactNode } from "react";
import { Pencil, RotateCcw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  broadwayAccepts,
  classTimingProblem,
  formatClassTiming,
  parseClassTiming,
  TIMING_DAYS,
  timingsForGrade,
  type TimingDays,
  type TimingOption,
} from "@/lib/class-timing";
import { buildBroadwayClassName, isAutomaticBroadwayName, isKgGrade } from "@/lib/section-names";

const CUSTOM = "__custom__";

// Broadway's timings for the typed grade, plus "Set days and time" (and the
// pencil, which opens the same fields on the current timing).
function ClassTimingPicker({
  id,
  grade,
  options,
  live,
  initialValue,
  labelClass,
  heightClass,
}: {
  id: string;
  grade: string;
  options: TimingOption[];
  live: boolean;
  initialValue: string;
  labelClass?: string;
  heightClass: string;
}) {
  const [picked, setPicked] = useState(initialValue);
  const [custom, setCustom] = useState<{ days: TimingDays; start: string; end: string } | null>(null);
  const value = custom
    ? custom.start && custom.end
      ? formatClassTiming(custom)
      : ""
    : picked;
  const { suited, others } = timingsForGrade(options, grade);
  // The saved timing stays selectable even when no list has it.
  const saved = initialValue && ![...suited, ...others].includes(initialValue) ? initialValue : null;
  const problem = value ? classTimingProblem(value) : null;

  const openEditor = () => {
    const t = parseClassTiming(picked);
    setCustom({ days: t?.days ?? TIMING_DAYS[0], start: t?.start ?? "", end: t?.end ?? "" });
  };

  return (
    <div className={heightClass ? "space-y-1" : "space-y-1.5"}>
      <Label htmlFor={id} className={labelClass}>
        Class timing
      </Label>
      <input type="hidden" name="class_timing" value={value} />
      {custom ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            id={id}
            aria-label="Class days"
            value={custom.days}
            onChange={(e) => setCustom({ ...custom, days: e.target.value as TimingDays })}
            className={`${heightClass}w-48 text-sm`}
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
            className={heightClass + "w-32"}
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="time"
            required
            aria-label="Class ends at (IST)"
            value={custom.end}
            onChange={(e) => setCustom({ ...custom, end: e.target.value })}
            className={heightClass + "w-32"}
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
          <Select
            id={id}
            value={picked}
            onChange={(e) => (e.target.value === CUSTOM ? openEditor() : setPicked(e.target.value))}
            className={`${heightClass}w-full min-w-56 text-sm`}
          >
            <option value="">No timing set</option>
            {saved && <option value={saved}>{saved}</option>}
            {suited.length > 0 && (
              <optgroup label={grade.trim() ? `For ${grade.trim()}` : "All grades"}>
                {suited.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="Other grades">
                {others.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </optgroup>
            )}
            <option value={CUSTOM}>+ Set days and time…</option>
          </Select>
          <button
            type="button"
            onClick={openEditor}
            title="Change the days or time"
            aria-label="Change the days or time"
            className={cn(
              "flex shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
              heightClass ? "size-9" : "size-11",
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
        grade.trim() &&
        value &&
        value !== initialValue &&
        !broadwayAccepts(options, grade, value) && (
          <p className="max-w-md text-xs text-warning">
            Broadway has no such timing for {grade.trim()}. Add it in Broadway under Class timings first, or it
            won&apos;t be set there.
          </p>
        )
      )}
    </div>
  );
}

export function SectionBroadwayFields({
  idPrefix,
  initialGrade = "",
  initialName = "",
  initialBatch = "",
  initialBroadwayInputName = "",
  initialClassTiming = "",
  initialCurriculum = "",
  timingOptions,
  timingsLive,
  variant = "create",
  between,
}: {
  idPrefix?: string;
  initialGrade?: string;
  initialName?: string;
  initialBatch?: string;
  initialBroadwayInputName?: string;
  initialClassTiming?: string;
  initialCurriculum?: string;
  timingOptions: TimingOption[];
  // False when Broadway couldn't be asked and the built-in list is shown.
  timingsLive: boolean;
  variant?: "create" | "edit";
  // Rendered between Batch and the Broadway class name, so callers can keep
  // the Capacity field in its original on-screen position.
  between?: ReactNode;
}) {
  const id = (base: string) => (idPrefix ? `${base}-${idPrefix}` : base);
  const isEdit = variant === "edit";
  const labelClass = isEdit ? "text-xs" : undefined;
  const heightClass = isEdit ? "h-9 " : "";

  const [grade, setGrade] = useState(initialGrade);
  const [name, setName] = useState(initialName);
  const [batch, setBatch] = useState(initialBatch);
  const [kgCurriculum, setKgCurriculum] = useState(initialCurriculum);
  // The Broadway class name follows Grade/Section/Batch/Curriculum unless the
  // admin chooses to type their own (the pencil). A saved name in the
  // automatic shape — even one built from an older batch — keeps following,
  // so renaming the batch renames it too; only a genuinely hand-typed name
  // is kept as an override when the form reopens.
  const [broadwayTouched, setBroadwayTouched] = useState(
    Boolean(initialBroadwayInputName) &&
      !isAutomaticBroadwayName(initialBroadwayInputName, initialGrade, initialName),
  );
  const [broadwayValue, setBroadwayValue] = useState(initialBroadwayInputName);

  const kg = isKgGrade(grade);
  const autoValue = buildBroadwayClassName(grade, name, batch, kgCurriculum);
  const displayValue = broadwayTouched ? broadwayValue : autoValue;

  return (
    <>
      <div className={isEdit ? "space-y-1" : "space-y-1.5"}>
        <Label htmlFor={id("grade")} className={labelClass}>Grade</Label>
        <Input
          id={id("grade")}
          name="grade"
          placeholder="KG 1 / G1"
          className={heightClass + (isEdit ? "w-44" : "w-28")}
          required
          value={grade}
          onChange={(e) => setGrade(e.target.value)}
        />
      </div>
      <div className={isEdit ? "space-y-1" : "space-y-1.5"}>
        <Label htmlFor={id("name")} className={labelClass}>Section</Label>
        <Input
          id={id("name")}
          name="name"
          placeholder="C"
          className={heightClass + (isEdit ? "w-16" : "w-24")}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className={isEdit ? "space-y-1" : "space-y-1.5"}>
        <Label htmlFor={id("batch")} className={labelClass}>
          {isEdit ? "Batch" : "Batch (KG only)"}
        </Label>
        <Input
          id={id("batch")}
          name="batch"
          placeholder="DAHLIA"
          className={heightClass + (isEdit ? "w-28" : "w-32")}
          value={batch}
          onChange={(e) => setBatch(e.target.value)}
        />
      </div>
      {between}
      {kg && (
        <div className={isEdit ? "space-y-1" : "space-y-1.5"}>
          <Label htmlFor={id("kg_curriculum")} className={labelClass}>Curriculum</Label>
          <Select
            id={id("kg_curriculum")}
            name="curriculum"
            required
            value={kgCurriculum}
            onChange={(e) => setKgCurriculum(e.target.value)}
            className={`${heightClass}w-32 text-sm`}
          >
            <option value="">— pick —</option>
            <option value="CBSE">CBSE</option>
            <option value="Cambridge">Cambridge</option>
          </Select>
        </div>
      )}
      <div className={isEdit ? "space-y-1" : "space-y-1.5"}>
        <Label htmlFor={id("broadway_input_name")} className={labelClass}>Broadway class name</Label>
        <div className="flex items-center gap-1">
          <Input
            id={id("broadway_input_name")}
            name="broadway_input_name"
            placeholder="CBSE KG 1-A - ORCHID"
            className={cn(
              heightClass,
              isEdit ? "w-44" : "w-56",
              !broadwayTouched && "bg-muted/50 text-muted-foreground",
            )}
            value={displayValue}
            readOnly={!broadwayTouched}
            title={broadwayTouched ? undefined : "Follows Grade, Section and Batch automatically"}
            onChange={(e) => setBroadwayValue(e.target.value)}
          />
          {broadwayTouched ? (
            <button
              type="button"
              onClick={() => setBroadwayTouched(false)}
              title={autoValue ? `Go back to the automatic name (${autoValue})` : "Go back to the automatic name"}
              aria-label="Use the automatic Broadway class name"
              className={cn(
                "flex shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
                isEdit ? "size-9" : "size-11",
              )}
            >
              <RotateCcw className="size-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setBroadwayValue(autoValue);
                setBroadwayTouched(true);
              }}
              title="Type your own Broadway class name instead"
              aria-label="Edit the Broadway class name"
              className={cn(
                "flex shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
                isEdit ? "size-9" : "size-11",
              )}
            >
              <Pencil className="size-4" />
            </button>
          )}
        </div>
      </div>
      <ClassTimingPicker
        // Starts over once a new timing is saved.
        key={initialClassTiming}
        id={id("class_timing")}
        grade={grade}
        options={timingOptions}
        live={timingsLive}
        initialValue={initialClassTiming}
        labelClass={labelClass}
        heightClass={heightClass}
      />
    </>
  );
}
