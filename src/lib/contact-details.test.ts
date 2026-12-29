import assert from "node:assert/strict";
import { test } from "node:test";
import { ContactDetailsSchema, phoneForEditing } from "./contact-details";

const base = {
  application_id: "3f0b6f0e-6a55-4d0c-9a53-0c1d5a1f7a11",
  parent_name: "Test Parent",
  phone: "+919876543210",
  email: "parent@example.com",
};

test("a stored number never gets a second country code", () => {
  assert.equal(phoneForEditing("919876543210"), "+919876543210");
  assert.equal(phoneForEditing("+91 98765 43210"), "+919876543210");
  assert.equal(phoneForEditing("00971501234567"), "+971501234567");
  assert.equal(phoneForEditing("098765 43210"), "9876543210");
  assert.equal(phoneForEditing("9876543210"), "9876543210");
  assert.equal(phoneForEditing(null), "");
});

test("a lead has no father/mother fields yet, and the email can be blank", () => {
  const r = ContactDetailsSchema.parse({ ...base, email: "", father_name: null, father_phone: null });
  assert.equal(r.email, null);
  assert.equal(r.father_phone, null);
});

test("wrong numbers and emails are refused", () => {
  assert.equal(ContactDetailsSchema.safeParse({ ...base, phone: "" }).success, false);
  assert.equal(ContactDetailsSchema.safeParse({ ...base, phone: "+9112" }).success, false);
  assert.equal(ContactDetailsSchema.safeParse({ ...base, email: "abc" }).success, false);
  assert.equal(ContactDetailsSchema.safeParse({ ...base, mother_phone: "+9112" }).success, false);
});
