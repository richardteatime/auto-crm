// Prove delle regole pure del bot WhatsApp (STOP, orari di silenzio, conteggio, quando parte il primo contatto): node scripts/test-wa-rules.mts
import assert from "node:assert/strict";
import { HOLD, decideFirstContact, distinctContacts, isOptOutText, isQuietHours, normalizeText, opensReply, romeMidnight, parseHm } from "../src/lib/vendiora/wa-rules.ts";

let n = 0;
const ok = (name: string, fn: () => void) => { fn(); n++; console.log("ok ", name); };
const okAsync = async (name: string, fn: () => Promise<void>) => { await fn(); n++; console.log("ok ", name); };

ok("quando un messaggio del lead apre una nuova risposta", () => {
  const m = (id: string, at: string, direction = "in", text = "ciao") => ({ id, at, direction, text });
  const now = m("m5", "2026-12-05T12:00:00.000+00:00");
  assert.equal(opensReply([], now), true);
  assert.equal(opensReply([now], now), true, "se stesso non conta");
  assert.equal(opensReply([m("m1", "2026-12-05T11:55:00.000Z"), now], now), false);
  assert.equal(opensReply([m("m1", "2026-12-05T11:29:00.000Z"), now], now), true, "più di mezz'ora prima");
  assert.equal(opensReply([m("m1", "2026-12-05T11:59:00.000Z", "out"), now], now), true, "i nostri messaggi non contano");
  assert.equal(opensReply([now, m("m9", "2026-12-05T12:00:05.000Z")], now), true, "uno arrivato dopo non lo zittisce");
  // two messages in the same second: exactly one of them opens the reply
  const twin = m("m6", now.at);
  assert.deepEqual([opensReply([now, twin], now), opensReply([now, twin], twin)], [true, false]);
  // what comes right after a STOP is always a new reply; the one after that is not
  const stop = m("m2", "2026-12-05T11:55:00.000Z", "in", "STOP");
  assert.equal(opensReply([m("m1", "2026-12-05T11:50:00.000Z"), stop, now], now), true);
  assert.equal(opensReply([stop, m("m3", "2026-12-05T11:58:00.000Z"), now], now), false);
});

ok("normalizeText toglie accenti e segni", () => {
  assert.equal(normalizeText("  Più CHIARO, grazie!! "), "piu chiaro grazie");
});

ok("STOP riconosciuti", () => {
  for (const t of ["STOP", "stop.", "Stop grazie", "basta", "BASTA!", "Basta così", "basta per favore", "annulla", "Unsubscribe", "Cancellami", "disiscrivimi",
    "Non scrivermi più", "per favore non scrivermi", "Non voglio più essere contattato", "non voglio ricevere altri messaggi", "smettila di scrivermi", "Togli il mio numero",
    "Non contattarmi", "non mandarmi messaggi"]) assert.equal(isOptOutText(t), true, t);
});

ok("risposte normali NON sono STOP", () => {
  for (const t of ["Vorrei vendere accessori per animali", "tra 2000 e 5000 euro", "basta poco per iniziare", "basta 3 ore a settimana", "ok", "Sì", "grazie!", "quando mi chiamate?",
    "stop and shop è il mio negozio di quartiere che vorrei portare online, ho già un sito fermo da mesi e vorrei capire cosa fare adesso con voi e con Shopify",
    "", "   "]) assert.equal(isOptOutText(t), false, t);
});

ok("parseHm", () => {
  assert.equal(parseHm("08:30", 1), 510);
  assert.equal(parseHm("21:00", 1), 1260);
  assert.equal(parseHm("boh", 77), 77);
  assert.equal(parseHm(undefined, 77), 77);
  assert.equal(parseHm("25:00", 77), 77);
});

ok("orari di silenzio (inverno, Roma = UTC+1)", () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(isQuietHours(at("2026-12-02T05:00:00Z")), true);  // 06:00
  assert.equal(isQuietHours(at("2026-12-02T07:29:00Z")), true);  // 08:29
  assert.equal(isQuietHours(at("2026-12-02T07:30:00Z")), false); // 08:30
  assert.equal(isQuietHours(at("2026-12-02T12:00:00Z")), false); // 13:00
  assert.equal(isQuietHours(at("2026-12-02T19:59:00Z")), false); // 20:59
  assert.equal(isQuietHours(at("2026-12-02T20:00:00Z")), true);  // 21:00
  assert.equal(isQuietHours(at("2026-12-02T23:30:00Z")), true);  // 00:30 del giorno dopo
});

ok("orari di silenzio (estate, Roma = UTC+2)", () => {
  const at = (iso: string) => new Date(iso);
  assert.equal(isQuietHours(at("2026-07-01T06:29:00Z")), true);  // 08:29
  assert.equal(isQuietHours(at("2026-07-01T06:30:00Z")), false); // 08:30
  assert.equal(isQuietHours(at("2026-07-01T18:59:00Z")), false); // 20:59
  assert.equal(isQuietHours(at("2026-07-01T19:00:00Z")), true);  // 21:00
});

ok("orari personalizzati", () => {
  assert.equal(isQuietHours(new Date("2026-12-02T07:00:00Z"), "08:00", "20:00"), false); // 08:00
  assert.equal(isQuietHours(new Date("2026-12-02T19:00:00Z"), "08:00", "20:00"), true);  // 20:00
});

ok("mezzanotte di Roma", () => {
  assert.equal(romeMidnight(new Date("2026-12-02T10:00:00Z")).toISOString(), "2026-12-01T23:00:00.000Z");
  assert.equal(romeMidnight(new Date("2026-12-01T23:30:00Z")).toISOString(), "2026-12-01T23:00:00.000Z"); // 00:30 del 2/12 a Roma
  assert.equal(romeMidnight(new Date("2026-12-01T22:30:00Z")).toISOString(), "2026-11-30T23:00:00.000Z"); // 23:30 dell'1/12 a Roma
  assert.equal(romeMidnight(new Date("2026-07-01T10:00:00Z")).toISOString(), "2026-06-30T22:00:00.000Z");
  assert.equal(romeMidnight(new Date("2026-03-29T12:00:00Z")).toISOString(), "2026-03-28T23:00:00.000Z"); // giorno dell'ora legale: 00:00 è ancora +1
  assert.equal(romeMidnight(new Date("2026-10-25T12:00:00Z")).toISOString(), "2026-10-24T22:00:00.000Z"); // giorno dell'ora solare: 00:00 è ancora +2
});

ok("conteggio dei lead contattati", () => {
  const m = (direction: string, author: string | null, phoneE164: string | null) => ({ direction, author, phoneE164 });
  assert.equal(distinctContacts([
    m("out", "welcome", "+39333111"), m("out", "welcome", "+39333111"), // testo + PDF dello stesso lead
    m("out", "bot", "+39333222"), m("out", "bot", "+39333222"),
    m("out", "Matteo", "+39333444"),            // scritto da una persona: non conta
    m("in", "lead", "+39333555"),               // in arrivo: non conta
    m("out", "welcome", null),                  // senza numero: non conta
  ]), 2);
  assert.equal(distinctContacts([]), 0);
});

const checks = (c: { quiet?: boolean; stop?: boolean; offline?: boolean; cap?: boolean } = {}) => ({
  quiet: () => !!c.quiet,
  optedOut: async () => !!c.stop,
  connected: async () => !c.offline,
  capReached: async () => !!c.cap,
});

await okAsync("un lead appena arrivato parte subito, anche di notte", async () => {
  assert.deepEqual(await decideFirstContact(checks({ quiet: true }), true), { ok: true });
});

await okAsync("un invio rimandato non parte di notte", async () => {
  assert.deepEqual(await decideFirstContact(checks({ quiet: true }), false), { ok: false, reason: HOLD.night });
  assert.deepEqual(await decideFirstContact(checks(), false), { ok: true });
});

await okAsync("STOP e tetto giornaliero valgono anche all'arrivo", async () => {
  assert.deepEqual(await decideFirstContact(checks({ quiet: true, stop: true }), true), { ok: false, reason: HOLD.stop });
  assert.deepEqual(await decideFirstContact(checks({ cap: true }), true), { ok: false, reason: HOLD.cap });
});

await okAsync("numero scollegato: il lead aspetta, all'arrivo e in coda", async () => {
  assert.deepEqual(await decideFirstContact(checks({ offline: true }), true), { ok: false, reason: HOLD.offline });
  assert.deepEqual(await decideFirstContact(checks({ offline: true }), false), { ok: false, reason: HOLD.offline });
  assert.deepEqual(await decideFirstContact(checks({ offline: true, stop: true }), true), { ok: false, reason: HOLD.stop });
});

console.log(`\n${n} gruppi di prove superati`);
