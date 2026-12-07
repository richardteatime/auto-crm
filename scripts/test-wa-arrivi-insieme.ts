// Lead che arrivano insieme dal modulo Meta (via Make): un benvenuto per numero e il tetto giornaliero rispettato anche
// quando arrivano nello stesso istante (prova di carico del 07/12: 45 insieme → 45 messaggi col tetto a 40; la stessa
// persona da due moduli insieme → due benvenuti). ingestLead e benvenuto veri contro un finto Appwrite (con l'indice
// unico su externalId come in produzione) e un finto servizio WhatsApp lento, su 127.0.0.1: nessun dato o messaggio vero.
// node_modules/.bin/tsx scripts/test-wa-arrivi-insieme.ts
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import Module from "node:module";
import type { AddressInfo } from "node:net";
import nodemailer from "nodemailer";

// Under tsx, require(".../metadata.min.json") picks the .json.js next to it and comes back wrapped in { default }
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => { default?: unknown } };
const load = loader._load;
loader._load = function (this: unknown, request, ...rest) {
  const out = load.call(this, request, ...rest);
  return /metadata\.min\.json$/.test(request) && out.default ? (out.default as typeof out) : out;
};

type Doc = Record<string, unknown> & { $id: string };
type Q = { method: string; attribute?: string; values: unknown[] };
const store = new Map<string, Doc[]>();
const col = (name: string) => { let c = store.get(name); if (!c) store.set(name, (c = [])); return c; };
let busy = 0;
let lastHit = 0;
let seq = 0;

function insert(name: string, id: string, data: Record<string, unknown>): Doc {
  const at = new Date().toISOString();
  const d: Doc = { ...data, $id: id, $createdAt: at, $updatedAt: at };
  col(name).push(d);
  return d;
}

function select(docs: Doc[], queries: Q[]): Doc[] {
  let out = [...docs];
  for (const q of queries) {
    const v = (d: Doc) => d[q.attribute!];
    if (q.method === "equal") out = out.filter((d) => q.values.includes(v(d)));
    else if (q.method === "notEqual") out = out.filter((d) => !q.values.includes(v(d)));
    else if (q.method === "contains") out = out.filter((d) => String(v(d) ?? "").includes(String(q.values[0])));
    else if (q.method === "greaterThanEqual") out = out.filter((d) => String(v(d)) >= String(q.values[0]));
    else if (q.method === "greaterThan") out = out.filter((d) => String(v(d)) > String(q.values[0]));
    else if (q.method === "lessThan") out = out.filter((d) => String(v(d)) < String(q.values[0]));
    else if (q.method === "lessThanEqual") out = out.filter((d) => String(v(d)) <= String(q.values[0]));
    else if (q.method === "isNull") out = out.filter((d) => v(d) == null);
    else if (q.method === "isNotNull") out = out.filter((d) => v(d) != null);
    else if (!["limit", "cursorAfter", "orderAsc", "orderDesc", "select"].includes(q.method)) throw new Error(`query non prevista: ${q.method}`);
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

const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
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
  if (/^\/v1\/users/.test(url.pathname)) return reply(200, { $id: "u1", name: "Leo Prova", email: "leo@prova.invalid", labels: [], users: [], total: 0 });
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
    const data = (b.data ?? {}) as Record<string, unknown>;
    // like the unique index leads_external_id (scripts/setup-leads.ts)
    if (name === "leads" && data.externalId && col("leads").some((d) => d.externalId === data.externalId)) {
      return reply(409, { message: "Document with the requested ID already exists.", code: 409, type: "document_already_exists" });
    }
    return reply(201, insert(name, !b.documentId || b.documentId === "unique()" ? `d${++seq}` : String(b.documentId), data));
  }
  const doc = col(name).find((d) => d.$id === id);
  if (!doc) return reply(404, { message: "Document not found", code: 404, type: "document_not_found" });
  if (req.method === "PATCH") Object.assign(doc, (await readBody(req)).data, { $updatedAt: new Date().toISOString() });
  return reply(200, doc);
});

// Fake WhatsApp service: each message takes a while to leave, like the real one. A number ending in `slow` takes 3 s
const sends: string[] = [];
const delivered: string[] = [];
let slow = "";
const gateway = createServer(async (req, res) => {
  busy++;
  const b = await readBody(req);
  const done = (data: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
    busy--;
    lastHit = Date.now();
  };
  if (req.url === "/status") return done({ status: "connected", reason: null, phone: "390000000000", qr: null });
  if (req.url !== "/send") return done({ ok: false, error: "non previsto" });
  sends.push(String(b.phone));
  const n = sends.length;
  const wait = slow && String(b.phone).endsWith(slow) ? 3_000 : 300;
  setTimeout(() => {
    delivered.push(String(b.phone));
    done({ ok: true, chatId: `${String(b.phone).slice(1)}@s.whatsapp.net`, lid: null, id: `wa-${n}` });
  }, wait);
});

nodemailer.createTransport = (() => ({ sendMail: async () => ({}) })) as unknown as typeof nodemailer.createTransport;
// Cal.com (free times for the welcome): answered here, nothing leaves this computer
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = String(input instanceof Request ? input.url : input);
  if (u.startsWith("https://api.cal.com/")) {
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return new Response(JSON.stringify({ data: { [day]: [{ start: `${day}T11:30:00.000Z` }, { start: `${day}T17:00:00.000Z` }] } }), { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;

/** The first contact is not awaited by the intake: wait until nothing has moved for a moment */
async function settle() {
  do await new Promise((r) => setTimeout(r, 50));
  while (busy > 0 || Date.now() - lastHit < 600);
}

function reset() {
  store.clear();
  sends.length = 0;
  delivered.length = 0;
  slow = "";
  insert("vd_settings", "main", { data: JSON.stringify({ bot: { enabled: false } }) });
}
const lead = (i: number, over: Record<string, unknown> = {}) => ({
  externalId: `meta-${i}`, name: `Prova ${i}`, phone: `+39 333 ${String(1000000 + i).slice(-7)}`, email: `prova${i}@prova.invalid`,
  company: null, service: null, formData: {}, line: "ecommerce", context: { campaign: "VendiOra", form: "v3" }, ...over,
});
const welcomes = () => col("vd_messages").filter((m) => m.author === "welcome");
const cards = () => col("leads").length;

let n = 0;
const ok = async (name: string, fn: () => Promise<void>) => { reset(); await fn(); await settle(); n++; console.log("ok ", name); };

async function main() {
  await new Promise<void>((r) => appwrite.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
  // set before importing: these modules read the environment when loaded. Nothing here points outside this computer
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "CRM_ACCESS_LABEL", "LEADS_DATABASE_ID", "VENDIORA_ENABLED", "WA_DAILY_FIRST_CONTACTS", "LEAD_ROUTING"]) delete process.env[k];
  Object.assign(process.env, {
    NEXT_PUBLIC_APPWRITE_ENDPOINT: `http://127.0.0.1:${(appwrite.address() as AddressInfo).port}/v1`,
    APPWRITE_PROJECT_ID: "prova", APPWRITE_API_KEY: "prova", APPWRITE_DATABASE_ID: "crm",
    // node-appwrite 17 and the fetch of Node 26 don't get along (the Dockerfile runs Node 22): use its own fetch here
    FORCE_NODE_FETCH: "1",
    WA_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, WA_GATEWAY_SECRET: "segreto-di-prova",
    VENDIORA_WELCOME_ENABLED: "1", APP_URL: "https://crm.prova.invalid",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", SMTP_PASS: "prova", LEAD_ALERT_EMAILS: "uno@prova.invalid",
  });
  const unhandled: unknown[] = [];
  process.on("unhandledRejection", (e) => unhandled.push(e));
  const { ingestLead } = await import("../src/lib/leads/service");
  const { onNewLead } = await import("../src/lib/vendiora/bot");

  await ok("25 lead diversi nello stesso secondo: 25 schede e 25 benvenuti, uno per numero", async () => {
    const t0 = Date.now();
    const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => ingestLead(lead(i) as never, "meta_form")));
    assert.ok(Date.now() - t0 < 5_000, "il CRM risponde a Make senza aspettare WhatsApp");
    assert.equal(rs.filter((r) => r.duplicate).length, 0);
    await settle();
    assert.equal(cards(), 25);
    assert.equal(welcomes().length, 25);
    assert.equal(new Set(sends).size, 25);
    console.log(`    (ultimo benvenuto ${((Date.now() - t0) / 1000).toFixed(1)} s dopo l'arrivo, con 0,3 s a messaggio)`);
  });

  await ok("lo stesso lead Meta mandato due volte insieme (Make che riprova): una scheda, un benvenuto", async () => {
    await Promise.all([ingestLead(lead(1) as never, "meta_form"), ingestLead(lead(1) as never, "meta_form")]);
    await settle();
    assert.equal(cards(), 1);
    assert.equal(welcomes().length, 1);
  });

  await ok("un lead ancora in fila ripreso dalla coda dei 2 minuti: un benvenuto solo", async () => {
    // after a burst a lead can wait its turn longer than the 90 s after which the queue looks at it: in line twice
    const { lead: l } = await ingestLead(lead(1) as never, "meta_form");
    await onNewLead(l);
    await settle();
    assert.equal(welcomes().length, 1);
    assert.equal(sends.length, 1);
  });

  await ok("la stessa persona da due moduli nello stesso momento: due schede, UN benvenuto", async () => {
    await Promise.all([ingestLead(lead(1) as never, "meta_form"), ingestLead(lead(2, { phone: lead(1).phone }) as never, "meta_form")]);
    await settle();
    assert.equal(cards(), 2);
    assert.equal(welcomes().length, 1);
    assert.equal(sends.length, 1);
    assert.ok(col("lead_events").some((e) => String(e.note).includes("questo numero l'ha già ricevuto")), "la seconda scheda lo dice");
  });

  await ok("45 lead nello stesso istante col tetto di 40: 40 benvenuti, 5 rimandati", async () => {
    await Promise.all(Array.from({ length: 45 }, (_, i) => ingestLead(lead(100 + i) as never, "meta_form")));
    await settle();
    assert.equal(cards(), 45);
    assert.equal(welcomes().length, 40);
    assert.equal(new Set(sends).size, 40);
  });

  await ok("45 lead in fila col tetto di 40: 40 benvenuti, come prima", async () => {
    for (let i = 0; i < 45; i++) { await ingestLead(lead(200 + i) as never, "meta_form"); await settle(); }
    assert.equal(welcomes().length, 40);
  });

  await ok("un primo contatto bloccato non ferma quelli dopo: il turno passa dopo l'attesa massima", async () => {
    const line = (globalThis as { __vendioraFirstContacts?: { maxWaitMs?: number } }).__vendioraFirstContacts!;
    const last7 = (phone: string) => phone.replace(/\D/g, "").slice(-7);
    line.maxWaitMs = 500; // 90 s in the CRM
    slow = last7(lead(1).phone);
    try {
      await ingestLead(lead(1) as never, "meta_form");
      await new Promise((r) => setTimeout(r, 100)); // lead 1 is now sending, for 3 s
      await ingestLead(lead(2) as never, "meta_form");
      await settle();
    } finally {
      delete line.maxWaitMs;
    }
    assert.equal(welcomes().length, 2);
    assert.deepEqual(delivered.map(last7), [last7(lead(2).phone), slow], "il secondo parte mentre il primo è ancora bloccato");
  });

  assert.deepEqual(unhandled, []);
  console.log(`\n${n} gruppi di prove superati`);
  for (const s of [appwrite, gateway]) { s.close(); s.closeAllConnections(); }
}

main().catch((e) => { console.error(e); process.exit(1); });
