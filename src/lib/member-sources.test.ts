import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMemberSources, computeMemberTemperatures, sourceKey } from "./member-sources";

const r = (lead_source: string | null) => ({ lead_source });

test("splits leads and admissions by source, most leads first", () => {
  const out = computeMemberSources(
    [r("referral"), r("instagram"), r("instagram"), r("instagram"), r("referral"), r("google")],
    [r("referral"), r("instagram")],
  );
  assert.deepEqual(out, [
    { source: "instagram", label: "Instagram", leads: 3, admitted: 1 },
    { source: "referral", label: "Referral", leads: 2, admitted: 1 },
    { source: "google", label: "Google", leads: 1, admitted: 0 },
  ]);
});

test("missing and unlisted sources are counted together, so totals still add up", () => {
  const out = computeMemberSources([r(null), r("old_channel"), r("other")], [r(null)]);
  assert.deepEqual(out, [
    { source: "unknown", label: "Not recorded", leads: 2, admitted: 1 },
    { source: "other", label: "Other", leads: 1, admitted: 0 },
  ]);
  assert.equal(sourceKey("old_channel"), "unknown");
});

test("no leads gives no sources", () => {
  assert.deepEqual(computeMemberSources([], []), []);
});

test("splits leads by temperature, override first, unscored on its own line", () => {
  const hot = { lead_temperature: "HOT" as const };
  const coldMadeWarm = { lead_temperature: "COLD" as const, lead_temperature_override: "WARM" as const };
  assert.deepEqual(computeMemberTemperatures([hot, hot, coldMadeWarm, {}], [hot, coldMadeWarm]), [
    { source: "HOT", label: "Hot", leads: 2, admitted: 1 },
    { source: "WARM", label: "Warm", leads: 1, admitted: 1 },
    { source: "COLD", label: "Cold", leads: 0, admitted: 0 },
    { source: "NOT_SCORED", label: "Not scored", leads: 1, admitted: 0 },
  ]);
  assert.equal(computeMemberTemperatures([hot], []).length, 3);
});
