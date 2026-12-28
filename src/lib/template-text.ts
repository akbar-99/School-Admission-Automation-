// Free text (e.g. a teacher's remarks) as one WhatsApp template value. Meta
// rejects the whole message if a value has line breaks, tabs or a long run of
// spaces, or if the message grows past 1024 characters.
export function templateText(text: string, max = 400): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : line;
}
