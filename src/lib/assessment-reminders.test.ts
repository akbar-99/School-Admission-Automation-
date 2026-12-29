import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutRecordedResult } from "./assessment-reminders";

type Client = Parameters<typeof withoutRecordedResult>[0];
const client = (result: { data: unknown; error: unknown }) =>
  ({ from: () => ({ select: () => ({ in: async () => result }) }) }) as unknown as Client;

const slots = [
  { id: "s1", application_id: "a1" },
  { id: "s2", application_id: "a2" },
];

test("a slot whose result is already recorded gets no reminder", async () => {
  const left = await withoutRecordedResult(client({ data: [{ application_id: "a1" }], error: null }), slots);
  assert.deepEqual(left.map((s) => s.id), ["s2"]);
});

test("slots with no result yet are all reminded", async () => {
  assert.deepEqual(await withoutRecordedResult(client({ data: [], error: null }), slots), slots);
});

test("a failed lookup doesn't stop the reminders", async (t) => {
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await withoutRecordedResult(client({ data: null, error: { message: "down" } }), slots), slots);
});
