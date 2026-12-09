// VendiOra: the automatic WhatsApp follow-ups of the partner's plan («Piano conversione lead Meta», p. 4): «+ 48 ore» invito
// alla call (the plan's case study, made simpler by the partner on 08/12) and «+ 72 ore» ultimo messaggio, to campaign leads
// that got the plan's welcome and have not answered.
// - Off by default: one switch per message in Vendiora settings («Messaggi automatici»). Each one writes only to leads that
//   arrived after it was switched on (`since`), so switching it on never sends a burst to older leads.
// - The plan's stop rule: booked (now or before, also on another card of the same number, or a booked card with the same
//   email or full name), closed as lost, STOP, a call with an answer or recorded by Fathom, any WhatsApp reply.
// - Never with a bracket left: a text with «[…]» still to fill in by hand is not sent to anyone.
// - At most once per number and step: a «in invio» note is written BEFORE the message leaves (no note, no message), and a
//   step with any note is never tried again. A read that fails means "not now".
// - Only from 8:30 to 21:00 (Rome), one per check (every 2 minutes), at least 12 hours apart for the same number.
// Runs from the Vendiora check (instrumentation.ts): main CRM only, playbook off (the playbook has its own reminders).
import { addLeadEvent, findLeadsByPhone, listLeadEvents, listLeads } from "@/lib/db/leads";
import { addMessage, getSettings, listMessages } from "@/lib/vendiora/db";
import { isWaUnsent, waConfigured, waSend, waStatus } from "@/lib/vendiora/wa";
import { quietNow } from "@/lib/vendiora/wa-guard";
import { assignedConsultant } from "@/lib/vendiora/welcome";
import {
  BOOKED_OR_LATER, BOOKING_URL, FOLLOWUP_EVENT_PREFIX, followupNote, goalPhrase, isPlanWelcomeNote, isVendioraCampaignLead, stopReason,
  wasBooked, wasReached,
} from "@/lib/vendiora/contact-plan";
import { followupText, templateGaps } from "@/lib/vendiora/followup-text";
import type { AutomationSettings, LeadFollowupKey } from "@/lib/vendiora/types";
import type { Lead, LeadEvent } from "@/lib/leads/types";

export { FOLLOWUP_EVENT_PREFIX, followupText, templateGaps };

const H = 3_600_000;

export interface FollowupStep { key: LeadFollowupKey; plan: "48h" | "72h"; label: string; afterMs: number; untilMs: number }

/** Each step has one day to leave (the plan's spacing): after that it is skipped, never sent late */
export const FOLLOWUP_STEPS: readonly FollowupStep[] = [
  { key: "leadCaseStudy", plan: "48h", label: "invito alla call", afterMs: 48 * H, untilMs: 72 * H },
  { key: "leadLastMessage", plan: "72h", label: "ultimo messaggio", afterMs: 72 * H, untilMs: 96 * H },
];
/** Between two follow-ups to the same number (one held by the night can leave in the morning, the next one that evening) */
export const FOLLOWUP_MIN_GAP_MS = 12 * H;

// --------------------------------------------------------------------------------------------------- the rule

type Ev = Pick<LeadEvent, "type" | "outcome" | "toStatus" | "note" | "actorName" | "createdAt">;
type Card = Pick<Lead, "id" | "createdAt" | "status" | "line" | "source" | "phoneE164" | "email" | "name" | "formData" | "assignedTo">;

const plainName = (s: string | null | undefined) =>
  (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** A booked card that may be this person under another email or without the number (a Cal.com booking) */
export function sameperson(a: Pick<Lead, "email" | "name">, b: Pick<Lead, "email" | "name">): boolean {
  const ea = (a.email || "").trim().toLowerCase();
  if (ea && ea === (b.email || "").trim().toLowerCase()) return true;
  const na = plainName(a.name);
  return na.split(" ").length >= 2 && na === plainName(b.name);
}

/** The step whose day it is for this lead, if that step is on and the lead arrived after it was switched on */
export function dueStep(lead: Pick<Lead, "createdAt">, s: Pick<AutomationSettings, LeadFollowupKey>, now: number): FollowupStep | null {
  const t0 = Date.parse(lead.createdAt);
  for (const st of FOLLOWUP_STEPS) {
    const cfg = s[st.key];
    if (!cfg.enabled || !cfg.since || t0 < Date.parse(cfg.since)) continue;
    if (now >= t0 + st.afterMs && now < t0 + st.untilMs) return st;
  }
  return null;
}

export type Verdict = { go: true } | { go: false; why: string; wait?: boolean };

/**
 * May this step go to this lead now? Everything it needs is read before: this card's events, the other cards with the same
 * number and their events, the booked cards, the WhatsApp messages of the card and of the number.
 */
export function judge(p: {
  lead: Card;
  step: FollowupStep;
  events: readonly Ev[];
  others: readonly { lead: Card; events: readonly Ev[] }[];
  booked: readonly Card[];
  messages: readonly { direction: string; at: string }[];
  now: number;
}): Verdict {
  const { lead, step, events, others, now } = p;
  if (!isVendioraCampaignLead(lead) || !lead.phoneE164) return { go: false, why: "non è un lead della campagna con numero" };
  // the cadence starts from the plan's welcome: without it (number already written to, no WhatsApp…) a person follows the lead
  if (!events.some((e) => isPlanWelcomeNote(e.note))) return { go: false, why: "il benvenuto del piano non è partito" };
  const all = [events, ...others.map((o) => o.events)].flat();
  if (all.some((e) => (e.note || "").startsWith(followupNote(step.plan)))) return { go: false, why: "già fatto per questo numero" };

  const stop = stopReason(lead, events);
  if (stop) return { go: false, why: `regola di arresto: ${stop}` };
  if (wasBooked(events)) return { go: false, why: "ha prenotato" };
  if (wasReached(events)) return { go: false, why: "c'è una chiamata con risposta" };
  for (const o of others) {
    const r = stopReason(o.lead, o.events);
    if (r === "stop" || r === "prenotazione" || wasBooked(o.events)) return { go: false, why: "regola di arresto su un'altra scheda dello stesso numero" };
  }
  if (p.booked.some((b) => b.id !== lead.id && BOOKED_OR_LATER.includes(b.status) && sameperson(b, lead))) {
    return { go: false, why: "prenotazione su un'altra scheda con la stessa email o lo stesso nome" };
  }
  const t0 = Date.parse(lead.createdAt);
  if (p.messages.some((m) => m.direction === "in" && Date.parse(m.at) >= t0)) return { go: false, why: "ha risposto su WhatsApp" };

  const last = Math.max(0, ...all.filter((e) => (e.note || "").startsWith(FOLLOWUP_EVENT_PREFIX)).map((e) => Date.parse(e.createdAt) || 0));
  if (last && now - last < FOLLOWUP_MIN_GAP_MS) return { go: false, why: "un altro follow-up da poco", wait: true };
  return { go: true };
}

// --------------------------------------------------------------------------------------------------- the run

export interface FollowupDeps {
  settings: () => Promise<Pick<AutomationSettings, LeadFollowupKey>>;
  quiet: (now: Date) => boolean;
  connected: () => Promise<boolean>;
  /** Leads still open (nuovo, da_richiamare) */
  candidates: () => Promise<Card[]>;
  /** Cards booked or further on: a booking under another email or without the number */
  bookedCards: () => Promise<Card[]>;
  eventsOf: (leadId: string) => Promise<Ev[]>;
  sameNumber: (phoneE164: string) => Promise<Card[]>;
  messagesOf: (q: { leadId: string } | { phoneE164: string }) => Promise<{ direction: string; at: string }[]>;
  consultantName: (lead: Card) => Promise<string>;
  saveEvent: (e: { leadId: string; note: string }) => Promise<unknown>;
  saveMessage: (m: { leadId: string; phoneE164: string; text: string; waId: string | null; at: string }) => Promise<unknown>;
  sendText: (phoneE164: string, text: string) => Promise<{ id: string | null }>;
  now: () => Date;
}

export const defaultFollowupDeps: FollowupDeps = {
  settings: async () => (await getSettings()).automations,
  quiet: quietNow,
  connected: async () => waConfigured() && (await waStatus()).status === "connected",
  candidates: () => listLeads({ statuses: ["nuovo", "da_richiamare"], max: 300 }),
  bookedCards: () => listLeads({ statuses: [...BOOKED_OR_LATER], max: 1000 }),
  eventsOf: listLeadEvents,
  sameNumber: findLeadsByPhone,
  messagesOf: (q) => listMessages(q),
  consultantName: assignedConsultant,
  saveEvent: (e) => addLeadEvent({ leadId: e.leadId, type: "note", outcome: null, fromStatus: null, toStatus: null, note: e.note, actorId: null, actorName: "Bot WhatsApp" }),
  saveMessage: (m) => addMessage({ leadId: m.leadId, clientId: null, phoneE164: m.phoneE164, direction: "out", author: "automatico", text: m.text, waId: m.waId, at: m.at }),
  sendText: waSend,
  now: () => new Date(),
};

export type FollowupRun = { sent: number; tried: number; reason?: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : "errore");

/** Called by the Vendiora check every 2 minutes. Never throws: a failed read skips the lead, the next check looks again */
export async function runLeadFollowups(deps: FollowupDeps = defaultFollowupDeps): Promise<FollowupRun> {
  const now = deps.now();
  const t = now.getTime();
  const s = await deps.settings();
  const on = FOLLOWUP_STEPS.filter((st) => s[st.key].enabled && s[st.key].since);
  if (!on.length) return { sent: 0, tried: 0, reason: "spenti" };
  // a text with something still to write by hand is not sent to anyone (the settings show the same check)
  const ready = { ...s };
  for (const st of on) if (templateGaps(s[st.key].text).length) ready[st.key] = { ...s[st.key], enabled: false };
  if (!on.some((st) => ready[st.key].enabled)) return { sent: 0, tried: 0, reason: "testo da completare" };
  if (deps.quiet(now)) return { sent: 0, tried: 0, reason: "fuori orario" };
  if (!(await deps.connected())) return { sent: 0, tried: 0, reason: "WhatsApp non collegato" };

  const leads = (await deps.candidates())
    .filter((l) => isVendioraCampaignLead(l) && l.phoneE164 && dueStep(l, ready, t))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  let booked: Card[] | null = null;

  for (const lead of leads) {
    const step = dueStep(lead, ready, t)!;
    const marker = followupNote(step.plan);
    let text: string;
    try {
      booked ??= await deps.bookedCards();
      const events = await deps.eventsOf(lead.id);
      const others = await Promise.all(
        (await deps.sameNumber(lead.phoneE164!)).filter((o) => o.id !== lead.id).map(async (o) => ({ lead: o, events: await deps.eventsOf(o.id) })),
      );
      const messages = [...(await deps.messagesOf({ leadId: lead.id })), ...(await deps.messagesOf({ phoneE164: lead.phoneE164! }))];
      const v = judge({ lead, step, events, others, booked, messages, now: t });
      if (!v.go) continue;
      const consultant = await deps.consultantName(lead).catch(() => "");
      const f = followupText(ready[step.key].text, { name: lead.name, consultant, goal: goalPhrase(lead), link: BOOKING_URL });
      if (f.gaps.length) {
        // written once: the note also marks the step as tried, so this lead is not looked at again for it
        await deps.saveEvent({ leadId: lead.id, note: `${marker} non inviato: manca ${f.gaps.join(", ")}` });
        continue;
      }
      text = f.text;
    } catch (e) {
      console.error(`[vendiora follow-up] ${lead.id}: controlli non riusciti, riprovo al prossimo giro:`, errText(e));
      continue;
    }

    // claimed before it leaves: if this note cannot be written, nothing is sent
    try {
      await deps.saveEvent({ leadId: lead.id, note: `${marker} in invio (${step.label})` });
    } catch (e) {
      console.error(`[vendiora follow-up] ${lead.id}: nota non scritta, messaggio non inviato:`, errText(e));
      continue;
    }
    try {
      const r = await deps.sendText(lead.phoneE164!, text);
      await deps.saveMessage({ leadId: lead.id, phoneE164: lead.phoneE164!, text, waId: r.id, at: deps.now().toISOString() }).catch(() => null);
      await deps.saveEvent({ leadId: lead.id, note: `${marker} inviato (${step.label}): partito in automatico su WhatsApp` }).catch(() => null);
      return { sent: 1, tried: 1 };
    } catch (e) {
      const why = isWaUnsent(e) ? `WhatsApp non collegato: ${errText(e)}` : errText(e);
      await deps.saveEvent({ leadId: lead.id, note: `${marker} NON inviato (${why}): non verrà riprovato, se serve mandalo a mano` }).catch(() => null);
      return { sent: 0, tried: 1, reason: why };
    }
  }
  return { sent: 0, tried: 0 };
}
