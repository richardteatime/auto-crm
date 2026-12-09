// Prove della scadenza scelta a mano nell'offerta VendiOra («Valida fino al»): il giorno scelto vale fino a fine
// giornata, ora di Roma, d'inverno e d'estate; niente date passate, al massimo 90 giorni; senza data resta la durata
// di prima. Solo funzioni pure: nessun messaggio, nessun database.
//   node_modules/.bin/tsx scripts/test-offerta-scadenza.ts        (provarlo anche con TZ=UTC e TZ=America/Los_Angeles)
import assert from "node:assert/strict";
import { MAX_OFFER_DAYS, offerValidUntil, romeEndOfDay, romeYmd, type OfferExpiry } from "../src/lib/vendiora/offer-expiry";

let n = 0;
function ok(name: string, fn: () => void) {
  fn();
  n++;
  console.log(`✓ ${name}`);
}

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-09T12:00:00Z"); // mercoledì 9 dicembre 2026, le 13:00 a Roma
/** Same format as {scadenza} in the WhatsApp text (automations.ts dateShort) and on the offer page */
const dateShort = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });
const iso = (r: OfferExpiry) => { assert.ok("iso" in r, JSON.stringify(r)); return r.iso; };
const err = (r: OfferExpiry) => { assert.ok("error" in r, JSON.stringify(r)); return r.error; };

ok("dicembre, ora solare (+1): il 13/12 vale fino alle 23:59:59 di Roma", () => {
  assert.equal(romeEndOfDay("2026-12-13"), "2026-12-13T22:59:59.999Z");
});

ok("estate, ora legale (+2): il 15/07 vale fino alle 23:59:59 di Roma", () => {
  assert.equal(romeEndOfDay("2027-07-15"), "2027-07-15T21:59:59.999Z");
});

ok("giorni del cambio d'ora", () => {
  assert.equal(romeEndOfDay("2027-03-27"), "2027-03-27T22:59:59.999Z"); // sabato: ancora ora solare
  assert.equal(romeEndOfDay("2027-03-28"), "2027-03-28T21:59:59.999Z"); // domenica: ora legale da quella notte
  assert.equal(romeEndOfDay("2026-10-25"), "2026-10-25T22:59:59.999Z"); // domenica: torna l'ora solare
});

ok("date non valide", () => {
  for (const v of ["2026-02-30", "13/12/2026", "2026-12-1", "", "domenica"]) assert.equal(romeEndOfDay(v), null, v);
});

ok("il giorno di oggi è quello di Roma, non quello del server", () => {
  assert.equal(romeYmd(Date.parse("2026-12-09T22:59:59Z")), "2026-12-09"); // 23:59:59 a Roma
  assert.equal(romeYmd(Date.parse("2026-12-09T23:30:00Z")), "2026-12-10"); // 00:30 a Roma
});

ok("offerta della guida DFY Full: scade domenica 13/12 a fine giornata", () => {
  const v = iso(offerValidUntil("2026-12-13", 7, NOW));
  assert.equal(v, "2026-12-13T22:59:59.999Z");
  assert.equal(dateShort(v), "13 dicembre 2026"); // come esce in {scadenza} e sulla pagina dell'offerta
  assert.ok(Date.parse(v) > Date.parse("2026-12-13T22:59:00Z")); // domenica alle 23:59 è ancora valida
  assert.ok(Date.parse(v) < Date.parse("2026-12-13T23:00:00Z")); // a mezzanotte (ora di Roma) è scaduta
});

ok("senza data: come prima, N giorni da adesso", () => {
  assert.equal(iso(offerValidUntil(undefined, 7, NOW)), new Date(NOW + 7 * DAY).toISOString());
  assert.equal(iso(offerValidUntil("", 7, NOW)), new Date(NOW + 7 * DAY).toISOString());
  assert.equal(iso(offerValidUntil(null, 3, NOW)), new Date(NOW + 3 * DAY).toISOString());
});

ok("oggi va bene, una data passata no", () => {
  assert.equal(iso(offerValidUntil("2026-12-09", 7, NOW)), "2026-12-09T22:59:59.999Z");
  assert.match(err(offerValidUntil("2026-12-08", 7, NOW)), /già passata/);
  // 00:30 del 10/12 a Roma: il 9/12 è già passato, anche se in UTC è ancora il 9
  assert.match(err(offerValidUntil("2026-12-09", 7, Date.parse("2026-12-09T23:30:00Z"))), /già passata/);
});

ok(`al massimo ${MAX_OFFER_DAYS} giorni da oggi`, () => {
  const last = romeYmd(NOW + MAX_OFFER_DAYS * DAY);
  assert.equal(last, "2027-03-09");
  iso(offerValidUntil(last, 7, NOW));
  assert.match(err(offerValidUntil("2027-03-10", 7, NOW)), /al massimo tra 90 giorni/);
});

ok("valori strani dal modulo o dall'API", () => {
  for (const v of ["13/12/2026", "2026-02-30", 20261213, {}, "  "]) assert.match(err(offerValidUntil(v, 7, NOW)), /non valida/, String(v));
});

console.log(`\n${n} prove ok`);
