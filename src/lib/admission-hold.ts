// Pure helpers for "Hold for a later year" (0089). A paid, admitted family
// that wants a later academic year keeps its admission number and payment,
// gives up its class, and is brought back into a class by an admin later.

// 2028 -> "2028-29"
export function academicYearLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

// Status text for exports: "Enrolled (on hold for 2028-29)", or "Assessment
// completed (on hold)" for a child held after the assessment (0090).
export function withHold(statusLabel: string, onHoldForYear: number | null, assessmentHold = false): string {
  if (assessmentHold) return `${statusLabel} (on hold)`;
  return onHoldForYear ? `${statusLabel} (on hold for ${academicYearLabel(onHoldForYear)})` : statusLabel;
}

// The years a family can be held for: the next few after the one admissions
// are currently for. Never the current year itself — that's not a hold.
export function holdYearOptions(admissionYear: number, count = 3): number[] {
  return Array.from({ length: count }, (_, i) => admissionYear + 1 + i);
}

// Bringing back before the held-for year has opened puts the student into
// the CURRENT admission year — fine as an undo, but the admin should know.
export function isEarlyReturn(heldForYear: number | null, admissionYear: number): boolean {
  return heldForYear !== null && admissionYear < heldForYear;
}

export const HOLD_REFUSALS: Record<string, string> = {
  NOT_FOUND: "Application not found.",
  ALREADY_ON_HOLD: "This admission is already on hold.",
  WITHDRAWN: "This admission was withdrawn — restore it first if that was a mistake.",
  INVALID_STATUS: "Only a paid admission (enrolled, or paid and waiting for a seat) can be put on hold.",
  CHANGE_OPEN: "A class change is still waiting for its assessment — finish or cancel it first.",
  BAD_YEAR: "Pick the academic year to hold the admission for.",
  BAD_REASON: "Give a short reason.",
};

export const RESUME_REFUSALS: Record<string, string> = {
  NOT_FOUND: "Application not found.",
  NOT_ON_HOLD: "This admission isn't on hold.",
  WITHDRAWN: "This admission was withdrawn.",
  SECTION_NOT_FOUND: "That section no longer exists.",
  FULL: "That section is full — pick another or add capacity under Sections.",
  CURRICULUM_MISMATCH:
    "That section is for the other curriculum. Bring them back into a class of their own curriculum (use Change class afterwards to switch).",
};
