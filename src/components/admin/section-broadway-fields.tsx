"use client";

import { useState, type ReactNode } from "react";
import { Pencil, RotateCcw } from "lucide-react";
import { ClassTimingPicker } from "@/components/admin/class-timing-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { TimingOption } from "@/lib/class-timing";
import { buildBroadwayClassName, isAutomaticBroadwayName, isKgGrade } from "@/lib/section-names";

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
  broadwayTiming = null,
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
  // The timing this section's class has in Broadway now.
  broadwayTiming?: string | null;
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
        broadwayTiming={broadwayTiming}
        compact={isEdit}
      />
    </>
  );
}
