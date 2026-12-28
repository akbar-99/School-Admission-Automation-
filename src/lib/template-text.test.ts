import { test } from "node:test";
import assert from "node:assert/strict";
import { templateText } from "./template-text";

test("line breaks, tabs and long gaps become single spaces", () => {
  assert.equal(templateText("  Speaking:\n- practise daily\t\r\n\n     Reading is good "), "Speaking: - practise daily Reading is good");
});

test("long remarks are cut to the limit, short ones kept whole", () => {
  assert.equal(templateText("abc", 3), "abc");
  assert.equal(templateText("abcdef", 4), "abc…");
  assert.equal([...templateText("മ".repeat(900))].length, 400);
});
