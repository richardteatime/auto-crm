// Vendiora WhatsApp: pure rules (no imports, so they can be tested on their own).
// The dedicated number runs on an unofficial gateway (Baileys): WhatsApp can block it. So automatic first
// contacts have a daily cap, delayed ones also respect quiet hours, and a lead who writes STOP is never written to again.

const TZ = "Europe/Rome";

/** Lower case, no accents, only letters and digits separated by single spaces */
export function normalizeText(t: string): string {
  return (t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Whole messages that mean "stop writing to me" */
const OPT_OUT_EXACT = new Set([
  "stop", "stop grazie", "stop per favore", "stop messaggi", "stop a tutto",
  "basta", "basta cosi", "basta grazie", "basta per favore", "basta messaggi",
  "annulla", "unsubscribe", "cancellami", "disiscrivimi", "rimuovimi",
]);

/** Phrases that mean it anywhere inside a short message */
const OPT_OUT_PHRASES = [
  "non scrivermi", "non mi scrivere", "non scrivetemi", "non scrivermi piu", "non scrivetemi piu",
  "non contattarmi", "non mi contattare", "non contattatemi",
  "non voglio essere contattat", "non voglio piu essere contattat",
  "non voglio ricevere", "non voglio piu ricevere",
  "non mandarmi", "non inviarmi",
  "smetti di scrivermi", "smettila di scrivermi", "smettete di scrivermi",
  "togli il mio numero", "cancella il mio numero", "elimina il mio numero", "rimuovi il mio numero",
  "cancellami dalla lista", "disiscrivimi",
];

/** True when the message asks not to be written to any more. Long messages are answers, not a STOP. */
export function isOptOutText(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  if (OPT_OUT_EXACT.has(t)) return true;
  if (t.split(" ").length > 14) return false;
  return OPT_OUT_PHRASES.some((p) => t.includes(p));
}

export interface RomeParts { y: number; m: number; d: number; hour: number; minute: number }

export function romeParts(date: Date): RomeParts {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hour: Number(p.hour), minute: Number(p.minute) };
}

/** "08:30" → minutes after midnight; a bad value gives the fallback */
export function parseHm(value: string | undefined, fallbackMinutes: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((value || "").trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 24 && min < 60 ? h * 60 + min : fallbackMinutes;
}

/** Outside the sending window (default 08:30–21:00, Rome time) */
export function isQuietHours(now: Date, from?: string, to?: string): boolean {
  const p = romeParts(now);
  const mins = p.hour * 60 + p.minute;
  return mins < parseHm(from, 8 * 60 + 30) || mins >= parseHm(to, 21 * 60);
}

/** The instant of today's 00:00 in Rome. Rome is 1 hour (winter) or 2 hours (summer) ahead of UTC: try both, keep the one that is exactly 00:00 */
export function romeMidnight(now: Date): Date {
  const p = romeParts(now);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, 0, 0, 0);
  for (const hours of [1, 2]) {
    const c = new Date(asUtc - hours * 3600_000);
    const q = romeParts(c);
    if (q.y === p.y && q.m === p.m && q.d === p.d && q.hour === 0 && q.minute === 0) return c;
  }
  return new Date(asUtc - 3600_000);
}

/** Why an automatic first contact does not go out now */
export const HOLD = {
  night: "fuori orario",
  stop: "ha scritto STOP",
  offline: "WhatsApp non collegato",
  cap: "tetto giornaliero raggiunto",
} as const;

export type Gate = { ok: true } | { ok: false; reason: (typeof HOLD)[keyof typeof HOLD] };

export interface FirstContactChecks {
  quiet: () => boolean;
  optedOut: () => Promise<boolean>;
  /** false = the message cannot leave now because the number is not connected */
  connected: () => Promise<boolean>;
  capReached: () => Promise<boolean>;
}

/**
 * May the first automatic message go out now? A lead that has just arrived (onArrival) is answered at once, at any
 * hour: they have just asked to be contacted. Quiet hours only hold the delayed sends (the queue).
 * STOP, a disconnected number and the daily cap always apply.
 */
export async function decideFirstContact(c: FirstContactChecks, onArrival: boolean): Promise<Gate> {
  if (!onArrival && c.quiet()) return { ok: false, reason: HOLD.night };
  if (await c.optedOut()) return { ok: false, reason: HOLD.stop };
  if (!(await c.connected())) return { ok: false, reason: HOLD.offline };
  if (await c.capReached()) return { ok: false, reason: HOLD.cap };
  return { ok: true };
}

/** Messages from a lead closer than this to each other are one reply: one alert */
export const REPLY_GAP_MS = 30 * 60_000;

/**
 * Does this incoming message open a new reply? Yes if the lead had not written in the half hour before it, or if
 * what they wrote just before was a STOP: its alert must not swallow what comes right after.
 * Same time (WhatsApp counts in seconds): only the lower id counts as earlier, so two messages handled together
 * never silence each other.
 */
export function opensReply(history: { id: string; direction: string; at: string; text: string }[], saved: { id: string; at: string }): boolean {
  const t = Date.parse(saved.at);
  let previous: { id: string; u: number; text: string } | null = null;
  for (const m of history) {
    const u = Date.parse(m.at);
    if (m.direction !== "in" || m.id === saved.id || u > t || (u === t && m.id > saved.id)) continue;
    if (!previous || u > previous.u || (u === previous.u && m.id > previous.id)) previous = { id: m.id, u, text: m.text };
  }
  return !previous || previous.u <= t - REPLY_GAP_MS || isOptOutText(previous.text);
}

/** Leads (phone numbers) that got an automatic message: the welcome kit or the bot */
export function distinctContacts(messages: { direction: string; author: string | null; phoneE164: string | null }[]): number {
  const phones = new Set<string>();
  for (const m of messages) {
    if (m.direction === "out" && (m.author === "welcome" || m.author === "bot") && m.phoneE164) phones.add(m.phoneE164);
  }
  return phones.size;
}
