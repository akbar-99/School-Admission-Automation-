import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  notifyAssessmentReminder,
  notifyAssessmentReminder2h,
  notifyUnavailableSlotEscalation,
} from "@/lib/workflow";
import { withoutRecordedResult } from "@/lib/assessment-reminders";
import { config } from "@/lib/config";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

const REMINDER_LEAD_MINUTES = 10;

interface DueSlot {
  id: string;
  application_id: string;
  teacher_id: string | null;
  starts_at: string;
  zoom_join_url: string | null;
  zoom_passcode: string | null;
  zoom_start_url: string | null;
}

// Polled by an external scheduler (this project has no cron infra of its
// own) every few minutes. Finds booked slots starting within the next 10
// minutes that haven't been reminded yet, claims them atomically in one
// UPDATE...RETURNING (so an overlapping invocation can never double-send —
// each row can only be claimed by whichever call's WHERE reminder_sent=false
// actually matches it first), and sends the reminder for each one claimed.
// Trigger with: GET /api/cron/assessment-reminders?secret=<CRON_SECRET>
export async function GET(request: Request) {
  const secret =
    request.headers.get("x-cron-secret") ?? new URL(request.url).searchParams.get("secret");
  if (!config.cronSecret || secret !== config.cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  const now = new Date();
  const cutoff = new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60_000);

  const { data: claimed, error } = await admin
    .from("assessment_slots")
    .update({ reminder_sent: true })
    .not("application_id", "is", null)
    .eq("reminder_sent", false)
    .gt("starts_at", now.toISOString())
    .lte("starts_at", cutoff.toISOString())
    .select("id, application_id, teacher_id, starts_at, zoom_join_url, zoom_passcode, zoom_start_url");

  if (error) {
    console.error("[cron/assessment-reminders] claim query failed", error);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }

  let sent = 0;
  for (const slot of await withoutRecordedResult(admin, (claimed ?? []) as DueSlot[])) {
    try {
      await notifyAssessmentReminder(slot);
      sent += 1;
    } catch (err) {
      // The slot is already marked reminder_sent — a delivery failure here
      // means a missed reminder for this one slot, not a retry loop. Logged
      // for visibility; not surfaced as a 500 so the rest of the batch and
      // future polls aren't affected.
      console.error("[cron/assessment-reminders] failed to notify for slot", slot.id, err);
    }
  }

  // Same claim-via-UPDATE pattern, independent flag, wider window — a slot
  // gets both reminders as it approaches, not one or the other. Lead time is
  // admin-editable (Admin -> Settings), not a fixed constant, so a change
  // takes effect on the very next poll with no redeploy needed.
  const { assessmentReminder2hMinutes } = await getSettings();
  const cutoff2h = new Date(now.getTime() + assessmentReminder2hMinutes * 60_000);
  const { data: claimed2h, error: error2h } = await admin
    .from("assessment_slots")
    .update({ reminder_2h_sent: true })
    .not("application_id", "is", null)
    .eq("reminder_2h_sent", false)
    .gt("starts_at", now.toISOString())
    .lte("starts_at", cutoff2h.toISOString())
    .select("id, application_id, starts_at");

  let sent2h = 0;
  if (error2h) {
    console.error("[cron/assessment-reminders] 2h claim query failed", error2h);
  } else {
    for (const slot of await withoutRecordedResult(admin, claimed2h ?? [])) {
      try {
        await notifyAssessmentReminder2h(slot);
        sent2h += 1;
      } catch (err) {
        console.error("[cron/assessment-reminders] failed to send 2h reminder for slot", slot.id, err);
      }
    }
  }

  // Same claim-via-UPDATE pattern again — a teacher's "can't attend" report
  // that nobody reassigned within the admin-configured window gets a second,
  // louder alert instead of sitting silently forever. unavailable_escalated
  // is reset to false by reassignSlotTeacher, so a slot that's reassigned and
  // later re-flagged can escalate again.
  const { unavailableSlotEscalationHours } = await getSettings();
  const reportedBefore = new Date(now.getTime() - unavailableSlotEscalationHours * 3_600_000);
  const { data: claimedEscalations, error: errorEscalation } = await admin
    .from("assessment_slots")
    .update({ unavailable_escalated: true })
    .not("application_id", "is", null)
    .eq("unavailable_reported", true)
    .eq("unavailable_escalated", false)
    .lte("unavailable_reported_at", reportedBefore.toISOString())
    .select("id, application_id, teacher_id, starts_at, unavailable_reported_at");

  let escalated = 0;
  if (errorEscalation) {
    console.error("[cron/assessment-reminders] escalation claim query failed", errorEscalation);
  } else {
    for (const slot of claimedEscalations ?? []) {
      try {
        const hoursSinceReported = Math.round(
          (now.getTime() - new Date(slot.unavailable_reported_at as string).getTime()) / 3_600_000,
        );
        await notifyUnavailableSlotEscalation({ ...slot, hoursSinceReported });
        escalated += 1;
      } catch (err) {
        console.error("[cron/assessment-reminders] failed to send escalation for slot", slot.id, err);
      }
    }
  }

  // Remove slots that passed their start time without ever being booked —
  // an admin-published or teacher-claimed slot nobody booked has no
  // historical value once it's in the past, and these otherwise pile up
  // forever on Admin -> Assessments with nothing useful to show ("Expired",
  // applicant "—"). Booked slots (application_id set) are never touched
  // here regardless of outcome — attended, no-show, or anything else keeps
  // its full history. application_id is null and is_open = true always go
  // together (see book_assessment_slot/release_assessment_slot) — both
  // checked to match the existing idx_slots_open(is_open, starts_at) index.
  const { data: deletedSlots, error: deleteError } = await admin
    .from("assessment_slots")
    .delete()
    .is("application_id", null)
    .eq("is_open", true)
    .lt("starts_at", now.toISOString())
    .select("id");

  let expiredRemoved = 0;
  if (deleteError) {
    console.error("[cron/assessment-reminders] expired slot cleanup failed", deleteError);
  } else {
    expiredRemoved = deletedSlots?.length ?? 0;
  }

  return NextResponse.json({
    ok: true,
    checked: claimed?.length ?? 0,
    reminded: sent,
    checked2h: claimed2h?.length ?? 0,
    reminded2h: sent2h,
    checkedEscalation: claimedEscalations?.length ?? 0,
    escalated,
    expiredRemoved,
  });
}
