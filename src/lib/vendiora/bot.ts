// Vendiora WhatsApp bot: greets a new lead, asks the qualifying questions one by one,
// then hands the conversation over to a person (push + in-app notification) with the booking link.
// A lead that writes when no bot is answering is also reported by email.
import { getLead, updateLead, addLeadEvent, findLeadsByPhone, isLeadDeleted } from "@/lib/db/leads";
import { createNotification } from "@/lib/db/notifications";
import { sendPush, emailLeadReply, APP_URL } from "@/lib/leads/notify";
import { normalizePhone } from "@/lib/leads/intake";
import type { Lead } from "@/lib/leads/types";
import {
  addMessage, findConversation, getConversationByLead, getSettings, listConversationsByLead, listMessages, saveConversation,
} from "@/lib/vendiora/db";
import { isWaOffline, waConfigured, waSend } from "@/lib/vendiora/wa";
import { defaultDeps as welcomeDeps, isVendioraCampaignLead, sendWelcomeKit } from "@/lib/vendiora/welcome";
import { firstContactGate, firstContactTried, isOptedOut, markOptedOut, markWaiting } from "@/lib/vendiora/wa-guard";
import { HOLD, REPLY_GAP_MS, isOptOutText, opensReply } from "@/lib/vendiora/wa-rules";
import { fillTemplate, type BotSettings, type Conversation, type WaMessage } from "@/lib/vendiora/types";
import { vendioraAutomationsHere } from "@/lib/roles";
import { closeHermesDrafts, logHermes, scheduleHermesDraft } from "@/lib/vendiora/hermes";

const firstName =(name: string) => (name || "").trim().split(/\s+/)[0] || "";

function vars(bot: BotSettings, lead: Pick<Lead, "name">) {
  return {
    nome: firstName(lead.name),
    referente: bot.handoffName || "il nostro team",
    link: bot.calendlyUrl || "",
    n: String(bot.questions.length),
  };
}

/** Removes a line that only holds an empty {link} so a missing booking URL doesn't leave "👉 " behind */
function render(t: string, v: Record<string, string>) {
  const out = fillTemplate(t, v);
  return v.link ? out : out.replace(/[^\n]*👉\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

async function sendAndLog(phoneE164: string, text: string, leadId: string | null, author: string) {
  const r = await waSend(phoneE164, text);
  await addMessage({ leadId, clientId: null, phoneE164, direction: "out", author, text, waId: r.id, at: new Date().toISOString() });
  return r;
}

// One start at a time per card. On 07/12 nine requests to start the bot for the same contact arrived before the first
// greeting had left: each found no chat yet, so nine greetings went out and nine chats were saved.
// Kept on globalThis: Next can load this module more than once in the same server (routes, instrumentation).
const starting: Set<string> = ((globalThis as { __vendioraBotStarting?: Set<string> }).__vendioraBotStarting ??= new Set<string>());
/** A start or a restart is refused if the bot wrote to the card less than this long ago */
export const BOT_RESTART_GAP_MS = 10 * 60_000;
const OPEN: Conversation["state"][] = ["attivo", "in_attesa", "programmato"];

export async function startBotForLead(lead: Lead, opts: { force?: boolean } = {}): Promise<{ started: boolean; reason?: string }> {
  // checked and taken before any await: two calls can't both get past this line
  if (starting.has(lead.id)) return { started: false, reason: "avvio già in corso" };
  starting.add(lead.id);
  try {
    return await startOnce(lead, opts);
  } finally {
    starting.delete(lead.id);
  }
}

async function startOnce(lead: Lead, opts: { force?: boolean }): Promise<{ started: boolean; reason?: string }> {
  // The lock above holds inside one server: the other CRM instance (CRM Matteo) shares the same contacts
  if (!vendioraAutomationsHere()) return { started: false, reason: "il bot si avvia solo dal CRM principale" };
  const settings = await getSettings();
  const bot = settings.bot;
  // Off means off, by hand too (07/12: the bot was off and the button still made it write)
  if (!bot.enabled) return { started: false, reason: "bot spento" };
  if (!waConfigured()) return { started: false, reason: "WhatsApp non configurato" };
  if (!lead.phoneE164) return { started: false, reason: "il lead non ha un numero valido" };
  const convs = await listConversationsByLead(lead.id);
  const existing = convs[0] ?? null; // the newest: the one an answer reaches
  if (existing && !opts.force) return { started: false, reason: "già contattato" };
  // By hand only: the automatic start (new lead) already stops at «già contattato» and right after the welcome kit
  if (opts.force) {
    const lastBot = (await listMessages({ leadId: lead.id })).filter((m) => m.direction === "out" && m.author === "bot").pop();
    if (lastBot && Date.now() - Date.parse(lastBot.at) < BOT_RESTART_GAP_MS) {
      return { started: false, reason: "il bot ha scritto a questo contatto pochi minuti fa" };
    }
  }

  const v = vars(bot, lead);
  const first = bot.questions[0];
  const text = [render(bot.greeting, v), first].filter(Boolean).join("\n\n");
  const r = await sendAndLog(lead.phoneE164, text, lead.id, "bot");
  // the bot takes this lead: a Hermes draft still open for it is done
  void closeHermesDrafts(lead.id, null).catch(logHermes);
  await saveConversation({
    id: existing?.id,
    leadId: lead.id,
    phoneE164: lead.phoneE164,
    chatIds: [r.chatId, r.lid].filter((x): x is string => !!x),
    state: first ? "in_attesa" : "passato",
    step: 0,
    answers: [],
    lastInboundAt: existing?.lastInboundAt ?? null,
    handoffAt: first ? null : new Date().toISOString(),
  });
  // copies left by an old double start: only the chat above stays open
  for (const c of convs.slice(1)) if (OPEN.includes(c.state)) await saveConversation({ ...c, state: "fermo" });
  const now = new Date().toISOString();
  await updateLead(lead.id, {
    firstContactAt: lead.firstContactAt ?? now,
    lastContactAt: now,
  });
  await addLeadEvent({
    leadId: lead.id, type: "note", outcome: null, fromStatus: null, toStatus: null,
    note: "WhatsApp: il bot ha mandato il primo messaggio", actorId: null, actorName: "Bot WhatsApp",
  });
  return { started: true };
}

// First contacts one at a time in this server (only the main CRM sends them, see vendioraAutomationsHere): the checks of
// one lead read what the previous one wrote. Leads arriving together used to pass the checks all at once (load test
// 07/12: 45 at once → 45 messages with a daily cap of 40; the same person through two forms at once → two welcomes).
// Kept on globalThis: Next can load this module more than once in the same server.
type FirstContactLine = { tail: Promise<unknown>; maxWaitMs?: number };
const firstContacts: FirstContactLine =
  ((globalThis as { __vendioraFirstContacts?: FirstContactLine }).__vendioraFirstContacts ??= { tail: Promise.resolve() });
/**
 * A first contact that hangs past this does not hold up the ones after it (WhatsApp waits 25 s at most per call).
 * maxWaitMs on the line above replaces it, in tests only
 */
export const FIRST_CONTACT_MAX_WAIT_MS = 90_000;

function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const prev = firstContacts.tail; // never rejects
  const run = prev.then(fn);
  const wait = firstContacts.maxWaitMs ?? FIRST_CONTACT_MAX_WAIT_MS;
  // the next one starts when this one ends, or `wait` after this one started if it hangs
  firstContacts.tail = prev.then(() => new Promise<void>((done) => {
    const timer = setTimeout(done, wait);
    const end = () => { clearTimeout(timer); done(); };
    run.then(end, end);
  }));
  return run;
}

/**
 * Called by the intake right after a lead arrives (onArrival), and by the queue for a held one (wa-guard.ts).
 * Never throws (intake must not fail because of WhatsApp)
 */
export async function onNewLead(lead: Lead, opts: { onArrival?: boolean } = {}): Promise<void> {
  // An automatic first contact leaves only from the SarconX CRM (a separate instance shares the same leads)
  if (!vendioraAutomationsHere()) return;
  return oneAtATime(() => firstContact(lead, opts));
}

async function firstContact(lead: Lead, opts: { onArrival?: boolean }): Promise<void> {
  // Nothing automatic is on: nothing to hold back or send. Otherwise the guard decides (STOP, number connected, daily
  // cap, quiet hours for held leads): a held lead is picked up later by runFirstContactQueue. An error also means "not now".
  // Number not connected: the lead card says so once, at arrival (the queue retries every 2 minutes and writes nothing)
  const noteWaiting = async () => {
    if (opts.onArrival && isVendioraCampaignLead(lead)) await markWaiting(lead.id).catch(() => {});
  };
  try {
    const s = await getSettings();
    if (!welcomeDeps.enabled() && !s.bot.enabled && !s.playbook.enabled) return;
    // Checked here, in line, not only by the queue: after a burst of arrivals a lead can still be waiting its turn when
    // the queue (every 2 minutes, leads older than 90 s) picks it up, so the same lead is in line twice
    if (await firstContactTried(lead.id)) return;
    const gate = await firstContactGate(lead, new Date(), opts);
    if (!gate.ok) {
      console.log(`[vendiora wa] ${lead.id}: primo contatto rimandato (${gate.reason})`);
      if (gate.reason === HOLD.offline) await noteWaiting();
      return;
    }
  } catch (e) {
    console.error("[vendiora wa] controlli non riusciti, primo contatto rimandato:", e instanceof Error ? e.message : e);
    return;
  }
  // First message for the VendiOra Meta campaign (consultant + two free call times; the PDF guide goes after the booking,
  // see calcom.ts); independent from the bot/playbook below
  const welcome = await sendWelcomeKit(lead).catch(() => null);
  if (welcome?.offline) return noteWaiting(); // the number dropped between the check and the send
  try {
    const s = await getSettings();
    if (s.playbook.enabled) {
      // Playbook: first message by angle after 3 minutes (the cron sends it; this timer only makes it punctual)
      const { scheduleFirstMessage, runPlaybookSales } = await import("@/lib/vendiora/engine");
      const r = await scheduleFirstMessage(lead, s);
      if (r.started && process.env.LEAD_CRON_ENABLED === "1") setTimeout(() => void runPlaybookSales().catch(() => {}), 3 * 60_000 + 5_000);
      else if (!r.started) console.log(`[vendiora playbook] ${lead.id}: ${r.reason}`);
      return;
    }
    const r = await startBotForLead(lead);
    if (!r.started && r.reason !== "bot spento") console.log(`[vendiora bot] ${lead.id}: ${r.reason}`);
  } catch (e) {
    console.error("[vendiora bot]", e instanceof Error ? e.message : e);
    if (isWaOffline(e) && !welcome?.sent) return noteWaiting(); // nothing has left yet: not an attempt
    await addLeadEvent({
      leadId: lead.id, type: "note", outcome: null, fromStatus: null, toStatus: null,
      note: `WhatsApp: primo messaggio NON inviato (${e instanceof Error ? e.message : "errore"})`, actorId: null, actorName: "Bot WhatsApp",
    }).catch(() => {});
  }
}

async function handoff(bot: BotSettings, lead: Lead, conv: Conversation | null, title: string, body: string) {
  const ids = bot.handoffUserIds;
  const url = `${APP_URL}/leads/${lead.id}`;
  await sendPush({ title, body, url, tag: `wa-${lead.id}` }, ids.length ? ids : undefined).catch(() => 0);
  for (const userId of ids) {
    await createNotification({
      userId, type: "lead_whatsapp", title, body, relatedId: lead.id, relatedType: "lead", fromUserName: "Bot WhatsApp",
    }).catch((e) => console.error("[vendiora notify]", e));
  }
  void conv;
}

const logAlert = (e: unknown) => console.error("[vendiora reply alert]", e instanceof Error ? e.message : e);

/** A lead wrote and a person has to answer: push and in-app as for every handoff, plus the email */
async function tellReply(bot: BotSettings, lead: Lead, conv: Conversation | null, text: string) {
  await Promise.all([
    handoff(bot, lead, conv, `WhatsApp da ${lead.name}`, text.slice(0, 140)),
    // after a STOP the CRM refuses to send: the email must not send anyone to answer from there
    isOptedOut(lead.phoneE164).catch(() => false).then((afterStop) => emailLeadReply(lead, text, { afterStop })),
  ]);
}

/**
 * Alerts only if the chat history says this message opens a new reply. Used with no bot conversation (the normal case
 * after the welcome kit) and, within the half hour, for a stopped one: that time may have been set by a STOP.
 */
async function tellIfNewReply(leadId: string, saved: WaMessage) {
  const history = await listMessages({ leadId }).catch(() => []); // history unreadable: better one alert too many
  if (!opensReply(history, saved)) return;
  const lead = await getLead(leadId);
  if (lead) await tellReply((await getSettings()).bot, lead, null, saved.text);
}

const STOP_REPLY = "Va bene, non ti scrivo più su WhatsApp. Se cambi idea, scrivimi pure qui. 🙂";

/** The lead wrote STOP: mark every lead with this number, freeze the bot, say it once, tell the team */
async function optOut(m: InboundMessage, phoneE164: string | null, conv: Conversation | null, leadId: string | null, at: string): Promise<{ handled: string }> {
  if (!phoneE164) return { handled: "stop-unknown-number" };
  if (await isOptedOut(phoneE164)) return { handled: "stop-repeated" };
  const ids = new Set<string>((await findLeadsByPhone(phoneE164)).map((l) => l.id));
  if (leadId) ids.add(leadId);
  if (!ids.size) return { handled: "stop-no-lead" }; // not a lead: nothing to mark, and no promise we cannot keep
  for (const id of ids) await markOptedOut(id, m.text).catch((e) => console.error("[vendiora stop]", e));
  const mainId = leadId ?? [...ids][0] ?? null;
  const c = conv ?? (mainId ? await getConversationByLead(mainId) : null);
  if (mainId) {
    await saveConversation({
      id: c?.id, leadId: mainId, phoneE164,
      chatIds: c?.chatIds?.length ? c.chatIds : [m.chatId],
      state: "fermo", step: c?.step ?? 0, answers: c?.answers ?? [],
      lastInboundAt: at, handoffAt: c?.handoffAt ?? at,
    }).catch((e) => console.error("[vendiora stop]", e));
  }
  await sendAndLog(phoneE164, STOP_REPLY, mainId, "bot").catch(() => {});
  const lead = mainId ? await getLead(mainId) : null;
  if (lead) {
    await handoff((await getSettings()).bot, lead, c, `${lead.name} ha scritto STOP`, "Non scrivergli più su WhatsApp: se serve, chiamalo.");
    void emailLeadReply(lead, m.text, { stop: true }).catch(logAlert);
  }
  return { handled: "stop" };
}

export interface InboundMessage {
  id: string;
  chatId: string;
  phone: string | null;
  fromMe: boolean;
  text: string;
  ts: number;
  pushName: string | null;
}

export async function handleInbound(m: InboundMessage): Promise<{ handled: string }> {
  const phoneE164 = m.phone ? normalizePhone(`+${m.phone.replace(/\D/g, "")}`) : null;
  let conv = await findConversation(phoneE164, m.chatId);
  // WhatsApp sometimes sends the chat id only: the chat remembers the number
  const chatPhone = phoneE164 || conv?.phoneE164 || null;
  // Deleting a card leaves its chat behind. Followed, it would swallow whatever this number writes, with no alert:
  // start again from a card that exists, and its own chat. All before saving: if a read fails, the gateway retries
  const leftBehind = !!conv?.leadId && (await isLeadDeleted(conv.leadId));
  if (leftBehind) conv = null;
  let leadId = conv?.leadId || null;
  if (!leadId && chatPhone) leadId = (await findLeadsByPhone(chatPhone))[0]?.id ?? null;
  if (leftBehind && leadId) conv = await getConversationByLead(leadId);
  const at = new Date(m.ts || Date.now()).toISOString();

  // Messages typed on the phone itself: keep them in the chat history and stop the bot
  if (m.fromMe) {
    const saved = await addMessage({ leadId, clientId: null, phoneE164: chatPhone, direction: "out", author: "telefono", text: m.text, waId: m.id, at });
    // answered from the phone: Hermes' open drafts for this card are done (not awaited: 15 s for the gateway)
    if (saved && leadId) void closeHermesDrafts(leadId, m.text).catch(logHermes);
    if (saved && conv && (conv.state === "attivo" || conv.state === "in_attesa")) {
      await saveConversation({ ...conv, state: "passato", handoffAt: conv.handoffAt ?? at });
    }
    return { handled: saved ? "outgoing-logged" : "duplicate" };
  }

  const saved = await addMessage({ leadId, clientId: null, phoneE164: chatPhone, direction: "in", author: m.pushName || "lead", text: m.text, waId: m.id, at });
  if (!saved) return { handled: "duplicate" };
  if (leadId) await updateLead(leadId, { lastContactAt: at }).catch(() => {});
  // Clients in delivery: check-in of Friday, G7 vote, NPS
  if (phoneE164 && (!conv || conv.state === "passato" || conv.state === "fermo")) {
    const { findClientByPhone } = await import("@/lib/vendiora/db");
    const cl = await findClientByPhone(phoneE164).catch(() => null);
    if (cl?.ops.awaiting) {
      const { clientInbound } = await import("@/lib/vendiora/engine");
      const r = await clientInbound(cl, m.text, at);
      if (r) return { handled: r };
    }
  }
  // STOP from a lead (clients answering their check-in were handled above): no more automatic WhatsApp to this number;
  // the team is told and can still phone. Before the next line, so it also works after the welcome kit (no conversation yet).
  if (isOptOutText(m.text)) return optOut(m, phoneE164, conv, leadId, at);
  if (!conv || !leadId) {
    if (!leadId) return { handled: "unknown-number" };
    // alerts are never awaited here: the gateway gives this answer 15 s and the mail server can take longer
    void tellIfNewReply(leadId, saved).catch(logAlert);
    // every message, not only those that alert: a second one five minutes later must get a fresh draft
    scheduleHermesDraft(leadId);
    return { handled: "logged-no-bot" };
  }
  if (!conv.chatIds.includes(m.chatId)) conv.chatIds.push(m.chatId);

  const lead = await getLead(leadId);
  if (!lead) return { handled: "lead-missing" };
  const settings = await getSettings();
  const bot = settings.bot;

  if ((conv.state === "in_attesa" || conv.state === "attivo") && conv.seqLog?.created && settings.playbook.enabled) {
    const { playbookAnswer } = await import("@/lib/vendiora/engine");
    const r = await playbookAnswer(conv, lead, m.text, at, settings);
    if (r === "qualified") {
      const c2 = await getConversationByLead(lead.id); // by card: a chat left behind under this number can be newer
      await handoff(bot, lead, conv, `${lead.name}: ${c2?.qual === "qualificato" ? "qualificato ✅" : "in nurturing"}`, `Punteggio ${c2?.score ?? "—"}/100${c2?.angle ? ` · ${c2.angle}` : ""}: apri la scheda e fissa la call`);
    }
    return { handled: r };
  }

  // Bot switched off in the settings: it asks nothing more, not even in a chat started by hand (07/12: a contact got
  // the next question with the bot off). A person takes over and the alert below says the lead wrote.
  if (!bot.enabled && (conv.state === "in_attesa" || conv.state === "attivo")) {
    conv = await saveConversation({ ...conv, state: "passato", handoffAt: conv.handoffAt ?? at });
  }

  if (conv.state === "in_attesa" || conv.state === "attivo") {
    const q = bot.questions[conv.step];
    // Lead answered several messages in a row: append to the same answer
    const prev = conv.answers.find((a) => a.q === q);
    if (q && prev) prev.a = `${prev.a}\n${m.text}`;
    else if (q) conv.answers.push({ q, a: m.text });
    const next = bot.questions[conv.step + 1];
    if (next && !prev) {
      conv = await saveConversation({ ...conv, step: conv.step + 1, state: "attivo", lastInboundAt: at });
      await sendAndLog(conv.phoneE164, next, lead.id, "bot");
      await saveConversation({ ...conv, state: "in_attesa" });
      return { handled: "next-question" };
    }
    if (next && prev) {
      await saveConversation({ ...conv, lastInboundAt: at });
      return { handled: "answer-appended" };
    }
    // Last answer: closing message + handoff
    await sendAndLog(conv.phoneE164, render(bot.closing, vars(bot, lead)), lead.id, "bot");
    await saveConversation({ ...conv, step: bot.questions.length, state: "passato", lastInboundAt: at, handoffAt: at });
    const summary = conv.answers.map((a, i) => `${i + 1}. ${a.q}\n→ ${a.a}`).join("\n\n");
    await addLeadEvent({
      leadId: lead.id, type: "note", outcome: null, fromStatus: null, toStatus: null,
      note: `WhatsApp: qualifica completata\n\n${summary}`, actorId: null, actorName: "Bot WhatsApp",
    });
    await handoff(bot, lead, conv, `${lead.name} ha risposto al bot ✅`, "Qualifica completata: apri la chat e fissa la call");
    return { handled: "handoff" };
  }

  // Bot finished or stopped: a person takes over. One alert per run of messages less than REPLY_GAP_MS apart
  // (measured between message times, so messages delivered late after a disconnection don't each alert).
  const last = conv.lastInboundAt ? Date.parse(conv.lastInboundAt) : 0;
  await saveConversation({ ...conv, lastInboundAt: at });
  scheduleHermesDraft(lead.id); // every message (see above); Hermes checks STOP itself
  if (Date.parse(at) - last > REPLY_GAP_MS) void tellReply(bot, lead, conv, m.text).catch(logAlert);
  // a STOP sets that time too and must not swallow what the lead writes right after: the history tells
  else if (conv.state === "fermo") void tellIfNewReply(lead.id, saved).catch(logAlert);
  return { handled: "human" };
}

/** A person writes from the CRM: send, log, stop the bot for this lead */
export async function sendFromCrm(lead: Lead, text: string, actorName: string) {
  if (!lead.phoneE164) throw new Error("Il lead non ha un numero di telefono valido");
  if (await isOptedOut(lead.phoneE164)) throw new Error("Il lead ha scritto STOP: non si può scrivergli su WhatsApp");
  const r = await sendAndLog(lead.phoneE164, text, lead.id, actorName);
  // not awaited: once a message has left, the chat hides the draft anyway (freshDraft)
  void closeHermesDrafts(lead.id, text).catch(logHermes);
  const conv = await getConversationByLead(lead.id);
  const now = new Date().toISOString();
  await saveConversation({
    id: conv?.id,
    leadId: lead.id,
    phoneE164: lead.phoneE164,
    chatIds: [...(conv?.chatIds ?? []), r.chatId, r.lid].filter((x): x is string => !!x),
    state: "passato",
    step: conv?.step ?? 0,
    answers: conv?.answers ?? [],
    lastInboundAt: conv?.lastInboundAt ?? null,
    handoffAt: conv?.handoffAt ?? now,
  });
  await setBotState(lead.id, "passato"); // other open copies of an old double start: an answer must not reach the bot
  await updateLead(lead.id, { lastContactAt: now, firstContactAt: lead.firstContactAt ?? now });
}

/** «Prendo io»: every open chat of the card stops, not just the first one found (a double start can leave several,
 *  and an answer reaches the newest). Returns how many were stopped. */
export async function setBotState(leadId: string, state: "fermo" | "passato"): Promise<number> {
  let stopped = 0;
  for (const c of await listConversationsByLead(leadId)) {
    if (!OPEN.includes(c.state)) continue;
    await saveConversation({ ...c, state });
    stopped++;
  }
  return stopped;
}
