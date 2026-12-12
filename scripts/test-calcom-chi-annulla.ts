// Prove di «chi ha annullato la call su Cal.com»: il CRM dice «[nome] ha annullato la call» solo quando Cal.com
// indica l'email di chi aveva prenotato; se Cal.com non dice niente scrive «non si sa da chi». Dati inventati:
// nessun messaggio, nessun database, nessuna chiamata a Cal.com.
//   node_modules/.bin/tsx scripts/test-calcom-chi-annulla.ts
import assert from "node:assert/strict";
import { CALENDAR_SYNC_REASON, cancelHint, cancelWho, type CancelFacts } from "../src/lib/vendiora/calcom-who";
import { parseCal } from "../src/lib/vendiora/calcom";

let n = 0;
function ok(name: string, fn: () => void) {
  fn();
  n++;
  console.log(`✓ ${name}`);
}

const ORG = "info@esempio-organizzatore.it";
const LEAD = "lead.prova@example.com";
const base: CancelFacts = { trigger: "BOOKING_CANCELLED", cancelledBy: null, organizerEmail: ORG, attendees: [{ email: LEAD }], cancelReason: null, requestReschedule: false };

/** Webhook body shaped like Cal.com's BOOKING_CANCELLED (only the fields the CRM reads) */
const body = (p: Record<string, unknown>) => ({
  triggerEvent: "BOOKING_CANCELLED",
  createdAt: "2026-12-12T15:35:31.000Z",
  payload: {
    uid: "uid-prova", title: "Call conoscitiva VendiOra", type: "call", startTime: "2026-12-14T14:30:00.000Z",
    organizer: { email: "Info@Esempio-Organizzatore.it", name: "VendiOra" },
    attendees: [{ email: "Lead.Prova@Example.com", name: "Lead Prova" }],
    status: "CANCELLED",
    ...p,
  },
});

ok("Cal.com non dice chi (il caso del 12/12): «non si sa da chi», mai «ha annullato»", () => {
  assert.deepEqual(cancelWho(base), { who: "sconosciuto", label: "non si sa da chi" });
  assert.deepEqual(cancelWho({ ...base, cancelledBy: "  " }), { who: "sconosciuto", label: "non si sa da chi" });
  assert.match(cancelHint("sconosciuto"), /non è detto che l'abbia fatto il lead/);
});

ok("email di chi aveva prenotato (maiuscole e spazi non contano): è stato il lead", () => {
  assert.deepEqual(cancelWho({ ...base, cancelledBy: " Lead.Prova@Example.COM " }), { who: "ospite", label: "da chi aveva prenotato" });
  assert.equal(cancelHint("ospite"), "Da richiamare per riprenotare.");
});

ok("email dell'account Cal.com: annullata da noi", () => {
  assert.deepEqual(cancelWho({ ...base, cancelledBy: ORG.toUpperCase() }), { who: "account", label: "dal nostro account Cal.com" });
});

ok("evento cancellato dal calendario Google (motivo scritto da Cal.com): vince sull'email dell'account", () => {
  assert.deepEqual(cancelWho({ ...base, cancelledBy: ORG, cancelReason: CALENDAR_SYNC_REASON }), { who: "calendario", label: "evento cancellato dal calendario Google" });
});

ok("richiesta di spostamento fatta da noi", () => {
  assert.deepEqual(cancelWho({ ...base, cancelledBy: ORG, requestReschedule: true }), { who: "account", label: "chiesto da noi di spostarla" });
  assert.deepEqual(cancelWho({ ...base, requestReschedule: true }), { who: "account", label: "chiesto da noi di spostarla" });
});

ok("prenotazione rifiutata: solo l'account può farlo", () => {
  assert.deepEqual(cancelWho({ ...base, trigger: "BOOKING_REJECTED" }), { who: "account", label: "rifiutata dal nostro account Cal.com" });
});

ok("un'altra email: la scrive così com'è", () => {
  assert.deepEqual(cancelWho({ ...base, cancelledBy: "Collega@Esempio.it" }), { who: "altro", label: "da collega@esempio.it" });
});

ok("un testo lunghissimo al posto dell'email (arriva da un link pubblico) resta corto", () => {
  const c = cancelWho({ ...base, cancelledBy: "x".repeat(5000) });
  assert.equal(c.who, "altro");
  assert.equal(c.label.length, 3 + 120);
});

ok("senza invitati né organizzatore non dà «ospite» per sbaglio", () => {
  assert.equal(cancelWho({ ...base, cancelledBy: LEAD, attendees: [{ email: null }], organizerEmail: null }).who, "altro");
  assert.equal(cancelWho({ ...base, attendees: [{ email: null }], organizerEmail: null }).who, "sconosciuto");
});

ok("parseCal legge cancelledBy, organizzatore e richiesta di spostamento dal webhook", () => {
  const e = parseCal(body({ cancelledBy: "Lead.Prova@Example.com", requestReschedule: false }));
  assert.equal(e.trigger, "BOOKING_CANCELLED");
  assert.equal(e.cancelledBy, LEAD);
  assert.equal(e.organizerEmail, ORG);
  assert.equal(e.requestReschedule, false);
  assert.equal(cancelWho(e).who, "ospite");
});

ok("parseCal: webhook senza cancelledBy (o null) → «non si sa da chi»", () => {
  for (const p of [{}, { cancelledBy: null }, { cancelledBy: "" }]) {
    const e = parseCal(body(p));
    assert.equal(e.cancelledBy, null);
    assert.equal(cancelWho(e).who, "sconosciuto");
  }
});

ok("parseCal: requestReschedule solo se è proprio true", () => {
  assert.equal(parseCal(body({ requestReschedule: true, cancelledBy: ORG })).requestReschedule, true);
  assert.equal(parseCal(body({ requestReschedule: "true" })).requestReschedule, false);
  assert.equal(cancelWho(parseCal(body({ requestReschedule: true }))).label, "chiesto da noi di spostarla");
});

ok("parseCal: l'email dell'account nel webhook vale come «nostro account»", () => {
  assert.equal(cancelWho(parseCal(body({ cancelledBy: "INFO@esempio-organizzatore.it" }))).label, "dal nostro account Cal.com");
});

console.log(`\n${n} prove ok`);
