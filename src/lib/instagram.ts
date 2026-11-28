import "server-only";
import { config } from "@/lib/config";

// Sends a real Instagram DM reply via the Send API. Never throws — a boundary
// function like src/lib/zoom.ts, so a failure surfaces as a typed result the
// caller can show the rep, not a crash.
//
// Tries a normal reply first (works within Instagram's standard ~24h window,
// needs no special permission). If that's rejected — most commonly because
// the window closed — retries once with the HUMAN_AGENT message tag, which
// extends the window to 7 days. Every reply here genuinely is typed by a
// real staff member, never a bot, so the tag is honest — but Meta rejects it
// outright until the "Human Agent" App Review is approved (confirmed: it
// returns "your use of this endpoint must be reviewed and approved"), so the
// retry silently falls through to the original error until that happens.
// Once approved, the extended window starts working with no code change.
export async function sendInstagramMessage(
  igsid: string,
  text: string,
): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  const plain = await attemptSend(igsid, text, false);
  if (plain.ok) return plain;

  const tagged = await attemptSend(igsid, text, true);
  return tagged.ok ? tagged : plain;
}

async function attemptSend(
  igsid: string,
  text: string,
  useHumanAgentTag: boolean,
): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(
      `https://graph.instagram.com/v20.0/me/messages?access_token=${encodeURIComponent(config.notifications.instagramToken)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { id: igsid },
          message: { text },
          ...(useHumanAgentTag ? { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" } : {}),
        }),
      },
    );
    const json = (await res.json()) as { message_id?: string; error?: { message?: string } };
    if (!res.ok) {
      return { ok: false, error: json.error?.message ?? `Instagram send failed (${res.status})` };
    }
    return { ok: true, messageId: json.message_id ?? "" };
  } catch (err) {
    console.error("[instagram] send failed", err);
    return { ok: false, error: err instanceof Error ? err.message : "Instagram send failed" };
  }
}

export type InstagramProfileLookup =
  | { ok: true; name: string | null; username: string | null }
  // tokenInvalid: Meta rejected the access token itself (OAuth error 190) —
  // almost always INSTAGRAM_TOKEN reaching its 60-day expiry. Every lookup
  // and every reply sent from this app fails until it's renewed.
  | { ok: false; error: string; tokenInvalid: boolean };

// Looks up an Instagram sender's display name and @username. Never throws.
// A failure is logged with Meta's own reason (never the token) — it used to
// fail silently, which hid an expired token behind "Instagram enquiry".
export async function fetchInstagramProfile(igsid: string): Promise<InstagramProfileLookup> {
  if (!config.notifications.instagramToken) {
    return { ok: false, error: "INSTAGRAM_TOKEN is not set", tokenInvalid: true };
  }
  try {
    const res = await fetch(
      `https://graph.instagram.com/v20.0/${encodeURIComponent(igsid)}?fields=name,username&access_token=${encodeURIComponent(config.notifications.instagramToken)}`,
      // The webhook must answer Meta within a few seconds, and the enquiry
      // list waits on this too — never let a slow lookup hold either up.
      { signal: AbortSignal.timeout(5000) },
    );
    const json = (await res.json().catch(() => ({}))) as {
      name?: string;
      username?: string;
      error?: { message?: string; code?: number };
    };
    if (!res.ok || json.error) {
      const error = json.error?.message ?? `HTTP ${res.status}`;
      console.error(`[instagram] profile lookup failed (${res.status}): ${error}`);
      return { ok: false, error, tokenInvalid: json.error?.code === 190 };
    }
    return { ok: true, name: json.name?.trim() || null, username: json.username?.trim() || null };
  } catch (err) {
    console.error("[instagram] profile lookup failed", err);
    return { ok: false, error: err instanceof Error ? err.message : "network error", tokenInvalid: false };
  }
}
