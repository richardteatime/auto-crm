// Benvenuto quando il bot WhatsApp non si raggiunge: quando la coda riprova e quando no (niente doppioni).
// waSend vero contro un finto servizio su 127.0.0.1, nessun messaggio vero e nessun database: node_modules/.bin/tsx scripts/test-wa-ritento.ts
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { WelcomeDeps } from "../src/lib/vendiora/welcome";

const lead = { id: "l1", name: "Prova", line: "ecommerce" as const, source: "meta_form" as const, phoneE164: "+390000000000" };

type Answer = (req: IncomingMessage, res: ServerResponse) => void;
const json = (code: number, body: object): Answer => (_req, res) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
const plain = (code: number, body: string): Answer => (_req, res) => { res.writeHead(code, { "Content-Type": "text/plain" }); res.end(body); };
const silent: Answer = () => {};
/** The request arrives whole, then the connection drops with no answer: the message may have left */
const hangUp: Answer = (req) => { req.on("end", () => req.socket.destroy()); req.resume(); };

const listen = (s: Server, port = 0) => new Promise<number>((resolve) => s.listen(port, "127.0.0.1", () => resolve((s.address() as AddressInfo).port)));
const close = (s: Server) => new Promise<void>((resolve) => { s.close(() => resolve()); s.closeAllConnections(); });
/** A port nobody listens on */
async function freePort(): Promise<number> { const s = createServer(); const port = await listen(s); await close(s); return port; }

const netError = (url: string, ms = 10_000): Promise<unknown> =>
  fetch(url, { method: "POST", body: "{}", signal: AbortSignal.timeout(ms) }).then(() => assert.fail("la richiesta doveva fallire"), (e: unknown) => e);
const shape = (e: unknown) => {
  const c = (e as { cause?: { code?: string; syscall?: string; errors?: { code?: string; syscall?: string }[] } }).cause;
  return c ? JSON.stringify((c.errors ?? [c]).map((x) => [x.code, x.syscall])) : (e as Error).name;
};

let n = 0;
const ok = async (name: string, fn: () => Promise<void>) => { await fn(); n++; console.log("ok ", name); };

async function main() {
  const port = await freePort();
  process.env.WA_GATEWAY_URL = `http://127.0.0.1:${port}`;
  process.env.WA_GATEWAY_SECRET = "segreto-di-prova";
  // imported here: wa.ts reads the address when it is loaded
  const { isWaUnsent, waSend } = await import("../src/lib/vendiora/wa");
  const { sendWelcomeKit } = await import("../src/lib/vendiora/welcome");

  async function welcome() {
    const notes: string[] = [];
    const deps: WelcomeDeps = {
      enabled: () => true,
      configured: () => true,
      sendText: waSend,
      sendDoc: async () => ({ chatId: "c", lid: null, id: "d" }),
      readGuide: async () => Buffer.from("pdf"),
      saveMessage: (async () => null) as unknown as WelcomeDeps["saveMessage"],
      saveEvent: (async (e: { note: string | null }) => { notes.push(e.note || ""); }) as unknown as WelcomeDeps["saveEvent"],
      otherLeadsWithPhone: async () => [],
      eventsOf: async () => [],
      consultantName: async () => "Leonardo",
      freeSlots: async () => [],
      now: () => "2026-12-04T00:00:00.000Z",
    };
    return { result: await sendWelcomeKit(lead as Parameters<typeof sendWelcomeKit>[0], deps), notes };
  }

  /** Nothing left: no "already tried" note, so the queue sends it later */
  async function expectRetry() {
    const { result, notes } = await welcome();
    assert.equal(result.sent, false);
    assert.equal(result.offline, true, `doveva restare in coda, invece: ${notes.join(" | ")}`);
    assert.deepEqual(notes, []);
  }

  /** The message may have left, or can never leave: one note, never sent again */
  async function expectFinal() {
    const { result, notes } = await welcome();
    assert.equal(result.sent, false);
    assert.equal(result.offline, undefined, "non doveva essere ritentato");
    assert.deepEqual(notes, [`WhatsApp: benvenuto NON inviato (${result.reason})`]);
  }

  await ok("servizio spento (porta chiusa, vero ECONNREFUSED): resta in coda", expectRetry);

  let answer: Answer = silent;
  let received = 0;
  const gateway = createServer((req, res) => { received++; res.setHeader("Connection", "close"); answer(req, res); });
  await listen(gateway, port);
  const reaching = async (a: Answer, check: () => Promise<void>) => { answer = a; received = 0; await check(); assert.equal(received, 1, "una sola richiesta"); };

  await ok("invio riuscito attraverso il finto servizio", () => reaching(json(200, { ok: true, chatId: "c", id: "t" }), async () => {
    assert.deepEqual((await welcome()).result, { sent: true });
  }));

  const retried: [string, Answer][] = [
    ["numero scollegato (409 del bot)", json(409, { error: "WhatsApp non collegato (reconnecting)" })],
    ["proxy senza servizio dietro (503 non del bot)", plain(503, "no available server")],
    ["proxy senza rotta (404 non del bot)", plain(404, "404 page not found\n")],
  ];
  for (const [name, a] of retried) await ok(`${name}: resta in coda`, () => reaching(a, expectRetry));

  const final: [string, Answer][] = [
    ["verifica del numero fallita (503 del bot, può ripetersi a numero collegato)", json(503, { error: "Verifica del numero fallita, riprova" })],
    ["502 del proxy", plain(502, "Bad Gateway")],
    ["504 del proxy", plain(504, "Gateway Timeout")],
    ["errore del bot (500)", json(500, { error: "Connection Closed" })],
    ["404 del bot", json(404, { error: "not found" })],
    ["numero senza WhatsApp (422)", json(422, { error: "Questo numero non ha WhatsApp" })],
    ["collegamento caduto dopo l'arrivo della richiesta", hangUp],
  ];
  for (const [name, a] of final) await ok(`${name}: definitivo`, () => reaching(a, expectFinal));

  await ok("errori di rete veri: ritentabili solo se il collegamento non si è mai aperto", async () => {
    const twoAddresses = await netError(`http://localhost:${await freePort()}/send`);
    const noSuchName = await netError("http://bot.invalid/send");
    answer = silent;
    const tooSlow = await netError(`http://127.0.0.1:${port}/send`, 300);
    console.log(`    localhost chiuso ${shape(twoAddresses)} · nome inesistente ${shape(noSuchName)} · tempo scaduto ${shape(tooSlow)}`);
    assert.equal(isWaUnsent(twoAddresses), true);
    assert.equal(isWaUnsent(noSuchName), true);
    assert.equal(isWaUnsent(tooSlow), false);
    assert.equal(isWaUnsent(new Error("The operation was aborted due to timeout")), false);
    assert.equal(isWaUnsent(undefined), false);
  });

  await close(gateway);
  console.log(`\n${n} prove superate`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
