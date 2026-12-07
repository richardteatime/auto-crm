// Bot WhatsApp avviato a mano: mai più saluti doppi (07/12: nove richieste insieme, nove saluti allo stesso contatto)
// e niente domande col bot spento. startBotForLead, handleInbound e setBotState veri contro un finto Appwrite e un
// finto servizio WhatsApp su 127.0.0.1 (nessun database, nessun messaggio vero): node_modules/.bin/tsx scripts/test-wa-bot-doppioni.ts
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import Module from "node:module";
import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import type { InboundMessage } from "../src/lib/vendiora/bot";

// Under tsx, require(".../metadata.min.json") picks the .json.js next to it and comes back wrapped in { default }
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => { default?: unknown } };
const load = loader._load;
loader._load = function (this: unknown, request, ...rest) {
  const out = load.call(this, request, ...rest);
  return /metadata\.min\.json$/.test(request) && out.default ? (out.default as typeof out) : out;
};

const PHONE = "393330000001";

type Doc = Record<string, unknown> & { $id: string };
type Q = { method: string; attribute?: string; values: unknown[] };

const store = new Map<string, Doc[]>();
const col = (name: string) => { let c = store.get(name); if (!c) store.set(name, (c = [])); return c; };
let busy = 0;
let lastHit = 0;
let seq = 0;
let stamp = Date.parse("2026-12-07T09:00:00Z");

// every document gets its own creation time, so "the newest" is never a tie
function insert(name: string, id: string, data: Record<string, unknown>): Doc {
  const at = new Date((stamp += 1000)).toISOString();
  const d: Doc = { ...data, $id: id, $createdAt: at, $updatedAt: at };
  col(name).push(d);
  return d;
}

function select(docs: Doc[], queries: Q[]): Doc[] {
  let out = [...docs];
  for (const q of queries) {
    if (q.method === "equal") out = out.filter((d) => q.values.includes(d[q.attribute!]));
    else if (q.method === "contains") out = out.filter((d) => String(d[q.attribute!] ?? "").includes(String(q.values[0])));
    else if (!["limit", "cursorAfter", "orderAsc", "orderDesc"].includes(q.method)) throw new Error(`query non prevista: ${q.method}`);
  }
  for (const q of queries.filter((x) => x.method.startsWith("order"))) {
    const dir = q.method === "orderAsc" ? 1 : -1;
    out.sort((a, b) => dir * String(a[q.attribute!]).localeCompare(String(b[q.attribute!])));
  }
  const cursor = queries.find((q) => q.method === "cursorAfter");
  if (cursor) out = out.slice(out.findIndex((d) => d.$id === cursor.values[0]) + 1);
  const limit = queries.find((q) => q.method === "limit");
  return out.slice(0, limit ? Number(limit.values[0]) : 25);
}

const readBody = (req: IncomingMessage) => new Promise<{ documentId?: string; data?: Record<string, unknown>; phone?: string; text?: string }>((resolve) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => resolve(s ? JSON.parse(s) : {}));
});

const appwrite = createServer(async (req, res) => {
  busy++;
  const reply = (code: number, data: unknown) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
    busy--;
    lastHit = Date.now();
  };
  const url = new URL(req.url!, "http://x");
  const user = /^\/v1\/users\/([^/]+)$/.exec(url.pathname);
  if (user) return reply(200, { $id: user[1], name: "Referente Prova", email: "referente@prova.invalid", labels: [] });
  const path = /^\/v1\/databases\/[^/]+\/collections\/([^/]+)\/documents(?:\/([^/]+))?$/.exec(url.pathname);
  if (!path) return reply(404, { message: `percorso non previsto: ${url.pathname}`, code: 404 });
  const [, name, id] = path;
  if (req.method === "GET" && !id) {
    const queries = [...url.searchParams].filter(([k]) => k.startsWith("queries")).map(([, v]) => JSON.parse(v) as Q);
    const found = select(col(name), queries);
    return reply(200, { total: found.length, documents: found });
  }
  if (req.method === "POST") {
    const b = await readBody(req);
    return reply(201, insert(name, !b.documentId || b.documentId === "unique()" ? `d${++seq}` : b.documentId, b.data ?? {}));
  }
  const doc = col(name).find((d) => d.$id === id);
  if (!doc) return reply(404, { message: "Document not found", code: 404, type: "document_not_found" });
  if (req.method === "PATCH") Object.assign(doc, (await readBody(req)).data, { $updatedAt: new Date().toISOString() });
  return reply(200, doc);
});

// Fake WhatsApp service: each message takes a while to leave, like the real one (that is when the clicks piled up)
const sentTexts: string[] = [];
const gateway = createServer(async (req, res) => {
  busy++;
  const b = await readBody(req);
  if (req.url !== "/send") { res.writeHead(404).end("{}"); busy--; return; }
  sentTexts.push(String(b.text));
  const n = sentTexts.length;
  setTimeout(() => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, chatId: `${PHONE}@s.whatsapp.net`, lid: null, id: `wa-out-${n}` }));
    busy--;
    lastHit = Date.now();
  }, 300);
});

nodemailer.createTransport = (() => ({ sendMail: async () => ({}) })) as unknown as typeof nodemailer.createTransport;

/** Alerts are not awaited by handleInbound: wait until nothing has moved for a moment */
async function settle() {
  do await new Promise((r) => setTimeout(r, 25));
  while (busy > 0 || Date.now() - lastHit < 150);
}

const BOT = { handoffUserIds: ["avvisi1"], greeting: "Ciao {nome}!", questions: ["Domanda uno?", "Domanda due?", "Domanda tre?"] };
function reset(botOn: boolean) {
  store.clear();
  sentTexts.length = 0;
  insert("vd_settings", "main", { data: JSON.stringify({ bot: { ...BOT, enabled: botOn } }) });
  insert("leads", "lead1", { name: "Lead Prova", phone: `+${PHONE}`, phoneE164: `+${PHONE}`, source: "meta_form", line: "ecommerce", status: "nuovo", assignedTo: "segue1" });
}
const chat = (id: string, state: string, step = 0) => insert("vd_conversations", id, {
  leadId: "lead1", phoneE164: `+${PHONE}`, chatIds: JSON.stringify([`${PHONE}@s.whatsapp.net`]), state, step, answers: "[]", lastInboundAt: null, handoffAt: null,
});
const chats = () => col("vd_conversations").map((d) => `${d.$id}:${d.state}`);
const botMessages = () => col("vd_messages").filter((d) => d.author === "bot").length;

let waIn = 0;
const msg = (over: Partial<InboundMessage> = {}): InboundMessage => ({
  id: `wa-in-${++waIn}`, chatId: `${PHONE}@s.whatsapp.net`, phone: PHONE, fromMe: false, text: "Buongiorno", ts: Date.now(), pushName: "Prova", ...over,
});

let n = 0;
const ok = async (name: string, botOn: boolean, fn: () => Promise<void>) => { reset(botOn); await fn(); await settle(); n++; console.log("ok ", name); };

async function main() {
  await new Promise<void>((r) => appwrite.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
  // set before importing: these modules read the environment when loaded. Nothing here points outside this computer
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "CRM_ACCESS_LABEL", "LEADS_DATABASE_ID", "VENDIORA_ENABLED"]) delete process.env[k];
  Object.assign(process.env, {
    NEXT_PUBLIC_APPWRITE_ENDPOINT: `http://127.0.0.1:${(appwrite.address() as AddressInfo).port}/v1`,
    APPWRITE_PROJECT_ID: "prova", APPWRITE_API_KEY: "prova", APPWRITE_DATABASE_ID: "crm",
    FORCE_NODE_FETCH: "1",
    WA_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, WA_GATEWAY_SECRET: "segreto-di-prova",
    APP_URL: "https://crm.prova.invalid",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", SMTP_PASS: "prova",
    LEAD_ALERT_EMAILS: "uno@prova.invalid",
  });
  const unhandled: unknown[] = [];
  process.on("unhandledRejection", (e) => unhandled.push(e));
  const { getLead } = await import("../src/lib/db/leads");
  const { startBotForLead, handleInbound, setBotState } = await import("../src/lib/vendiora/bot");
  const lead = async () => (await getLead("lead1"))!;

  await ok("nove richieste insieme (come il 07/12): un solo saluto e una sola conversazione", true, async () => {
    const l = await lead();
    const rs = await Promise.all(Array.from({ length: 9 }, () => startBotForLead(l, { force: true })));
    assert.equal(rs.filter((r) => r.started).length, 1, JSON.stringify(rs));
    assert.ok(rs.filter((r) => !r.started).every((r) => r.reason === "avvio già in corso"), JSON.stringify(rs));
    assert.equal(sentTexts.length, 1);
    assert.equal(col("vd_conversations").length, 1);
    assert.equal(botMessages(), 1);
  });

  await ok("un altro clic appena finito (anche confermato): rifiutato, il bot ha appena scritto", true, async () => {
    const l = await lead();
    assert.equal((await startBotForLead(l, { force: true })).started, true);
    const again = await startBotForLead(l, { force: true });
    assert.deepEqual(again, { started: false, reason: "il bot ha scritto a questo contatto pochi minuti fa" });
    assert.equal(sentTexts.length, 1);
    assert.equal(col("vd_conversations").length, 1);
  });

  await ok("lead nuovo col bot acceso: dopo il benvenuto il bot parte da solo (la regola dei 10 minuti vale solo a mano)", true, async () => {
    insert("vd_messages", "benvenuto", { leadId: "lead1", phoneE164: `+${PHONE}`, direction: "out", author: "welcome", text: "Ciao! Sono Leo del team VendiOra", waId: "wa-benvenuto", at: new Date().toISOString() });
    insert("vd_messages", "bot-prima", { leadId: "lead1", phoneE164: `+${PHONE}`, direction: "out", author: "bot", text: "vecchio", waId: "wa-bot-prima", at: new Date().toISOString() });
    assert.deepEqual(await startBotForLead(await lead()), { started: true });
    assert.equal(sentTexts.length, 1);
    // the automatic start never sends twice: the chat now exists
    assert.deepEqual(await startBotForLead(await lead()), { started: false, reason: "già contattato" });
    assert.equal(sentTexts.length, 1);
  });

  await ok("bot spento nelle impostazioni: nemmeno a mano parte", false, async () => {
    const rs = await Promise.all([startBotForLead(await lead(), { force: true }), startBotForLead(await lead())]);
    assert.deepEqual(rs.map((r) => r.reason), ["bot spento", "bot spento"]);
    assert.equal(sentTexts.length, 0);
    assert.equal(col("vd_conversations").length, 0);
  });

  await ok("CRM separato (CRM Matteo): il bot non parte da lì", true, async () => {
    Object.assign(process.env, { CRM_ACCESS_LABEL: "crmprova", VENDIORA_ENABLED: "1" });
    try {
      assert.deepEqual(await startBotForLead(await lead(), { force: true }), { started: false, reason: "il bot si avvia solo dal CRM principale" });
    } finally {
      delete process.env.CRM_ACCESS_LABEL;
      delete process.env.VENDIORA_ENABLED;
    }
    assert.equal(sentTexts.length, 0);
  });

  await ok("il contatto risponde col bot spento (come alle 11:22): nessuna domanda, passa a una persona", false, async () => {
    chat("c1", "in_attesa");
    assert.equal((await handleInbound(msg())).handled, "human");
    await settle();
    assert.equal(sentTexts.length, 0);
    assert.deepEqual(chats(), ["c1:passato"]);
    assert.ok(col("notifications").length >= 1, "la squadra viene avvisata");
  });

  await ok("il contatto risponde col bot acceso: la domanda dopo parte come prima", true, async () => {
    chat("c1", "in_attesa");
    assert.equal((await handleInbound(msg())).handled, "next-question");
    assert.deepEqual(sentTexts, ["Domanda due?"]);
  });

  await ok("«Prendo io» ferma tutte le copie aperte, non solo la prima trovata", true, async () => {
    chat("vecchia1", "in_attesa");
    chat("vecchia2", "in_attesa");
    chat("nuova", "passato", 1);
    assert.equal(await setBotState("lead1", "fermo"), 2);
    assert.deepEqual(chats(), ["vecchia1:fermo", "vecchia2:fermo", "nuova:passato"]);
    // the answer reaches the newest chat: nothing is asked
    assert.equal((await handleInbound(msg())).handled, "human");
    assert.equal(sentTexts.length, 0);
  });

  await ok("ripartenza con copie vecchie: riparte la più recente, le altre si chiudono", true, async () => {
    chat("vecchia", "in_attesa");
    chat("nuova", "passato", 1);
    assert.equal((await startBotForLead(await lead(), { force: true })).started, true);
    assert.deepEqual(chats(), ["vecchia:fermo", "nuova:in_attesa"]);
    assert.equal(sentTexts.length, 1);
  });

  await ok("risposta scritta dal CRM: si chiudono tutte le copie aperte", true, async () => {
    const { sendFromCrm } = await import("../src/lib/vendiora/bot");
    chat("vecchia", "in_attesa");
    chat("nuova", "in_attesa");
    await sendFromCrm(await lead(), "Ciao, sono Leo", "Leo");
    assert.ok(chats().every((c) => c.endsWith(":passato")), chats().join(" "));
  });

  assert.deepEqual(unhandled, []);
  console.log(`\n${n} gruppi di prove superati`);
  for (const s of [appwrite, gateway]) { s.close(); s.closeAllConnections(); }
}

main().catch((e) => { console.error(e); process.exit(1); });
