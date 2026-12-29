import { z } from "zod";

const digitCount = (v: string) => v.replace(/\D/g, "").length;
const validPhone = (v: string) => digitCount(v) >= 7 && digitCount(v) <= 15;
const optionalText = z.string().trim().max(120).nullish().transform((v) => v || null);
const optionalPhone = (message: string) =>
  z.string().trim().nullish().transform((v) => v || null).refine((v) => !v || validPhone(v), message);

export const ContactDetailsSchema = z.object({
  application_id: z.string().uuid(),
  parent_name: z.string().trim().min(2, "Parent's name is required").max(120),
  phone: z.string().trim().refine(validPhone, "A valid WhatsApp number is required"),
  email: z.string().trim().email("A valid email is required").or(z.literal("")).transform((v) => v || null),
  father_name: optionalText,
  father_phone: optionalPhone("Father's contact number isn't valid"),
  mother_name: optionalText,
  mother_phone: optionalPhone("Mother's contact number isn't valid"),
});

// PhoneField puts the default country code in front of any number stored
// without a "+", so "919995224466" would be saved back as "+91919995224466"
// just by editing the email. Give it the form it reads correctly.
export function phoneForEditing(stored: string | null): string {
  const value = (stored ?? "").trim();
  const digits = value.replace(/\D/g, "");
  if (value.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}
