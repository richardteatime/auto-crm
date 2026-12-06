// Prova della sessione WhatsApp (riavvio, caduta di rete, QR) sul server.mjs vero, con Baileys finto.
// Niente rete verso WhatsApp, nessun messaggio, nessuna sessione vera: tutto in una cartella temporanea.
//   node --test wa-gateway/session.test.mjs
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = process.env.GATEWAY_SERVER || fileURLToPath(new URL("./server.mjs", import.meta.url));
const SECRET = "segreto-di-prova";

// Come Baileys 7.0.0-rc14 salva una sessione collegata col QR: `me` e `account`, `registered` resta false.
const QR_SESSION = { registered: false, me: { id: "390000000000:1@s.whatsapp.net", name: "prova" }, account: { details: "finto" } };
// Servizio aperto ma QR mai inquadrato: nessun `me`.
const NEVER_SCANNED = { registered: false, noiseKey: "finto" };

// Baileys finto: apre una sessione con `me`, altrimenti mostra il QR. La prova comanda il resto via IPC.
const FAKE_BAILEYS = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DisconnectReason = {
  connectionClosed: 428, connectionLost: 408, connectionReplaced: 440, timedOut: 408, loggedOut: 401,
  badSession: 500, restartRequired: 515, multideviceMismatch: 411, forbidden: 403, unavailableService: 503,
};
export const Browsers = { macOS: (name) => ["Mac OS", name, "0"] };
export const fetchLatestBaileysVersion = async () => ({ version: [2, 3000, 0] });
// Come la libreria vera: se non riesce a leggere WhatsApp Web non lancia errori, rende la sua predefinita con isLatest false
export const fetchLatestWaWebVersion = async () =>
  process.env.FAKE_WAWEB === "fail" ? { version: [2, 3000, 1], isLatest: false, error: { message: "finto" } } : { version: [2, 3000, 999], isLatest: true };
export const normalizeMessageContent = (m) => m;
export async function useMultiFileAuthState(dir) {
  const file = join(dir, "creds.json");
  let creds;
  try { creds = JSON.parse(readFileSync(file, "utf8")); } catch { creds = { registered: false }; }
  return { state: { creds, keys: {} }, saveCreds: async () => writeFileSync(file, JSON.stringify(creds)) };
}

const sockets = [];
process.on("message", (m) => sockets[m.n].emit(m.event, m.data));

export default function makeWASocket({ auth, version }) {
  const handlers = {};
  const emit = (event, data) => (handlers[event] || []).forEach((f) => f(data));
  const ev = { on: (event, f) => (handlers[event] ||= []).push(f) };
  ev.on("creds.update", (u) => Object.assign(auth.creds, u)); // la libreria vera fa lo stesso, per prima
  const n = sockets.push({ emit }) - 1;
  setTimeout(() => emit("connection.update", auth.creds.me ? { connection: "open" } : { qr: "qr-finto" }), 20);
  process.send({ n, login: Boolean(auth.creds.me), version });
  return {
    ev, signalRepository: {}, get user() { return auth.creds.me; },
    end() {}, logout: async () => {}, onWhatsApp: async () => [], sendPresenceUpdate: async () => {},
    sendMessage: async () => { throw new Error("la prova non manda messaggi"); },
  };
}
`;
const FAKE_PINO = `
export default function pino() { const l = { info() {}, warn() {}, error() {}, fatal() {}, child: () => l }; return l; }
`;
const FAKE_QRCODE = `
export default { toDataURL: async (s) => "data:text/plain," + s };
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`non successo entro ${ms} ms: ${what}`);
    await sleep(50);
  }
}

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** Una copia di server.mjs con i pacchetti finti e una cartella /data tutta sua */
async function gateway(t, creds, { env = {}, savedVersion } = {}) {
  const root = mkdtempSync(join(tmpdir(), "wa-gateway-prova-"));
  const data = join(root, "data");
  const credsFile = join(data, "session", "creds.json");
  const versionFile = join(data, "wa-version.json");
  const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  for (const [name, code] of [["@whiskeysockets/baileys", FAKE_BAILEYS], ["pino", FAKE_PINO], ["qrcode", FAKE_QRCODE]]) {
    put(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, type: "module", exports: "./index.js" }));
    put(join(root, "node_modules", name, "index.js"), code);
  }
  copyFileSync(SERVER, join(root, "server.mjs"));
  if (creds) put(credsFile, JSON.stringify(creds));
  if (savedVersion) put(versionFile, JSON.stringify(savedVersion));

  const g = { sockets: [], child: null, stderr: "" };
  g.savedVersion = () => (existsSync(versionFile) ? JSON.parse(readFileSync(versionFile, "utf8")) : null);
  const port = await freePort();
  const api = async (path, method = "GET") => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "X-WA-Secret": SECRET } });
    return r.json();
  };

  g.boot = async () => {
    g.sockets.length = 0;
    g.child = spawn(process.execPath, ["server.mjs"], {
      cwd: root, stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { PATH: process.env.PATH, PORT: String(port), WA_GATEWAY_SECRET: SECRET, DATA_DIR: data, ...env },
    });
    g.child.on("message", (m) => g.sockets.push(m));
    g.child.stderr.on("data", (d) => { g.stderr += d; });
    await until(`il servizio risponde ${g.stderr}`, () => api("/health").then((h) => h.ok).catch(() => false));
  };
  g.shutdown = async () => {
    if (!g.child || g.child.exitCode !== null) return;
    const gone = new Promise((r) => g.child.once("exit", r));
    g.child.kill("SIGTERM");
    await gone;
  };
  g.status = () => api("/status");
  g.connect = () => api("/connect", "POST");
  g.waitStatus = (status, ms) => until(`stato «${status}»`, async () => { const s = await g.status(); return s.status === status && s; }, ms);
  g.waitSockets = (n, ms) => until(`${n} collegamenti aperti (ora ${g.sockets.length})`, () => g.sockets.length >= n, ms);
  g.emit = (event, d) => g.child.send({ n: g.sockets.length - 1, event, data: d });
  g.drop = (statusCode) => g.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode } } } });
  g.savedCreds = () => (existsSync(credsFile) ? JSON.parse(readFileSync(credsFile, "utf8")) : null);

  t.after(async () => { await g.shutdown(); rmSync(root, { recursive: true, force: true }); });
  await g.boot();
  return g;
}

/** Sessione collegata e aperta. /connect non fa nulla se il servizio e' gia' ripartito da solo */
async function connected(t) {
  const g = await gateway(t, QR_SESSION);
  await g.connect();
  await g.waitStatus("connected");
  return g;
}

describe("sessione WhatsApp del gateway", { concurrency: true }, () => {
  test("collegata col QR: dopo un riavvio riparte da sola", async (t) => {
    const g = await gateway(t, QR_SESSION);
    await g.waitSockets(1, 2000);
    assert.equal(g.sockets[0].login, true);
    assert.equal((await g.waitStatus("connected")).phone, "390000000000");
  });

  test("collegata col QR: dopo una caduta di rete (408) si ricollega", async (t) => {
    const g = await connected(t);
    g.drop(408);
    await g.waitSockets(2);
    await g.waitStatus("connected");
    assert.deepEqual(g.savedCreds(), QR_SESSION);
  });

  test("dal primo QR: scansione, caduta di rete e riavvio, senza nuovo QR", async (t) => {
    const g = await gateway(t);
    await g.connect();
    assert.equal((await g.waitStatus("qr")).qr, "data:text/plain,qr-finto");
    g.emit("creds.update", { me: QR_SESSION.me, account: QR_SESSION.account }); // il telefono inquadra
    g.drop(515); // WhatsApp chiede di riaprire subito dopo la scansione
    await g.waitSockets(2);
    await g.waitStatus("connected");
    assert.equal(g.savedCreds().registered, false);

    g.drop(408);
    await g.waitSockets(3);
    await g.waitStatus("connected");

    await g.shutdown();
    await g.boot();
    await g.waitSockets(1, 2000);
    assert.equal(g.sockets[0].login, true);
    await g.waitStatus("connected");
  });

  for (const [caso, creds] of [["cartella vuota", undefined], ["creds.json senza telefono", NEVER_SCANNED]]) {
    test(`QR mai inquadrato (${caso}): scade e non riparte`, async (t) => {
      const g = await gateway(t, creds);
      await sleep(500);
      assert.equal(g.sockets.length, 0, "all'avvio non si collega");
      await g.connect();
      await g.waitStatus("qr");
      g.drop(408);
      assert.equal((await g.waitStatus("disconnected")).reason, "QR scaduto");
      await sleep(2500);
      assert.equal(g.sockets.length, 1, "nessun nuovo tentativo");

      await g.shutdown();
      await g.boot();
      await sleep(500);
      assert.equal(g.sockets.length, 0, "nemmeno dopo un riavvio");
    });
  }

  test("errore generico (500): la sessione resta e si riprova", async (t) => {
    const g = await connected(t);
    g.drop(500);
    await g.waitSockets(2);
    await g.waitStatus("connected");
    assert.deepEqual(g.savedCreds(), QR_SESSION);
  });

  for (const code of [401, 411]) {
    test(`scollegata dal telefono (${code}): sessione cancellata, nessun tentativo`, async (t) => {
      const g = await connected(t);
      g.drop(code);
      await g.waitStatus("logged_out");
      await sleep(2000);
      assert.equal(g.sockets.length, 1);
      assert.equal(g.savedCreds(), null);
    });
  }

  test("versione: usa quella attuale di WhatsApp Web e la salva", async (t) => {
    const g = await gateway(t, QR_SESSION);
    await g.waitSockets(1, 2000);
    assert.deepEqual(g.sockets[0].version, [2, 3000, 999]);
    assert.deepEqual(g.savedVersion(), [2, 3000, 999]);
  });

  for (const [caso, savedVersion, expected] of [
    ["nessuna salvata: quella fissata nel codice", undefined, [2, 3000, 1057611741]],
    ["usa l'ultima letta", [2, 3000, 1234], [2, 3000, 1234]],
  ]) {
    test(`versione, WhatsApp Web non risponde (${caso}), mai la predefinita della libreria`, async (t) => {
      const g = await gateway(t, QR_SESSION, { env: { FAKE_WAWEB: "fail" }, savedVersion });
      await g.waitSockets(1, 2000);
      assert.deepEqual(g.sockets[0].version, expected);
      assert.notDeepEqual(g.sockets[0].version, [2, 3000, 1]);
    });
  }

  test("versione rifiutata (405): la sessione resta, si vede il motivo e si riprova", async (t) => {
    const g = await connected(t);
    g.drop(405);
    assert.match((await g.waitStatus("reconnecting")).reason, /versione/);
    await g.waitSockets(2);
    assert.equal((await g.waitStatus("connected")).reason, null);
    assert.deepEqual(g.savedCreds(), QR_SESSION);
  });

  for (const [code, reason] of [[440, "sessione aperta altrove"], [403, "numero bloccato o limitato da WhatsApp"]]) {
    test(`chiusura ${code} («${reason}»): si ferma e tiene la sessione`, async (t) => {
      const g = await connected(t);
      g.drop(code);
      assert.equal((await g.waitStatus("disconnected")).reason, reason);
      await sleep(2000);
      assert.equal(g.sockets.length, 1);
      assert.deepEqual(g.savedCreds(), QR_SESSION);
    });
  }
});
