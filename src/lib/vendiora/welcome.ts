// Vendiora: first WhatsApp message to every lead that comes in from the Meta campaign, as the partner's plan says
// («Piano conversione lead Meta», p. 2): the consultant the lead is assigned to introduces themself and proposes two
// real free times for a short call, read from Cal.com when the message leaves.
// The PDF guide no longer goes with it (neither the ads nor the form promise it): it is sent when the lead books the
// call (Cal.com webhook → sendGuideAfterBooking).
// Off unless VENDIORA_WELCOME_ENABLED=1. Never throws: the lead intake and the Cal.com webhook must not fail because of WhatsApp.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { users } from "@/lib/appwrite";
import { addLeadEvent, findLeadsByPhone, listLeadEvents } from "@/lib/db/leads";
import { addMessage, getSettings } from "@/lib/vendiora/db";
import { isWaUnsent, waConfigured, waSend, waSendDocument } from "@/lib/vendiora/wa";
import type { Lead } from "@/lib/leads/types";

export const GUIDE_FILE = "VendiOra_Guida_ai_percorsi.pdf";
export const GUIDE_CAPTION = "VendiOra · Guida ai percorsi";
/** Per chi dice di avere già uno store che vende poco: percorso «Scale» (6 settimane), senza prezzi */
export const GUIDE_SCALE_FILE = "VendiOra_Guida_Scale.pdf";
export const GUIDE_SCALE_CAPTION = "VendiOra · Percorso Scale";
export type WelcomeVariant = "base" | "scale";
/** Every lead event written by sendWelcomeKit starts with this text: it is also the "already sent" marker */
export const WELCOME_EVENT_PREFIX = "WhatsApp: benvenuto";
/** Every lead event written by sendGuideAfterBooking starts with this text: it is also the "already sent" marker */
export const GUIDE_EVENT_PREFIX = "WhatsApp: guida PDF";
/** Same text as WA_OPTOUT_EVENT_PREFIX in wa-guard.ts (not imported from there: wa-guard imports this module) */
const OPTOUT_EVENT_PREFIX = "WhatsApp: STOP";

/** Cal.com event the two proposed times are read from: «Call conoscitiva VendiOra» (30 min, Google Meet, Leo's calendar) */
export const CALL_EVENT = { user: "vendiora-call", slug: "call" } as const;
/** At least this long between the message and the first proposed time, and between the two times */
export const SLOT_NOTICE_MS = 2 * 3600_000;
const LUNCH: readonly [number, number] = [12 * 60 + 30, 14 * 60 + 30]; // «in pausa pranzo»: 12:30–14:00
const EVENING: readonly [number, number] = [18 * 60, 20 * 60]; // «verso sera»: 18:00–19:30
const DAY_MS = 86_400_000;
const WEEKDAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

/** First name, or "" when there is no real name (the intake puts the email or the phone there) */
export function welcomeFirstName(name: string | null | undefined): string {
  const n = (name || "").trim();
  if (!n || n.includes("@") || /\d{3,}/.test(n) || /^senza nome$/i.test(n)) return "";
  const first = n.split(/\s+/)[0];
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/** minuscolo, senza accenti, solo lettere e cifre separate da spazi: «ho_già_uno_store,_ma_vendo_poco» → «ho gia uno store ma vendo poco» */
function plain(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Chi nel modulo risponde «Ho già uno store, ma vendo poco» (domanda «punto di partenza» del modulo Meta;
 * «partenza» nella landing) riceve la guida per chi ha già uno store, non quella per chi parte da zero.
 * «Ho già un'idea di prodotto» o «da zero» NON contano.
 */
export function hasExistingStore(lead: Pick<Lead, "formData">): boolean {
  if (!lead.formData) return false;
  let data: Record<string, unknown>;
  try {
    const o = JSON.parse(lead.formData) as unknown;
    if (!o || typeof o !== "object") return false;
    data = o as Record<string, unknown>;
  } catch {
    return false;
  }
  return Object.entries(data).some(([k, v]) => {
    if (typeof v !== "string" || !/(partenza|situazione)/.test(plain(k))) return false;
    return /\bgia (uno |un )?(store|e commerce|ecommerce|negozio|shop)\b/.test(plain(v));
  });
}

// ---------------------------------------------------------------------------------------------- free times (Rome)

const ROME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** Wall clock in Rome: date "YYYY-MM-DD", minutes since midnight, "H:MM" */
function rome(t: number): { date: string; min: number; hm: string } {
  const p = Object.fromEntries(ROME.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, min: h * 60 + Number(p.minute), hm: `${h}:${p.minute}` };
}

const dayNumber = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};

/** «oggi», «domani», else the weekday: the proposed times are at most 6 days ahead */
function dayLabel(date: string, today: string): string {
  const diff = dayNumber(date) - dayNumber(today);
  if (diff === 0) return "oggi";
  if (diff === 1) return "domani";
  return WEEKDAYS[new Date(dayNumber(date) * DAY_MS).getUTCDay()];
}

/**
 * Two free times to propose, earliest first, like the plan's «oggi alle 12:30 oppure alle 18:00»: the first free one in
 * the lunch break and the first free one in the evening, at least 2 hours from now. When one of the two is missing, the
 * earliest other free time at least 2 hours apart. Fewer than two: [] (the message then asks «pausa pranzo o verso sera»).
 */
export function pickSlots(starts: string[], now: Date): string[] {
  const from = now.getTime() + SLOT_NOTICE_MS;
  const free = starts
    .map((s) => ({ s, t: Date.parse(s) }))
    .filter((x) => Number.isFinite(x.t) && x.t >= from)
    .sort((a, b) => a.t - b.t);
  const firstIn = ([lo, hi]: readonly [number, number]) => free.find((x) => { const m = rome(x.t).min; return m >= lo && m < hi; });
  const picked = [firstIn(LUNCH), firstIn(EVENING)].filter((x): x is { s: string; t: number } => !!x);
  for (const x of free) {
    if (picked.length >= 2) break;
    if (picked.every((p) => Math.abs(p.t - x.t) >= SLOT_NOTICE_MS)) picked.push(x);
  }
  return picked.length >= 2 ? picked.sort((a, b) => a.t - b.t).slice(0, 2).map((x) => x.s) : [];
}

/** «oggi alle 12:30 oppure alle 18:00», «oggi alle 18:00 oppure domani alle 12:30», «lunedì alle 12:30 oppure alle 18:00» */
export function slotPhrase(slots: string[], now: Date): string {
  const today = rome(now.getTime()).date;
  const [a, b] = slots.map((s) => rome(Date.parse(s)));
  const first = `${dayLabel(a.date, today)} alle ${a.hm}`;
  return a.date === b.date ? `${first} oppure alle ${b.hm}` : `${first} oppure ${dayLabel(b.date, today)} alle ${b.hm}`;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("it-IT", { timeZone: "Europe/Rome", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Free start times of CALL_EVENT from today to 6 days ahead, from Cal.com's public slots API (no key needed) */
export async function calFreeSlots(now: Date): Promise<string[]> {
  const u = new URL("https://api.cal.com/v2/slots");
  u.searchParams.set("username", CALL_EVENT.user);
  u.searchParams.set("eventTypeSlug", CALL_EVENT.slug);
  u.searchParams.set("start", rome(now.getTime()).date);
  u.searchParams.set("end", rome(now.getTime() + 6 * DAY_MS).date);
  u.searchParams.set("timeZone", "Europe/Rome");
  const r = await fetch(u, { headers: { "cal-api-version": "2024-09-04" }, cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!r.ok) throw new Error(`Cal.com ha risposto ${r.status}`);
  const j = (await r.json()) as { data?: Record<string, unknown> };
  return Object.values(j.data ?? {})
    .flatMap((day) => (Array.isArray(day) ? day : []))
    .map((x) => (x as { start?: unknown } | null)?.start)
    .filter((s): s is string => typeof s === "string");
}

/** First name of the person the lead is assigned to; else the «referente» in the Vendiora bot settings; else "" */
async function assignedConsultant(lead: Pick<Lead, "assignedTo">): Promise<string> {
  if (lead.assignedTo) {
    const n = await users.get(lead.assignedTo).then((u) => welcomeFirstName(u.name), () => "");
    if (n) return n;
  }
  return getSettings().then((s) => welcomeFirstName(s.bot.handoffName), () => "");
}

// ---------------------------------------------------------------------------------------------- messages

/** The plan's message, word for word. Without a consultant or free times it keeps the same shape (p. 3 for the times) */
export function welcomeText(p: { name?: string | null; consultant?: string | null; times?: string | null }): string {
  const nome = welcomeFirstName(p.name);
  const chi = welcomeFirstName(p.consultant);
  return [
    `Ciao${nome ? ` ${nome}` : ""}! ${chi ? `Sono ${chi} del team VendiOra.` : "Ti scrivo dal team VendiOra."}`,
    "Ho ricevuto la tua candidatura per il progetto eCommerce. Vorrei approfondire un paio di aspetti per capire se possiamo aiutarti concretamente a partire.",
    `Possiamo sentirci per una breve chiamata conoscitiva gratuita? Ti è più comodo ${p.times || "in pausa pranzo o verso sera"}?`,
  ].join("\n\n");
}

/** Leads of the VendiOra Meta campaign: e-commerce line, from the Meta form or the landing (not manual entries or bookings) */
export function isVendioraCampaignLead(lead: Pick<Lead, "line" | "source">): boolean {
  return lead.line === "ecommerce" && (lead.source === "meta_form" || lead.source === "landing");
}

export interface WelcomeDeps {
  enabled: () => boolean;
  configured: () => boolean;
  sendText: typeof waSend;
  sendDoc: typeof waSendDocument;
  readGuide: (file: string) => Promise<Buffer>;
  saveMessage: typeof addMessage;
  saveEvent: typeof addLeadEvent;
  otherLeadsWithPhone: (phoneE164: string) => Promise<Pick<Lead, "id">[]>;
  eventsOf: (leadId: string) => Promise<{ note: string | null }[]>;
  consultantName: (lead: Lead) => Promise<string>;
  freeSlots: (now: Date) => Promise<string[]>;
  now: () => string;
}

export const defaultDeps: WelcomeDeps = {
  enabled: () => process.env.VENDIORA_WELCOME_ENABLED === "1",
  configured: waConfigured,
  sendText: waSend,
  sendDoc: waSendDocument,
  readGuide: (file) => readFile(path.join(process.cwd(), "public", "vendiora", file)),
  saveMessage: addMessage,
  saveEvent: addLeadEvent,
  otherLeadsWithPhone: findLeadsByPhone,
  eventsOf: listLeadEvents,
  consultantName: assignedConsultant,
  freeSlots: calFreeSlots,
  now: () => new Date().toISOString(),
};

const msg = (e: unknown) => (e instanceof Error ? e.message : "errore");

const noteFor = (deps: WelcomeDeps, leadId: string) => (text: string) =>
  deps.saveEvent({ leadId, type: "note", outcome: null, fromStatus: null, toStatus: null, note: text, actorId: null, actorName: "Bot WhatsApp" }).catch(() => {});

export async function sendWelcomeKit(lead: Lead, deps: WelcomeDeps = defaultDeps): Promise<{ sent: boolean; reason?: string; offline?: boolean }> {
  if (!deps.enabled()) return { sent: false, reason: "benvenuto spento" };
  if (!isVendioraCampaignLead(lead)) return { sent: false, reason: "non è una lead della campagna VendiOra" };
  const note = noteFor(deps, lead.id);
  try {
    if (!deps.configured()) return { sent: false, reason: "WhatsApp non configurato" };
    if (!lead.phoneE164) {
      await note(`${WELCOME_EVENT_PREFIX} NON inviato: il lead non ha un numero valido`);
      return { sent: false, reason: "il lead non ha un numero valido" };
    }
    // the same person may fill the form twice: one welcome per phone number
    for (const other of (await deps.otherLeadsWithPhone(lead.phoneE164)).filter((l) => l.id !== lead.id)) {
      if ((await deps.eventsOf(other.id)).some((e) => (e.note || "").startsWith(WELCOME_EVENT_PREFIX))) {
        await note(`${WELCOME_EVENT_PREFIX} non inviato: questo numero l'ha già ricevuto (altro lead)`);
        return { sent: false, reason: "già inviato a questo numero" };
      }
    }

    const now = new Date(deps.now());
    const [consultant, offer] = await Promise.all([
      deps.consultantName(lead).catch(() => ""),
      deps.freeSlots(now).then(
        (starts) => {
          const two = pickSlots(starts, now);
          return two.length
            ? { times: slotPhrase(two, now), slots: two, why: "" }
            : { times: null, slots: [], why: "su Cal.com non ci sono due orari liberi nei prossimi giorni" };
        },
        (e: unknown) => ({ times: null, slots: [] as string[], why: `Cal.com non ha risposto: ${msg(e)}` }),
      ),
    ]);
    const text = welcomeText({ name: lead.name, consultant, times: offer.times });
    const first = await deps.sendText(lead.phoneE164, text);
    await deps.saveMessage({ leadId: lead.id, clientId: null, phoneE164: lead.phoneE164, direction: "out", author: "welcome", text, waId: first.id, at: deps.now() }).catch(() => null);
    // the guide goes only when the Cal.com webhook can match the booking to this lead (attendee email, see calcom.ts)
    const book = `Se risponde, prenota tu la call su cal.com/${CALL_EVENT.user}/${CALL_EVENT.slug} con l'email del lead: così parte da sola la guida PDF`;
    await note(
      offer.times
        ? `${WELCOME_EVENT_PREFIX} inviato: proposti ${offer.times} (${offer.slots.map(when).join(" e ")}), orari liberi su Cal.com ma NON prenotati. ${book}`
        : `${WELCOME_EVENT_PREFIX} inviato senza orari (${offer.why}): chiesto se preferisce la pausa pranzo o la sera. ${book}`,
    );
    return { sent: true };
  } catch (e) {
    console.error("[vendiora welcome]", msg(e));
    // number not connected or gateway never reached: nothing left, so no "already tried" note and the queue sends it later
    if (isWaUnsent(e)) return { sent: false, reason: msg(e), offline: true };
    await note(`${WELCOME_EVENT_PREFIX} NON inviato (${msg(e)})`);
    return { sent: false, reason: msg(e) };
  }
}

/** The guide already went to this number (or was tried): after a booking, or with the old welcome (text + guide together) */
const guideWent = (n: string) => n.startsWith(GUIDE_EVENT_PREFIX) || (n.startsWith(WELCOME_EVENT_PREFIX) && /e guida PDF( «Scale»)? inviati/.test(n));

/**
 * After the lead books the call on Cal.com (calcom.ts, lead-booked): the PDF guide, once per phone number. The base guide,
 * or the «Scale» one for whoever already has a store. Never after STOP, never twice (also counting the old welcome, which
 * sent it straight away, and a booking that is moved). No retry: when it fails the lead card says so.
 */
export async function sendGuideAfterBooking(lead: Lead, deps: WelcomeDeps = defaultDeps): Promise<{ sent: boolean; reason?: string }> {
  if (!deps.enabled()) return { sent: false, reason: "benvenuto spento" };
  if (!isVendioraCampaignLead(lead)) return { sent: false, reason: "non è una lead della campagna VendiOra" };
  const phone = lead.phoneE164;
  if (!phone) return { sent: false, reason: "il lead non ha un numero valido" };
  const note = noteFor(deps, lead.id);
  try {
    if (!deps.configured()) return { sent: false, reason: "WhatsApp non configurato" };
    const ids = new Set([lead.id, ...(await deps.otherLeadsWithPhone(phone)).map((l) => l.id)]);
    const notes = (await Promise.all([...ids].map((id) => deps.eventsOf(id)))).flat().map((e) => e.note || "");
    if (notes.some((n) => n.startsWith(OPTOUT_EVENT_PREFIX))) return { sent: false, reason: "ha scritto STOP" };
    if (notes.some(guideWent)) return { sent: false, reason: "guida già inviata a questo numero" };

    const scale = hasExistingStore(lead);
    const file = scale ? GUIDE_SCALE_FILE : GUIDE_FILE;
    const data = await deps.readGuide(file);
    const doc = await deps.sendDoc(phone, { data, fileName: file, mimetype: "application/pdf", caption: scale ? GUIDE_SCALE_CAPTION : GUIDE_CAPTION });
    await deps.saveMessage({ leadId: lead.id, clientId: null, phoneE164: phone, direction: "out", author: "welcome", text: `[Documento] ${file}`, waId: doc.id, at: deps.now() }).catch(() => null);
    await note(scale ? `${GUIDE_EVENT_PREFIX} «Scale» inviata dopo la prenotazione della call (ha già uno store)` : `${GUIDE_EVENT_PREFIX} inviata dopo la prenotazione della call`);
    return { sent: true };
  } catch (e) {
    console.error("[vendiora guida]", msg(e));
    await note(`${GUIDE_EVENT_PREFIX} NON inviata dopo la prenotazione (${msg(e)}): se serve, mandala a mano`);
    return { sent: false, reason: msg(e) };
  }
}
