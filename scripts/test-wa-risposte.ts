// Avviso quando un lead risponde sul WhatsApp di VendiOra: handleInbound vero contro un finto Appwrite su 127.0.0.1 e
// posta catturata (nessun database, nessun messaggio, nessuna email vera): node_modules/.bin/tsx scripts/test-wa-risposte.ts
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import Module from "node:module";
import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import type { InboundMessage } from "../src/lib/vendiora/bot";

// Under tsx, require(".../metadata.min.json") picks the .json.js next to it and comes back wrapped in { default },
// so no phone number can be read here (plain Node and the Next build are fine): unwrap it as it is loaded.
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => { default?: unknown } };
const load = loader._load;
loader._load = function (this: unknown, request, ...rest) {
  const out = load.call(this, request, ...rest);
  return /metadata\.min\.json$/.test(request) && out.default ? (out.default as typeof out) : out;
};

const PHONE = "393330000001";

type Doc = Record<string, unknown> & { $id: string };
type Q = { method: string; attribute?: string; values: unknown[] };
type Mail = { to: string; subject: string; html: string; text: string };

const store = new Map<string, Doc[]>();
const col = (name: string) => { let c = store.get(name); if (!c) store.set(name, (c = [])); return c; };
const mails: Mail[] = [];
let mailServer: "ok" | "rifiuta" | "fermo" = "ok";
let historyBroken = false;
let cardsBroken = false;
let busy = 0;
let lastHit = 0;
let seq = 0;

function insert(name: string, id: string, data: Record<string, unknown>): Doc {
  const now = new Date().toISOString();
  const d: Doc = { ...data, $id: id, $createdAt: now, $updatedAt: now };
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

const readBody = (req: IncomingMessage) => new Promise<{ documentId?: string; data?: Record<string, unknown> }>((resolve) => {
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
  if (cardsBroken && req.method === "GET" && name === "leads" && id) return reply(500, { message: "scheda non leggibile (finto)", code: 500 });
  if (req.method === "GET" && !id) {
    const queries = [...url.searchParams].filter(([k]) => k.startsWith("queries")).map(([, v]) => JSON.parse(v) as Q);
    if (historyBroken && name === "vd_messages" && queries.some((q) => q.method === "orderAsc")) return reply(500, { message: "storia non leggibile (finto)", code: 500 });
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

nodemailer.createTransport = (() => ({
  sendMail: async (m: Mail) => {
    mails.push(m);
    if (mailServer === "rifiuta") throw new Error("posta rifiutata (finto)");
    if (mailServer === "fermo") await new Promise(() => {});
    return {};
  },
})) as unknown as typeof nodemailer.createTransport;

/** The alerts are not awaited by handleInbound: wait until the fake database has been quiet for a moment */
async function settle() {
  do await new Promise((r) => setTimeout(r, 25));
  while (busy > 0 || Date.now() - lastHit < 150);
}

function reset() {
  store.clear();
  mails.length = 0;
  mailServer = "ok";
  historyBroken = false;
  cardsBroken = false;
  insert("vd_settings", "main", { data: JSON.stringify({ bot: { enabled: false, handoffUserIds: ["avvisi1"] } }) });
  insert("leads", "lead1", { name: "Lead Prova", phone: `+${PHONE}`, phoneE164: `+${PHONE}`, source: "meta_form", line: "ecommerce", status: "nuovo", assignedTo: "segue1" });
}

/** Conversation as left by a reply sent from the CRM */
const handedOver = () => insert("vd_conversations", "conv1", {
  leadId: "lead1", phoneE164: `+${PHONE}`, chatIds: JSON.stringify([`${PHONE}@s.whatsapp.net`]), state: "passato", step: 0, answers: "[]", lastInboundAt: null, handoffAt: new Date().toISOString(),
});

// insert() stamps "now" and equal stamps would hide which chat is the newest: set the age by hand
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const older = (chat: Doc) => Object.assign(chat, { $createdAt: ago(2) });

/** The chat left behind by a card that has since been deleted (that card was never inserted): newer than the card's own */
const leftBehind = (id = "rimasta", over: Record<string, unknown> = {}) => Object.assign(
  insert("vd_conversations", id, {
    leadId: `cancellata-${id}`, phoneE164: `+${PHONE}`, chatIds: JSON.stringify([`${PHONE}@s.whatsapp.net`]), state: "passato", step: 0, answers: "[]", lastInboundAt: null, handoffAt: ago(1), ...over,
  }),
  { $createdAt: ago(1) },
);

let sent = 0;
const msg = (over: Partial<InboundMessage> = {}): InboundMessage => ({
  id: `wa-${++sent}`, chatId: `${PHONE}@s.whatsapp.net`, phone: PHONE, fromMe: false, text: "Ciao, vorrei sapere come funziona", ts: Date.now(), pushName: "Prova", ...over,
});
const start = Date.now() - 6 * 3600_000;
const minute = (m: number) => start + m * 60_000;

let n = 0;
const ok = async (name: string, fn: () => Promise<void>) => { reset(); await fn(); await settle(); n++; console.log("ok ", name); };

async function main() {
  await new Promise<void>((r) => appwrite.listen(0, "127.0.0.1", () => r()));
  // set before importing: these modules read the environment when loaded. Nothing here points outside this computer
  for (const k of ["WA_GATEWAY_URL", "WA_GATEWAY_SECRET", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "CRM_ACCESS_LABEL", "LEADS_DATABASE_ID"]) delete process.env[k];
  Object.assign(process.env, {
    NEXT_PUBLIC_APPWRITE_ENDPOINT: `http://127.0.0.1:${(appwrite.address() as AddressInfo).port}/v1`,
    APPWRITE_PROJECT_ID: "prova", APPWRITE_API_KEY: "prova", APPWRITE_DATABASE_ID: "crm",
    // node-appwrite 17 and the fetch of Node 26 don't get along (the Dockerfile runs Node 22): use its own fetch here
    FORCE_NODE_FETCH: "1",
    APP_URL: "https://crm.prova.invalid",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", SMTP_PASS: "prova",
    LEAD_ALERT_EMAILS: "uno@prova.invalid,due@prova.invalid",
    LEAD_ALERT_LINKS: "due@prova.invalid=https://altro.prova.invalid",
  });
  const unhandled: unknown[] = [];
  process.on("unhandledRejection", (e) => unhandled.push(e));
  const { handleInbound } = await import("../src/lib/vendiora/bot");

  const deliver = async (m: InboundMessage) => { const r = await handleInbound(m); await settle(); return r.handled; };
  /** One alert = one email per CRM address (two here) plus one in-app notification */
  const alerts = () => { assert.equal(mails.length, col("notifications").length * 2); return col("notifications").length; };

  await ok("prima risposta dopo il benvenuto (nessuna conversazione): email a tutti, ognuno col suo CRM, e avviso in-app", async () => {
    assert.equal(await deliver(msg()), "logged-no-bot");
    assert.equal(alerts(), 1);
    assert.deepEqual(mails.map((m) => m.to).sort(), ["due@prova.invalid", "uno@prova.invalid"]);
    for (const m of mails) {
      assert.equal(m.subject, "Risposta su WhatsApp: Lead Prova → Referente");
      const base = m.to === "due@prova.invalid" ? "https://altro.prova.invalid" : "https://crm.prova.invalid";
      assert.ok(m.html.includes(`href="${base}/leads/lead1"`), m.html);
      assert.ok(m.html.includes("Ciao, vorrei sapere come funziona"));
      assert.ok(m.html.includes("Si risponde dalla scheda nel CRM"));
      assert.ok(m.text.includes(`${base}/leads/lead1`));
    }
    assert.equal(col("vd_conversations").length, 0, "non crea conversazioni");
  });

  await ok("messaggi ravvicinati: un solo avviso; dopo più di mezz'ora di silenzio, un altro", async () => {
    await deliver(msg({ ts: minute(0) }));
    await deliver(msg({ ts: minute(5) }));
    await deliver(msg({ ts: minute(25) }));
    assert.equal(alerts(), 1);
    await deliver(msg({ ts: minute(56) }));
    assert.equal(alerts(), 2);
  });

  await ok("doppione, messaggio scritto dal telefono, numero sconosciuto: nessun avviso", async () => {
    const first = msg();
    await deliver(first);
    assert.equal(await deliver(first), "duplicate");
    assert.equal(await deliver(msg({ fromMe: true })), "outgoing-logged");
    assert.equal(await deliver(msg({ phone: "393330000999", chatId: "393330000999@s.whatsapp.net" })), "unknown-number");
    assert.equal(alerts(), 1);
  });

  await ok("testo del lead: neutralizzato, accorciato, mai nell'oggetto; un nome su due righe non spezza l'oggetto", async () => {
    col("leads")[0].name = "Lead\r\nBcc: x@prova.invalid";
    await deliver(msg({ text: `<a href="https://x.prova.invalid">clicca</a> ${"z".repeat(2000)}` }));
    for (const m of mails) {
      assert.ok(!m.html.includes('<a href="https://x.prova.invalid">'), "il link del lead non deve diventare un link");
      assert.ok(m.html.includes("&lt;a href="));
      assert.ok(!m.html.includes("z".repeat(601)));
      assert.ok(!m.subject.includes("clicca"));
      assert.ok(!/[\r\n]/.test(m.subject), JSON.stringify(m.subject));
    }
  });

  await ok("dopo una risposta dal CRM (conversazione passata a una persona): email, con la stessa soglia", async () => {
    handedOver();
    assert.equal(await deliver(msg({ ts: minute(0) })), "human");
    assert.equal(alerts(), 1);
    await deliver(msg({ ts: minute(10) }));
    assert.equal(alerts(), 1);
    await deliver(msg({ ts: minute(45) }));
    assert.equal(alerts(), 2);
  });

  await ok("messaggi consegnati con ore di ritardo (numero ricollegato): contano gli orari dei messaggi", async () => {
    handedOver();
    for (const m of [0, 2, 4]) await deliver(msg({ ts: minute(m) }));
    assert.equal(alerts(), 1);
  });

  await ok("STOP: avviso dedicato, una volta sola; se poi riscrive, anche subito, avviso che non manda a rispondere dal CRM", async () => {
    assert.equal(await deliver(msg({ text: "STOP", ts: minute(0) })), "stop");
    assert.equal(alerts(), 1);
    assert.ok(mails.every((m) => m.subject.startsWith("STOP su WhatsApp: Lead Prova")), mails[0].subject);
    assert.ok(mails.every((m) => m.html.includes("Niente più messaggi WhatsApp a questo numero")));
    assert.equal(await deliver(msg({ text: "stop", ts: minute(1) })), "stop-repeated");
    assert.equal(alerts(), 1);
    // right after the STOP, well inside the half hour: someone must still hear about it, once
    assert.equal(await deliver(msg({ text: "Scusate, chiamatemi pure", ts: minute(5) })), "human");
    assert.equal(alerts(), 2);
    await deliver(msg({ text: "Ci siete?", ts: minute(7) }));
    assert.equal(alerts(), 2);
    await deliver(msg({ text: "Resto in attesa", ts: minute(50) }));
    assert.equal(alerts(), 3);
    const later = mails.slice(-4);
    assert.ok(later.every((m) => m.subject.startsWith("Risposta su WhatsApp: Lead Prova")), later[0].subject);
    assert.ok(later.every((m) => m.html.includes("l'invio su WhatsApp resta bloccato") && m.text.includes("meglio telefonare")), later[0].text);
    assert.ok(later.every((m) => !m.html.includes("Si risponde dalla scheda nel CRM")), later[0].text);
  });

  await ok("server di posta fermo o che rifiuta: il CRM risponde subito al servizio WhatsApp", async () => {
    mailServer = "fermo";
    const quick = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("il CRM aspetta il server di posta")), 5_000).unref())]);
    assert.equal((await quick(handleInbound(msg({ ts: minute(0) })))).handled, "logged-no-bot");
    await settle();
    handedOver();
    assert.equal((await quick(handleInbound(msg({ ts: minute(60) })))).handled, "human");
    await settle();
    assert.equal((await quick(handleInbound(msg({ text: "STOP", ts: minute(61) })))).handled, "stop");
    await settle();
    mailServer = "rifiuta";
    assert.equal(await deliver(msg({ ts: minute(120) })), "human");
  });

  await ok("storia della chat non leggibile: meglio un avviso in più che nessuno", async () => {
    historyBroken = true;
    await deliver(msg({ ts: minute(0) }));
    await deliver(msg({ ts: minute(1) }));
    assert.equal(alerts(), 2);
  });

  await ok("chat rimasta da una scheda cancellata: la risposta va alla scheda che c'è ancora, con l'avviso", async () => {
    const left = leftBehind();
    assert.equal(await deliver(msg()), "logged-no-bot");
    assert.equal(alerts(), 1);
    assert.ok(mails.every((m) => m.html.includes("/leads/lead1")), mails[0].html);
    assert.equal(await deliver(msg({ fromMe: true })), "outgoing-logged");
    assert.deepEqual(col("vd_messages").map((m) => m.leadId), ["lead1", "lead1"]);
    assert.equal(left.lastInboundAt, null, "la chat rimasta non si tocca");
  });

  await ok("la scheda che c'è ha una sua chat, più vecchia di quelle rimaste: vale la sua", async () => {
    const own = older(handedOver());
    leftBehind("prima");
    leftBehind("seconda");
    assert.equal(await deliver(msg({ ts: minute(0) })), "human");
    assert.equal(alerts(), 1);
    assert.equal(own.lastInboundAt, new Date(minute(0)).toISOString());
  });

  await ok("domande guidate in corso e chat rimasta più recente: la risposta finale qualifica sulla chat della scheda", async () => {
    col("vd_settings")[0].data = JSON.stringify({ bot: { enabled: false, handoffUserIds: ["avvisi1"] }, playbook: { enabled: true } });
    Object.assign(older(handedOver()), { state: "in_attesa", step: 2, answers: JSON.stringify([{ q: "uno", a: "a" }, { q: "due", a: "b" }]), seqLog: JSON.stringify({ created: ago(3) }) });
    leftBehind();
    assert.equal(await deliver(msg()), "qualified");
    assert.match(String(col("notifications")[0]?.body), /Punteggio \d+\/100/);
  });

  await ok("chat rimasta e nessuna scheda con quel numero: vale come un numero sconosciuto, anche per lo STOP", async () => {
    col("leads").length = 0;
    const left = leftBehind();
    assert.equal(await deliver(msg()), "unknown-number");
    assert.equal(await deliver(msg({ text: "STOP" })), "stop-no-lead");
    assert.equal(alerts(), 0);
    assert.deepEqual(col("vd_messages").map((m) => [m.leadId || null, m.phoneE164]), [[null, `+${PHONE}`], [null, `+${PHONE}`]]);
    assert.equal(col("lead_events").length, 0, "niente scritto sotto la scheda cancellata");
    assert.equal(left.lastInboundAt, null);
  });

  await ok("STOP con una chat rimasta: vale per la scheda che c'è, con il suo avviso", async () => {
    const left = leftBehind();
    assert.equal(await deliver(msg({ text: "STOP" })), "stop");
    assert.equal(alerts(), 1);
    assert.ok(mails.every((m) => m.subject.startsWith("STOP su WhatsApp: Lead Prova")), mails[0].subject);
    assert.deepEqual([...new Set(col("lead_events").map((e) => e.leadId))], ["lead1"]);
    assert.equal(col("vd_conversations").find((c) => c.leadId === "lead1")?.state, "fermo");
    assert.equal(left.lastInboundAt, null);
  });

  await ok("solo l'identificativo della chat (senza numero) e chat rimasta: arriva lo stesso alla scheda", async () => {
    const chatId = "999000111@lid";
    leftBehind("rimasta", { chatIds: JSON.stringify([chatId]) });
    assert.equal(await deliver(msg({ phone: null, chatId })), "logged-no-bot");
    assert.equal(alerts(), 1);
    assert.deepEqual([col("vd_messages")[0].leadId, col("vd_messages")[0].phoneE164], ["lead1", `+${PHONE}`]);
  });

  await ok("scheda della chat non leggibile: errore e niente salvato, così il servizio WhatsApp ritenta", async () => {
    handedOver();
    cardsBroken = true;
    const m = msg();
    await assert.rejects(handleInbound(m));
    await settle();
    assert.equal(col("vd_messages").length, 0);
    cardsBroken = false;
    assert.equal(await deliver(m), "human");
    assert.equal(alerts(), 1);
  });

  await ok("due messaggi nello stesso istante: almeno un avviso", async () => {
    await Promise.all([handleInbound(msg({ ts: minute(0) })), handleInbound(msg({ ts: minute(0) }))]);
    await settle();
    assert.ok(alerts() >= 1);
  });

  assert.deepEqual(unhandled, []);
  console.log(`\n${n} gruppi di prove superati`);
  appwrite.close();
  appwrite.closeAllConnections();
}

main().catch((e) => { console.error(e); process.exit(1); });
