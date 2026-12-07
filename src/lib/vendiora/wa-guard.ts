// Vendiora WhatsApp: guard for every AUTOMATIC first contact (welcome kit and bot).
// - STOP: a lead who wrote STOP is never contacted again on WhatsApp (the team can still phone).
// - A lead that has just arrived is written to at once, at any hour: they have just asked to be contacted.
// - Number not connected: nothing is marked as tried, the lead waits and is written to once the number is back.
// - Quiet hours: a first contact that was held back is never sent at night (Europe/Rome, default 08:30–21:00).
//   The Vendiora check (every 2 minutes, see instrumentation.ts) sends it when the window is open.
// - Daily cap: at most WA_DAILY_FIRST_CONTACTS new leads contacted per day (default 40), to protect the number.
// Replies inside a conversation the lead started are not first contacts: they are never held back.
// Any error in the checks means "not now" (fail closed): a held message can be sent later, a ban cannot be undone.
import { addLeadEvent, findLeadsByPhone, listLeadEvents, listLeads } from "@/lib/db/leads";
import { getConversationByLead, getSettings, listMessagesSince } from "@/lib/vendiora/db";
import { waConfigured, waStatus } from "@/lib/vendiora/wa";
import { WELCOME_EVENT_PREFIX, isVendioraCampaignLead } from "@/lib/vendiora/welcome";
import { HOLD, decideFirstContact, distinctContacts, isQuietHours, romeMidnight, type Gate } from "@/lib/vendiora/wa-rules";
import type { Lead } from "@/lib/leads/types";

/** Every lead event written when a lead asks to stop starts with this text: it is also the opt-out marker */
export const WA_OPTOUT_EVENT_PREFIX = "WhatsApp: STOP";

/** Lead events that mean "an automatic first contact was already tried" (sent or failed) */
const ATTEMPT_PREFIXES = [WELCOME_EVENT_PREFIX, "WhatsApp: primo messaggio", "WhatsApp: il bot ha mandato il primo messaggio"];

/** An automatic first contact was already tried for this lead (sent or failed), or it already has a WhatsApp chat */
export async function firstContactTried(leadId: string): Promise<boolean> {
  if ((await listLeadEvents(leadId)).some((e) => ATTEMPT_PREFIXES.some((p) => (e.note || "").startsWith(p)))) return true;
  return !!(await getConversationByLead(leadId));
}

export const dailyCap = (): number => {
  const n = Number(process.env.WA_DAILY_FIRST_CONTACTS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 40;
};

export const quietNow = (now: Date = new Date()): boolean => isQuietHours(now, process.env.WA_SEND_FROM, process.env.WA_SEND_TO);

/** New leads (phone numbers) that got an automatic message since midnight, Rome time */
export async function contactedToday(now: Date = new Date()): Promise<number> {
  return distinctContacts(await listMessagesSince(romeMidnight(now).toISOString()));
}

/** True when any lead with this number wrote STOP */
export async function isOptedOut(phoneE164: string | null | undefined): Promise<boolean> {
  if (!phoneE164) return false;
  for (const l of await findLeadsByPhone(phoneE164)) {
    if ((await listLeadEvents(l.id)).some((e) => (e.note || "").startsWith(WA_OPTOUT_EVENT_PREFIX))) return true;
  }
  return false;
}

export async function markOptedOut(leadId: string, text: string): Promise<void> {
  await addLeadEvent({
    leadId, type: "note", outcome: null, fromStatus: null, toStatus: null,
    note: `${WA_OPTOUT_EVENT_PREFIX}: il lead ha chiesto di non essere più scritto su WhatsApp («${text.slice(0, 60)}»)`,
    actorId: null, actorName: "Bot WhatsApp",
  });
}

/** Lead card note for a first contact that waits for the number. Not in ATTEMPT_PREFIXES: the queue still sends it */
export const WA_WAITING_NOTE =
  "WhatsApp: in attesa, il numero non è collegato. Il messaggio parte da solo quando torna collegato (tra le 8:30 e le 21, entro 20 ore dall'arrivo)";

export async function markWaiting(leadId: string): Promise<void> {
  await addLeadEvent({
    leadId, type: "note", outcome: null, fromStatus: null, toStatus: null,
    note: WA_WAITING_NOTE, actorId: null, actorName: "Bot WhatsApp",
  });
}

/** onArrival: only the intake passes it, for a lead that has just come in (see decideFirstContact) */
export function firstContactGate(lead: Pick<Lead, "phoneE164">, now: Date = new Date(), opts: { onArrival?: boolean } = {}): Promise<Gate> {
  return decideFirstContact(
    {
      quiet: () => quietNow(now),
      optedOut: () => isOptedOut(lead.phoneE164),
      // without a number or a gateway there is nothing to wait for: the welcome kit says why nothing goes out
      connected: async () => !lead.phoneE164 || !waConfigured() || (await waStatus()).status === "connected",
      capReached: async () => (await contactedToday(now)) >= dailyCap(),
    },
    opts.onArrival === true,
  );
}

const ts = (iso: string) => Date.parse(iso) || 0;

/**
 * Leads of the VendiOra campaign whose first contact was held back (daily cap, number not connected): send them now,
 * never at night.
 * Called by the Vendiora check, every 2 minutes. At most `max` per run, so the first contacts are spread out.
 */
export async function runFirstContactQueue(max = 3, now: Date = new Date()): Promise<{ sent: number; waiting: number }> {
  const none = { sent: 0, waiting: 0 };
  if (quietNow(now) || !waConfigured()) return none;
  const settings = await getSettings();
  if (process.env.VENDIORA_WELCOME_ENABLED !== "1" && !settings.bot.enabled && !settings.playbook.enabled) return none;

  const oldest = now.getTime() - 20 * 3600_000; // older than that: a person has surely dealt with it
  const settled = now.getTime() - 90_000; // the intake path is still sending it
  const candidates = (await listLeads({ statuses: ["nuovo"], max: 100 }))
    .filter((l) => isVendioraCampaignLead(l) && l.phoneE164 && !l.firstContactAt && !l.callAttempts && ts(l.createdAt) >= oldest && ts(l.createdAt) <= settled)
    .sort((a, b) => ts(a.createdAt) - ts(b.createdAt));

  let sent = 0;
  let waiting = 0;
  for (const lead of candidates) {
    if (sent >= max) { waiting++; continue; }
    if (await firstContactTried(lead.id)) continue;
    const gate = await firstContactGate(lead, now);
    if (!gate.ok) {
      if (gate.reason === HOLD.stop) continue;
      waiting++;
      if (gate.reason === HOLD.cap || gate.reason === HOLD.offline) break; // the same for every lead after this one
      continue;
    }
    const { onNewLead } = await import("@/lib/vendiora/bot");
    await onNewLead(lead);
    sent++;
  }
  return { sent, waiting };
}
