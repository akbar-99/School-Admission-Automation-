import "server-only";
import { cache } from "react";
import { fetchBroadwayClasses } from "@/lib/broadway";
import { FALLBACK_TIMINGS, type TimingOption } from "@/lib/class-timing";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// A slow Broadway must not hold up the Sections page.
const WAIT_MS = 4_000;

export interface BroadwaySectionTiming {
  timing: string | null;
  // One of this year's classes: Broadway doesn't take its timing from here.
  keepsOwn: boolean;
}

// Broadway's own list of class timings, so what's picked here is what
// Broadway knows, and the timing each class has there now (by Broadway class
// id). `live` is false when it couldn't be read.
export const loadTimings = cache(
  async (): Promise<{ options: TimingOption[]; live: boolean; byClassId: Map<string, BroadwaySectionTiming> }> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const data = await Promise.race([
      fetchBroadwayClasses(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    const byClassId = new Map(
      (data?.classes ?? []).map((c) => [c.id, { timing: c.timing, keepsOwn: c.nextYearOnly === false }]),
    );
    if (!data?.timings?.length) return { options: FALLBACK_TIMINGS, live: false, byClassId };
    return { options: data.timings.map((t) => ({ label: t.label, grades: t.grades })), live: true, byClassId };
  },
);

// Moves the saved timing choice of families still waiting for a section from
// the old text to the new one. Families of another curriculum keep theirs, and
// so does everyone while another section they could join still has the old
// timing. Returns a message when it couldn't be done.
export async function carryTimingPreference(section: {
  id: string;
  grade: string;
  curriculum: string | null;
  before: string;
  after: string;
}): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  const [others, waiting] = await Promise.all([
    admin
      .from("sections")
      .select("curriculum")
      .eq("grade", section.grade)
      .eq("class_timing", section.before)
      .neq("id", section.id),
    admin
      .from("applications")
      .select("id, preferred_curriculum, students(curriculum)")
      .eq("grade_applying", section.grade)
      .eq("preferred_class_timing", section.before)
      .is("section_id", null),
  ]);
  const problem = others.error ?? waiting.error;
  if (problem) return problem.message;

  const fits = (sectionCurriculum: string | null, own: string | null) =>
    !sectionCurriculum || !own || sectionCurriculum === own;
  const ids = ((waiting.data ?? []) as unknown as {
    id: string;
    preferred_curriculum: string | null;
    students: { curriculum: string | null } | null;
  }[])
    .filter((a) => {
      const own = a.students?.curriculum ?? a.preferred_curriculum;
      return fits(section.curriculum, own) && !(others.data ?? []).some((o) => fits(o.curriculum, own));
    })
    .map((a) => a.id);
  if (ids.length === 0) return null;
  const { error } = await admin
    .from("applications")
    .update({ preferred_class_timing: section.after })
    .in("id", ids)
    .eq("preferred_class_timing", section.before)
    .is("section_id", null);
  return error?.message ?? null;
}
