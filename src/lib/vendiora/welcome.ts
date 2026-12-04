// Vendiora: welcome kit sent by WhatsApp to every lead that comes in from the Meta campaign:
// a welcome + confirmation message, then the PDF guide ("chi siamo, come lavoriamo, i percorsi").
// Off unless VENDIORA_WELCOME_ENABLED=1. Never throws: the lead intake must not fail because of WhatsApp.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { addLeadEvent, findLeadsByPhone, listLeadEvents } from "@/lib/db/leads";
import { addMessage } from "@/lib/vendiora/db";
import { isWaUnsent, waConfigured, waSend, waSendDocument } from "@/lib/vendiora/wa";
import type { Lead } from "@/lib/leads/types";

export const GUIDE_FILE = "VendiOra_Guida_ai_percorsi.pdf";
export const GUIDE_CAPTION = "VendiOra · Guida ai percorsi";
/** Per chi dice di avere già uno store che vende poco: percorso «Scale» (6 settimane), senza prezzi */
export const GUIDE_SCALE_FILE = "VendiOra_Guida_Scale.pdf";
export const GUIDE_SCALE_CAPTION = "VendiOra · Percorso Scale";
export type WelcomeVariant = "base" | "scale";
/** Every lead event written by this module starts with this text: it is also the "already sent" marker */
export const WELCOME_EVENT_PREFIX = "WhatsApp: benvenuto";

/** First name, or "" when the lead has no real name (the intake puts the email or the phone there) */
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

export function welcomeText(name: string | null | undefined, variant: WelcomeVariant = "base"): string {
  const nome = welcomeFirstName(name);
  const scale = variant === "scale";
  return [
    `Ciao${nome ? ` ${nome}` : ""}, benvenuto in VendiOra! 👋`,
    "Abbiamo ricevuto la tua richiesta: grazie per averci scritto.",
    scale
      ? "Un nostro consulente ti contatta a breve per guardare insieme il tuo store e capire se, e come, possiamo farlo crescere."
      : "Un nostro consulente ti contatta a breve per farti qualche domanda veloce e capire insieme se, e quale, percorso è adatto a te.",
    "Non devi prepararti nulla.",
    scale
      ? "Intanto qui sotto trovi la nostra guida per chi ha già uno store: come lavoriamo e il percorso di sei settimane per farlo crescere"
      : "Intanto qui sotto trovi la nostra guida: chi siamo, come lavoriamo e i percorsi, con lo store online in 7 giorni",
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
  now: () => new Date().toISOString(),
};

const msg = (e: unknown) => (e instanceof Error ? e.message : "errore");

export async function sendWelcomeKit(lead: Lead, deps: WelcomeDeps = defaultDeps): Promise<{ sent: boolean; reason?: string; offline?: boolean }> {
  if (!deps.enabled()) return { sent: false, reason: "benvenuto spento" };
  if (!isVendioraCampaignLead(lead)) return { sent: false, reason: "non è una lead della campagna VendiOra" };
  const note = (text: string) =>
    deps.saveEvent({ leadId: lead.id, type: "note", outcome: null, fromStatus: null, toStatus: null, note: text, actorId: null, actorName: "Bot WhatsApp" }).catch(() => {});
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

    const variant: WelcomeVariant = hasExistingStore(lead) ? "scale" : "base";
    const guideFile = variant === "scale" ? GUIDE_SCALE_FILE : GUIDE_FILE;
    const guideCaption = variant === "scale" ? GUIDE_SCALE_CAPTION : GUIDE_CAPTION;
    const text = welcomeText(lead.name, variant);
    const first = await deps.sendText(lead.phoneE164, text);
    await deps.saveMessage({ leadId: lead.id, clientId: null, phoneE164: lead.phoneE164, direction: "out", author: "welcome", text, waId: first.id, at: deps.now() }).catch(() => null);

    let guideError: string | null = null;
    try {
      const data = await deps.readGuide(guideFile);
      const doc = await deps.sendDoc(lead.phoneE164, { data, fileName: guideFile, mimetype: "application/pdf", caption: guideCaption });
      await deps.saveMessage({ leadId: lead.id, clientId: null, phoneE164: lead.phoneE164, direction: "out", author: "welcome", text: `[Documento] ${guideFile}`, waId: doc.id, at: deps.now() }).catch(() => null);
    } catch (e) {
      guideError = msg(e);
    }
    await note(
      guideError
        ? `${WELCOME_EVENT_PREFIX} inviato, guida PDF NON inviata (${guideError})`
        : variant === "scale"
          ? `${WELCOME_EVENT_PREFIX} e guida PDF «Scale» inviati (ha già uno store)`
          : `${WELCOME_EVENT_PREFIX} e guida PDF inviati`,
    );
    return { sent: true, ...(guideError ? { reason: `guida non inviata: ${guideError}` } : {}) };
  } catch (e) {
    console.error("[vendiora welcome]", msg(e));
    // number not connected or gateway never reached: nothing left, so no "already tried" note and the queue sends it later
    if (isWaUnsent(e)) return { sent: false, reason: msg(e), offline: true };
    await note(`${WELCOME_EVENT_PREFIX} NON inviato (${msg(e)})`);
    return { sent: false, reason: msg(e) };
  }
}
