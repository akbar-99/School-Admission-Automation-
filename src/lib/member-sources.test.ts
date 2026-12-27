import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMemberSources, sourceKey } from "./member-sources";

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
