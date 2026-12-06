// Dial pad helpers: numbers called from the dial pad (the Recent list), the
// contact name for a number, and cleaning a pasted number.
//
// The Recent list is kept on this phone only and removed at sign-out
// (useAuth), like the saved chats.
import { toE164 } from "@/lib/phone";
import { loadCachedContacts, loadManualContacts } from "@/lib/deviceContacts";

const KEY = "chichat:dialHistory:v1";
const MAX = 50;

export type DialOutcome = "calling" | "answered" | "not_answered" | "failed";

export interface DialEntry {
  /** Stable id, also used to update the entry when the call ends. */
  id: string;
  /** Number in +country form. */
  number: string;
  /** When the call was started (ms since 1970). */
  at: number;
  outcome: DialOutcome;
  /** Talk time in seconds (answered calls). */
  seconds?: number;
}

export function loadDialHistory(): DialEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((e) => e && typeof e.number === "string") : [];
  } catch {
    return [];
  }
}

function save(list: DialEntry[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* storage full or blocked: the list is a convenience only */
  }
}

/** Records a call the moment it is dialled; returns its id. */
export function addDialEntry(number: string, now = Date.now()): string {
  const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  save([{ id, number, at: now, outcome: "calling" }, ...loadDialHistory()]);
  return id;
}

/** Sets how the call went. */
export function finishDialEntry(id: string, outcome: DialOutcome, seconds?: number) {
  save(
    loadDialHistory().map((e) =>
      e.id === id ? { ...e, outcome, ...(seconds && seconds > 0 ? { seconds } : {}) } : e,
    ),
  );
}

export function clearDialHistory() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** The saved contact name for a number, if there is one. */
export function contactNameFor(number: string): string | null {
  const target = toE164(number) ?? number;
  const all = [...(loadCachedContacts() ?? []), ...loadManualContacts()];
  for (const c of all) {
    if (!c?.name) continue;
    if (c.phones?.some((p) => p === target || toE164(p) === target)) return c.name;
  }
  return null;
}

/**
 * A pasted or typed number reduced to what the dial pad can dial: digits,
 * * and #, and a + only at the start. "tel:+971 55-266 8942" becomes
 * "+971552668942".
 */
export function cleanDialText(raw: string): string {
  const text = (raw ?? "").trim().replace(/^tel:/i, "");
  const plus = text.replace(/[^\d+]/g, "").startsWith("+");
  const rest = text.replace(/[^\d*#]/g, "");
  return (plus ? "+" : "") + rest;
}
