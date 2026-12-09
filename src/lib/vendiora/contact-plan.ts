// VendiOra: the partner's plan «Piano conversione lead Meta» as data the lead page shows to whoever calls the lead:
// the call script (p. 2), the message for leads already acquired (p. 3), the follow-up cadence and its stop rule (p. 4).
// The plan's texts are copied word for word: only the bracketed fields get the lead's data. Nothing here sends anything.
// Pure module (no server imports): the lead page imports it in the browser, welcome.ts and the leads page on the server.
import { OUTCOME_CONFIG, isCallOutcome, type Lead, type LeadEvent, type LeadStatus } from "@/lib/leads/types";

const MIN = 60_000;
const H = 60 * MIN;

/** Cal.com event the two proposed times are read from: «Call conoscitiva VendiOra» (30 min, Google Meet, Leo's calendar) */
export const CALL_EVENT = { user: "vendiora-call", slug: "call" } as const;
/** Page where the call is booked (the welcome's note and the lead page point here) */
export const BOOKING_URL = `https://cal.com/${CALL_EVENT.user}/${CALL_EVENT.slug}`;
/** Every lead event written by the welcome starts with this text: it is also the "already sent" marker */
export const WELCOME_EVENT_PREFIX = "WhatsApp: benvenuto";
/** Same text as WA_OPTOUT_EVENT_PREFIX in wa-guard.ts: the lead wrote STOP */
export const OPTOUT_EVENT_PREFIX = "WhatsApp: STOP";
/** Every lead event written by the automatic follow-ups (followups.ts) starts with this text */
export const FOLLOWUP_EVENT_PREFIX = "WhatsApp: follow-up";
/** «WhatsApp: follow-up +48 ore»: the start of every note about that step; any of them means "already tried" */
export const followupNote = (step: "48h" | "72h") => `${FOLLOWUP_EVENT_PREFIX} +${step === "48h" ? 48 : 72} ore`;
/** The automatic message of that step left (not only claimed or failed) */
export function followupSent(events: readonly Pick<LeadEvent, "note">[], step: "48h" | "72h"): boolean {
  return events.some((e) => (e.note || "").startsWith(`${followupNote(step)} inviato`));
}
/** Note of the bot's first message (bot.ts), the automatic WhatsApp before the welcome existed */
const BOT_FIRST_NOTE = "WhatsApp: il bot ha mandato il primo messaggio";
/** actorName of the sales calls Fathom records (engine.ts) */
export const FATHOM_ACTOR = "Fathom";

// ------------------------------------------------------------------------------------------------- texts

/** p. 2 «Telefonata — idealmente entro 5 minuti» */
export const CALL_TITLE = "Telefonata — idealmente entro 5 minuti";
export const CALL_GUIDANCE =
  "Durante le fasce operative e se il contatto è consentito, chiamare senza attendere la risposta al messaggio. Personalizzare la conversazione con una risposta del form.";
export const CALL_SCRIPT = [
  "Ciao [Nome], sono [Consulente] di VendiOra. Ti chiamo perché hai appena compilato la richiesta per avviare il tuo eCommerce. Ti rubo soltanto un minuto.",
  "Ho visto che il tuo obiettivo è [risposta del form]. È un progetto che stai valutando da tempo o ci stai pensando da poco?",
  "Prima di proporti un percorso, preferiamo capire se ci sono le condizioni per sviluppare un progetto adatto a te. Ti fisserei una consulenza gratuita per valutare fattibilità, investimento e prossimi passi.",
  "Ti viene meglio oggi pomeriggio o domani?",
].join("\n\n");
export const CALL_NOTE =
  "Non vendere tutto nella prima telefonata. Confermare giorno, ora e modalità della consulenza. Utilizzare orari realmente disponibili e un’identità aziendale riconoscibile.";

/** p. 3 «Recupero dei lead già acquisiti» */
export const RECOVERY_TITLE = "Recupero dei lead già acquisiti";
export const RECOVERY_TEXT = [
  "Ciao [Nome], sono [Consulente] di VendiOra. Ho visto dalle tue risposte che il tuo obiettivo è [obiettivo reale]. Piuttosto che mandarti altre informazioni generiche, preferirei dedicarti qualche minuto per capire come potresti partire nella tua situazione, anche in base al budget che hai indicato.",
  "Ti va di fare una breve chiamata gratuita? Ti è più comodo in pausa pranzo o verso sera?",
].join("\n\n");

/** p. 4 «Una sequenza misurabile» */
export const CADENCE_TITLE = "Una sequenza misurabile";
export const CADENCE_INTRO = "Esempio di cadenza da testare, evitando contatti ridondanti e rispettando le preferenze dell’utente.";
export interface CadenceStep { key: "subito" | "5min" | "3h" | "24h" | "48h" | "72h"; afterMs: number; when: string; what: string; text: string }
export const CADENCE: readonly CadenceStep[] = [
  { key: "subito", afterMs: 0, when: "Subito", what: "WhatsApp automatico", text: "Messaggio breve con due proposte di orario." },
  { key: "5min", afterMs: 5 * MIN, when: "Entro 5 min", what: "Telefonata diretta", text: "Contatto umano in fascia operativa per fissare la consulenza." },
  { key: "3h", afterMs: 3 * H, when: "+ 3 ore", what: "WhatsApp personale", text: "Se non raggiunto, messaggio basato su una risposta reale del form. Valutare se necessario dopo i tentativi precedenti." },
  { key: "24h", afterMs: 24 * H, when: "+ 24 ore", what: "Secondo tentativo", text: "Telefonata in una fascia diversa, se appropriato." },
  // «+ 48 ore» as the partner changed it on 08/12, no case study (the PDF: «Caso studio: Inviare una testimonianza reale…»)
  { key: "48h", afterMs: 48 * H, when: "+ 48 ore", what: "Invito alla call", text: "Dire che tante persone, anche partendo da zero, sono riuscite a crearsi una seconda entrata con il metodo, e invitare alla call gratuita con il link." },
  { key: "72h", afterMs: 72 * H, when: "+ 72 ore", what: "Ultimo messaggio", text: "Chiedere se desidera ancora approfondire e chiudere il ciclo senza insistere." },
];
export const STOP_RULE =
  "Regola di arresto: interrompere i tentativi in caso di prenotazione, rifiuto o richiesta di non essere più contattati. Verificare che informativa, base giuridica e modalità di contatto siano coerenti con il form e con le regole del canale utilizzato.";
/** The last step («+ 72 ore») stays the current one for one more day, the spacing of the steps before it: then the cycle is over */
export const CYCLE_MS = 96 * H;

// ----------------------------------------------------------------------------------------------- the lead

/** First name, or "" when there is no real name (the intake puts the email or the phone there) */
export function welcomeFirstName(name: string | null | undefined): string {
  const n = (name || "").trim();
  if (!n || n.includes("@") || /\d{3,}/.test(n) || /^senza nome$/i.test(n)) return "";
  const first = n.split(/\s+/)[0];
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/** Leads of the VendiOra Meta campaign: e-commerce line, from the Meta form or the landing (not manual entries or bookings) */
export function isVendioraCampaignLead(lead: Pick<Lead, "line" | "source">): boolean {
  return lead.line === "ecommerce" && (lead.source === "meta_form" || lead.source === "landing");
}

/** Brand to write to a lead with: the CRM's (VendiOra where it is on) only for e-commerce leads; website and older leads are SarconX's */
export function brandForLead(lead: Pick<Lead, "line">, crmBrand: string): string {
  return lead.line === "ecommerce" ? crmBrand : "SarconX";
}

/** minuscolo, senza accenti, solo lettere e cifre separate da spazi: «qual_è_il_tuo_budget?» → «qual e il tuo budget» */
function plainKey(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The lead's text answers keyed by plain question key (Meta: «obiettivo», «punto_di_partenza»; landing: «obiettivo», «budget») */
function answersOf(formData: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!formData) return out;
  try {
    const o = JSON.parse(formData) as unknown;
    if (!o || typeof o !== "object") return out;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k !== "source" && typeof v === "string" && v.trim()) out.set(plainKey(k), v.trim());
    }
  } catch {
    // not JSON: no answers
  }
  return out;
}

const YOURS: Record<string, string> = { mio: "tuo", mia: "tua", miei: "tuoi", mie: "tue" };

/** The lead's answer to «obiettivo», said back by the consultant: «avviare_il_mio_primo_ecommerce» → «avviare il tuo primo eCommerce» */
export function goalPhrase(lead: Pick<Lead, "formData">): string {
  const raw = answersOf(lead.formData).get("obiettivo");
  if (!raw) return "";
  const said = raw.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "")
    .split(" ").map((w) => YOURS[w.toLowerCase()] ?? w).join(" ");
  return (said.charAt(0).toLowerCase() + said.slice(1)).replace(/\be-?commerce\b/gi, "eCommerce");
}

/** What the lead answered about the budget («Meno di 1.000€»), or "": the landing asks it, the Meta form does not */
export function budgetAnswer(lead: Pick<Lead, "formData">): string {
  for (const [k, v] of answersOf(lead.formData)) if (k.split(" ").includes("budget")) return v.replace(/_/g, " ");
  return "";
}

export interface PlanFields { name?: string | null; consultant?: string | null; goal?: string | null }

/** The plan's text with the lead's data in the brackets. No name: «Ciao,» (as the welcome); other missing fields keep their bracket */
export function fillPlanText(text: string, f: PlanFields): string {
  const nome = welcomeFirstName(f.name);
  const chi = welcomeFirstName(f.consultant);
  const goal = (f.goal || "").trim();
  return text
    .replaceAll("Ciao [Nome]", nome ? `Ciao ${nome}` : "Ciao")
    .replaceAll("[Consulente]", chi || "[Consulente]")
    .replaceAll("[risposta del form]", goal || "[risposta del form]")
    .replaceAll("[obiettivo reale]", goal || "[obiettivo reale]");
}

/** Brackets still to fill by hand: «[risposta del form]» */
export function unfilled(text: string): string[] {
  return text.match(/\[[^\]]+\]/g) ?? [];
}

// ---------------------------------------------------------------------------------------------- events

type Ev = Pick<LeadEvent, "type" | "outcome" | "note" | "actorName" | "createdAt">;

/** Calls the team logged with an outcome, oldest first («Assente alla consulenza» is not a call; Fathom's recordings are not logged calls) */
export function loggedCalls<T extends Pick<LeadEvent, "type" | "outcome" | "createdAt">>(events: readonly T[]): T[] {
  return events.filter((e) => e.type === "call" && isCallOutcome(e.outcome) && e.outcome !== "assente").sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** A real conversation happened: a call logged with an answered outcome, or a call Fathom recorded */
export function wasReached(events: readonly Pick<LeadEvent, "type" | "outcome" | "actorName">[]): boolean {
  return events.some((e) => e.type === "call" && ((isCallOutcome(e.outcome) && OUTCOME_CONFIG[e.outcome].countsAsAnswered) || e.actorName === FATHOM_ACTOR));
}

/** The automatic WhatsApp left: the old or the new welcome, or the bot's first message */
export function welcomeWent(events: readonly Pick<LeadEvent, "note">[]): boolean {
  return events.some((e) => {
    const n = e.note || "";
    return n.startsWith(BOT_FIRST_NOTE) || (n.startsWith(WELCOME_EVENT_PREFIX) && !/^WhatsApp: benvenuto (NON|non) inviato/.test(n));
  });
}

/** The plan's welcome (two times, or lunch/evening), not the old one with the PDF guide: the 30–50 lead test starts with it */
export function isPlanWelcomeNote(note: string | null | undefined): boolean {
  const n = note || "";
  return n.startsWith(`${WELCOME_EVENT_PREFIX} inviato: `) || n.startsWith(`${WELCOME_EVENT_PREFIX} inviato senza orari`);
}

export type StopReason = "prenotazione" | "rifiuto" | "stop";
export const BOOKED_OR_LATER: readonly LeadStatus[] = ["appuntamento", "proposta", "vinto"];

/** Booked at some point, even if the card went back (a no-show returns to «Da richiamare»): the stop rule still holds */
export function wasBooked(events: readonly Pick<LeadEvent, "outcome" | "toStatus">[]): boolean {
  return events.some((e) => BOOKED_OR_LATER.includes(e.toStatus as LeadStatus) || e.outcome === "appuntamento" || e.outcome === "proposta");
}
export const STOP_LABELS: Record<StopReason, string> = {
  prenotazione: "Consulenza prenotata o già svolta: i tentativi si fermano.",
  rifiuto: "Lead chiuso come perso: i tentativi si fermano.",
  stop: "Ha scritto STOP su WhatsApp: niente più contatti.",
};

/** The plan's stop rule: booked (or further on), closed as lost, or asked not to be contacted (STOP on WhatsApp) */
export function stopReason(lead: Pick<Lead, "status">, events: readonly Pick<LeadEvent, "note">[]): StopReason | null {
  if (events.some((e) => (e.note || "").startsWith(OPTOUT_EVENT_PREFIX))) return "stop";
  if (lead.status === "perso") return "rifiuto";
  if (BOOKED_OR_LATER.includes(lead.status)) return "prenotazione";
  return null;
}

// --------------------------------------------------------------------------------------------- cadence

/**
 * fatto: the CRM has it (welcome sent, call logged) · adesso: the current step · in_ritardo: no call logged after the 5 minutes ·
 * non_partito: the automatic WhatsApp did not leave · non_serve: «+ 3 ore» when the lead was already reached ·
 * passato: its time has gone (the CRM cannot tell whether it was done) · prossimo: not yet
 */
export type StepState = "fatto" | "adesso" | "in_ritardo" | "non_partito" | "non_serve" | "passato" | "prossimo";
export interface StepView extends CadenceStep { dueAt: number; state: StepState; detail: string | null }

export function cadenceView(lead: Pick<Lead, "createdAt">, events: readonly Ev[], now: number): { steps: StepView[]; over: boolean; overAt: number } {
  const t0 = Date.parse(lead.createdAt);
  const calls = loggedCalls(events);
  const reached = wasReached(events);
  let current = 0;
  CADENCE.forEach((s, i) => { if (now >= t0 + s.afterMs) current = i; });
  const steps = CADENCE.map((s, i): StepView => {
    const dueAt = t0 + s.afterMs;
    let state: StepState = now < dueAt ? "prossimo" : i === current ? "adesso" : "passato";
    let detail: string | null = null;
    if (s.key === "subito") {
      if (welcomeWent(events)) state = "fatto";
      else if (now - t0 > 5 * MIN) { state = "non_partito"; detail = "Nel CRM non risulta inviato."; }
    } else if (s.key === "5min") {
      if (calls.length) { state = "fatto"; detail = `Prima chiamata registrata dopo ${waitText(Date.parse(calls[0].createdAt) - t0)}.`; }
      else if (now > dueAt) { state = "in_ritardo"; detail = "Nessuna chiamata registrata."; }
      else state = "adesso";
    } else if (s.key === "3h" && reached && now >= dueAt) {
      state = "non_serve";
      detail = "C'è già una chiamata con risposta.";
    } else if (s.key === "24h" && calls.length >= 2) {
      state = "fatto";
      detail = `${calls.length} chiamate registrate.`;
    } else if (s.key === "48h" || s.key === "72h") {
      const notes = events.map((e) => e.note || "").filter((n) => n.startsWith(followupNote(s.key as "48h" | "72h")));
      if (followupSent(events, s.key)) { state = "fatto"; detail = "Partito in automatico su WhatsApp."; }
      else if (notes.length) detail = "Il messaggio automatico non risulta partito: il motivo è nelle note della scheda.";
    }
    return { ...s, dueAt, state, detail };
  });
  return { steps, over: now >= t0 + CYCLE_MS, overAt: t0 + CYCLE_MS };
}

/** «40 s», «4 min», «3 h 10 min», «2 g» */
export function waitText(ms: number): string {
  const m = Math.max(0, Math.round(ms / MIN));
  if (ms < MIN) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.round(m / 1440)} g`;
}
