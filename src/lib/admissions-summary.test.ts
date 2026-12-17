import { test } from "node:test";
import assert from "node:assert/strict";
import { countList, summarizeAdmissions } from "./admissions-summary";
import type { AppStatus } from "./types";

const row = (status: AppStatus, leadSource: string | null, leadSourceOther: string | null = null, withdrawnAt: string | null = null) => ({
  status,
  leadSource,
  leadSourceOther,
  withdrawnAt,
});

test("headline totals use the dashboard's rules", () => {
  const s = summarizeAdmissions([
    row("ENROLLED", "instagram"),
    row("ENROLLED", "instagram", null, "2026-12-01T00:00:00Z"), // withdrawn: not enrolled
    row("AGREEMENT_SENT", "google"),
    row("PAYMENT_PENDING", "referral"),
    row("NEEDS_ADMIN", "referral"),
    row("LEAD_CREATED", null),
  ]);
  assert.deepEqual([s.total, s.enrolled, s.awaitingPayment, s.needsAdmin], [6, 1, 2, 1]);
});

test("status counts follow the pipeline, withdrawn on their own", () => {
  const s = summarizeAdmissions([
    row("ENROLLED", "google"),
    row("LEAD_CREATED", "google"),
    row("LEAD_CREATED", "google"),
    row("REJECTED", "google"),
    row("ENROLLED", "google", null, "2026-12-01T00:00:00Z"),
  ]);
  assert.equal(countList(s.byStatus), "Lead created 2  ·  Enrolled 1  ·  Not eligible 1  ·  Withdrawn 1");
});

test("source counts: most first, typed 'Other' sources merged ignoring case, unknown last", () => {
  const s = summarizeAdmissions([
    row("LEAD_CREATED", "instagram"),
    row("LEAD_CREATED", "instagram"),
    row("LEAD_CREATED", "instagram"),
    row("LEAD_CREATED", null),
    row("LEAD_CREATED", null),
    row("LEAD_CREATED", null),
    row("LEAD_CREATED", null),
    row("LEAD_CREATED", "other", "Sibling"),
    row("LEAD_CREATED", "other", "sibling "),
    row("LEAD_CREATED", "google"),
    row("LEAD_CREATED", "other", null),
  ]);
  assert.equal(countList(s.bySource), "Instagram 3  ·  Sibling 2  ·  Google 1  ·  Other 1  ·  Not recorded 4");
});
