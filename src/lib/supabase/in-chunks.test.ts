import { test } from "node:test";
import assert from "node:assert/strict";
import { selectInChunks } from "./in-chunks";

test("splits a long id list into chunks and joins the rows", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
  const seen: number[] = [];
  const rows = await selectInChunks(ids, async (chunk) => {
    seen.push(chunk.length);
    return { data: chunk.map((id) => ({ id })), error: null };
  });
  assert.deepEqual(seen, [100, 100, 50]);
  assert.equal(rows.length, 250);
});

test("drops duplicate ids and makes no query for an empty list", async () => {
  let calls = 0;
  const query = async (chunk: string[]) => {
    calls += 1;
    return { data: chunk.map((id) => ({ id })), error: null };
  };
  assert.deepEqual(await selectInChunks(["a", "a", "b"], query), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(await selectInChunks([], query), []);
  assert.equal(calls, 1);
});

test("a failed chunk is skipped, the others still return", async () => {
  const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
  const rows = await selectInChunks(ids, async (chunk) =>
    chunk[0] === "id-0" ? { data: null, error: { message: "URI too long" } } : { data: chunk.map((id) => ({ id })), error: null },
  );
  assert.equal(rows.length, 50);
});
