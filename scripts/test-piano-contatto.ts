// Prove del piano di contatto del socio («Piano conversione lead Meta», pp. 2–5) nella pagina del lead e dei numeri da
// registrare: testi identici al PDF, campi tra parentesi, sequenza, regola di arresto, conteggi. Solo dati finti:
// nessun messaggio, nessun database.
//   node_modules/.bin/tsx scripts/test-piano-contatto.ts        (provarlo anche con TZ=UTC e TZ=America/Los_Angeles)
import assert from "node:assert/strict";
import { OUTCOME_CONFIG, type Lead, type LeadEvent } from "../src/lib/leads/types";
import {
  CADENCE, CALL_GUIDANCE, CALL_NOTE, CALL_SCRIPT, RECOVERY_TEXT, STOP_RULE, budgetAnswer, cadenceView, fillPlanText, goalPhrase,
  isPlanWelcomeNote, loggedCalls, stopReason, unfilled, wasReached, welcomeWent,
} from "../src/lib/vendiora/contact-plan";
import { pct, planKpis } from "../src/lib/vendiora/plan-kpis";

let n = 0;
async function ok(name: string, fn: () => void | Promise<void>) {
  await fn();
  n++;
  console.log(`✓ ${name}`);
}

/** The PDF's lines as pdftotext gives them: a blank line ends a paragraph, the other line breaks are only the layout */
const pdf = (lines: string[]) => lines.join("\n").split(/\n\s*\n/).map((p) => p.split("\n").map((l) => l.trim()).join(" ")).join("\n\n");

const PDF_CALL = pdf([
  "Ciao [Nome], sono [Consulente] di VendiOra. Ti chiamo perché hai appena compilato la richiesta",
  "per avviare il tuo eCommerce. Ti rubo soltanto un minuto.",
  "",
  "Ho visto che il tuo obiettivo è [risposta del form]. È un progetto che stai valutando da tempo o ci",
  "stai pensando da poco?",
  "",
  "Prima di proporti un percorso, preferiamo capire se ci sono le condizioni per sviluppare un progetto",
  "adatto a te. Ti fisserei una consulenza gratuita per valutare fattibilità, investimento e prossimi passi.",
  "",
  "Ti viene meglio oggi pomeriggio o domani?",
]);
const PDF_RECOVERY = pdf([
  "Ciao [Nome], sono [Consulente] di VendiOra. Ho visto dalle tue risposte che il tuo obiettivo è",
  "[obiettivo reale]. Piuttosto che mandarti altre informazioni generiche, preferirei dedicarti qualche",
  "minuto per capire come potresti partire nella tua situazione, anche in base al budget che hai",
  "indicato.",
  "",
  "Ti va di fare una breve chiamata gratuita? Ti è più comodo in pausa pranzo o verso sera?",
]);

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const MIN = 60_000;
const H = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const meta = (o: Partial<Lead> = {}) =>
  ({
    id: "l1", name: "mario rossi", line: "ecommerce", source: "meta_form", status: "nuovo", createdAt: iso(T0),
    formData: JSON.stringify({ punto_di_partenza: "da_zero,_senza_un'idea_di_prodotto", obiettivo: "avviare_il_mio_primo_ecommerce" }),
    ...o,
  }) as Lead;
let seq = 0;
const ev = (o: Partial<LeadEvent>) =>
  ({ id: `e${++seq}`, leadId: "l1", type: "note", outcome: null, fromStatus: null, toStatus: null, note: null, actorId: null, actorName: null, createdAt: iso(T0), ...o }) as LeadEvent;
const call = (outcome: string, at: number, o: Partial<LeadEvent> = {}) => ev({ type: "call", outcome, createdAt: iso(at), ...o });
const NEW_WELCOME = ev({ note: "WhatsApp: benvenuto inviato: proposti oggi alle 12:30 oppure alle 18:00 (lun 7 dic 12:30 e lun 7 dic 18:00), orari liberi su Cal.com ma NON prenotati. Se risponde…" });
const OLD_WELCOME = ev({ note: "WhatsApp: benvenuto e guida PDF inviati" });

async function main() {
  await ok("testi del piano parola per parola (telefonata e recupero)", () => {
    assert.equal(CALL_SCRIPT, PDF_CALL);
    assert.equal(RECOVERY_TEXT, PDF_RECOVERY);
    assert.equal(CALL_GUIDANCE, pdf(["Durante le fasce operative e se il contatto è consentito, chiamare senza attendere la risposta al", "messaggio. Personalizzare la conversazione con una risposta del form."]));
    assert.equal(CALL_NOTE, pdf(["Non vendere tutto nella prima telefonata. Confermare giorno, ora e modalità della consulenza. Utilizzare", "orari realmente disponibili e un’identità aziendale riconoscibile."]));
    assert.equal(STOP_RULE, pdf([
      "Regola di arresto: interrompere i tentativi in caso di prenotazione, rifiuto o richiesta di non essere",
      "più contattati. Verificare che informativa, base giuridica e modalità di contatto siano coerenti con il",
      "form e con le regole del canale utilizzato.",
    ]));
  });
  await ok("sequenza: i sei passi della p. 4 con i loro tempi (il + 48 come l'ha cambiato il socio l'8/12)", () => {
    assert.deepEqual(CADENCE.map((s) => `${s.when} / ${s.what}: ${s.text}`), [
      "Subito / WhatsApp automatico: Messaggio breve con due proposte di orario.",
      "Entro 5 min / Telefonata diretta: Contatto umano in fascia operativa per fissare la consulenza.",
      "+ 3 ore / WhatsApp personale: Se non raggiunto, messaggio basato su una risposta reale del form. Valutare se necessario dopo i tentativi precedenti.",
      "+ 24 ore / Secondo tentativo: Telefonata in una fascia diversa, se appropriato.",
      "+ 48 ore / Invito alla call: Dire che tante persone, anche partendo da zero, sono riuscite a crearsi una seconda entrata con il metodo, e invitare alla call gratuita con il link.",
      "+ 72 ore / Ultimo messaggio: Chiedere se desidera ancora approfondire e chiudere il ciclo senza insistere.",
    ]);
    assert.deepEqual(CADENCE.map((s) => s.afterMs), [0, 5 * MIN, 3 * H, 24 * H, 48 * H, 72 * H]);
  });
  await ok("riempire cambia solo i campi tra parentesi", () => {
    const goal = goalPhrase(meta());
    assert.equal(fillPlanText(CALL_SCRIPT, { name: "mario rossi", consultant: "leonardo", goal }),
      PDF_CALL.replace("[Nome]", "Mario").replace("[Consulente]", "Leonardo").replace("[risposta del form]", "avviare il tuo primo eCommerce"));
    assert.equal(fillPlanText(RECOVERY_TEXT, { name: "Mario", consultant: "Leonardo", goal }),
      PDF_RECOVERY.replace("[Nome]", "Mario").replace("[Consulente]", "Leonardo").replace("[obiettivo reale]", "avviare il tuo primo eCommerce"));
  });
  await ok("campi mancanti: senza nome «Ciao,», il resto resta tra parentesi e si vede", () => {
    const t = fillPlanText(RECOVERY_TEXT, { name: "+39 333 0000000", consultant: null, goal: "" });
    assert.ok(t.startsWith("Ciao, sono [Consulente] di VendiOra."));
    assert.deepEqual(unfilled(t), ["[Consulente]", "[obiettivo reale]"]);
    assert.deepEqual(unfilled(fillPlanText(CALL_SCRIPT, { name: "Anna", consultant: "Leo", goal: "x" })), []);
  });
  await ok("obiettivo detto dal consulente: le risposte vere del modulo Meta e della landing", () => {
    const g = (obiettivo: string) => goalPhrase({ formData: JSON.stringify({ obiettivo }) });
    assert.equal(g("avviare_il_mio_primo_ecommerce"), "avviare il tuo primo eCommerce");
    assert.equal(g("creare_una_seconda_entrata"), "creare una seconda entrata");
    assert.equal(g("costruire_un_business_a_tempo_pieno"), "costruire un business a tempo pieno");
    assert.equal(g("Costruire un business a tempo pieno"), "costruire un business a tempo pieno");
    assert.equal(g("aumentare_le_vendite_del_mio_store_esistente"), "aumentare le vendite del tuo store esistente");
    assert.equal(g("Più libertà e tempo per me"), "più libertà e tempo per me");
    assert.equal(goalPhrase({ formData: null }), "");
    assert.equal(goalPhrase({ formData: "non json" }), "");
  });
  await ok("budget: c'è solo nei lead della landing, il modulo Meta non lo chiede", () => {
    assert.equal(budgetAnswer({ formData: JSON.stringify({ obiettivo: "x", budget: "Meno di 1.000€" }) }), "Meno di 1.000€");
    assert.equal(budgetAnswer(meta()), "");
    assert.equal(budgetAnswer({ formData: JSON.stringify({ "qual_è_il_tuo_budget?": "tra_1.000_e_3.000€" }) }), "tra 1.000 e 3.000€");
  });
  await ok("regola di arresto: prenotazione, rifiuto, STOP", () => {
    assert.equal(stopReason(meta(), []), null);
    assert.equal(stopReason(meta({ status: "da_richiamare" }), []), null);
    for (const status of ["appuntamento", "proposta", "vinto"] as const) assert.equal(stopReason(meta({ status }), []), "prenotazione");
    assert.equal(stopReason(meta({ status: "perso" }), []), "rifiuto");
    assert.equal(stopReason(meta(), [ev({ note: "WhatsApp: STOP: il lead ha chiesto di non essere più scritto su WhatsApp («stop»)" })]), "stop");
  });
  await ok("raggiunto e chiamate registrate: «Assente alla consulenza» non è una chiamata, Fathom sì come conversazione", () => {
    assert.equal(wasReached([call("non_risponde", T0)]), false);
    assert.equal(wasReached([call("richiamare", T0)]), true);
    assert.equal(wasReached([call("assente", T0)]), false);
    assert.equal(wasReached([ev({ type: "call", actorName: "Fathom" })]), true);
    assert.deepEqual(loggedCalls([call("richiamare", T0 + 2 * H), ev({ type: "call", actorName: "Fathom" }), call("assente", T0), call("non_risponde", T0 + H)]).map((e) => e.outcome), ["non_risponde", "richiamare"]);
    assert.deepEqual([OUTCOME_CONFIG.assente.status, OUTCOME_CONFIG.assente.countsAsAnswered, OUTCOME_CONFIG.assente.needsDate], ["da_richiamare", false, true]);
  });
  await ok("WhatsApp automatico partito (vecchio o nuovo) e solo il nuovo fa partire il test", () => {
    assert.equal(welcomeWent([OLD_WELCOME]), true);
    assert.equal(welcomeWent([NEW_WELCOME]), true);
    assert.equal(welcomeWent([ev({ note: "WhatsApp: benvenuto inviato, guida PDF NON inviata (errore)" })]), true);
    assert.equal(welcomeWent([ev({ note: "WhatsApp: il bot ha mandato il primo messaggio" })]), true);
    assert.equal(welcomeWent([ev({ note: "WhatsApp: benvenuto NON inviato (WhatsApp non collegato)" })]), false);
    assert.equal(welcomeWent([ev({ note: "WhatsApp: benvenuto non inviato: questo numero l'ha già ricevuto (altro lead)" })]), false);
    assert.equal(isPlanWelcomeNote(NEW_WELCOME.note), true);
    assert.equal(isPlanWelcomeNote("WhatsApp: benvenuto inviato senza orari (Cal.com non risponde): chiesto se preferisce…"), true);
    assert.equal(isPlanWelcomeNote(OLD_WELCOME.note), false);
    assert.equal(isPlanWelcomeNote("WhatsApp: benvenuto e guida PDF «Scale» inviati (ha già uno store)"), false);
  });
  await ok("sequenza nel tempo: adesso, in ritardo, fatto, non serve, conclusa", () => {
    const st = (events: LeadEvent[], at: number) => cadenceView(meta(), events, at).steps.map((s) => s.state);
    assert.deepEqual(st([NEW_WELCOME], T0 + 2 * MIN), ["fatto", "adesso", "prossimo", "prossimo", "prossimo", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME], T0 + 10 * MIN), ["fatto", "in_ritardo", "prossimo", "prossimo", "prossimo", "prossimo"]);
    assert.deepEqual(st([], T0 + 10 * MIN), ["non_partito", "in_ritardo", "prossimo", "prossimo", "prossimo", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME, call("non_risponde", T0 + 4 * MIN)], T0 + 4 * H), ["fatto", "fatto", "adesso", "prossimo", "prossimo", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME, call("richiamare", T0 + 4 * MIN)], T0 + 4 * H), ["fatto", "fatto", "non_serve", "prossimo", "prossimo", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME, call("non_risponde", T0 + 4 * MIN), call("non_risponde", T0 + 25 * H)], T0 + 26 * H), ["fatto", "fatto", "passato", "fatto", "prossimo", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME, call("non_risponde", T0 + 4 * MIN)], T0 + 50 * H), ["fatto", "fatto", "passato", "passato", "adesso", "prossimo"]);
    assert.deepEqual(st([NEW_WELCOME, call("non_risponde", T0 + 4 * MIN)], T0 + 80 * H), ["fatto", "fatto", "passato", "passato", "passato", "adesso"]);
    const first = cadenceView(meta(), [call("non_risponde", T0 + 4 * MIN)], T0 + H).steps[1];
    assert.equal(first.detail, "Prima chiamata registrata dopo 4 min.");
    assert.equal(cadenceView(meta(), [], T0 + 95 * H).over, false);
    assert.equal(cadenceView(meta(), [], T0 + 96 * H).over, true);
  });
  await ok("numeri del piano: prima del test contano tutti i lead della campagna", () => {
    const a = meta({ id: "a", status: "da_richiamare" });
    const b = meta({ id: "b", status: "da_richiamare", createdAt: iso(T0 + H) });
    const c = meta({ id: "c", status: "vinto", source: "landing", createdAt: iso(T0 + 2 * H) });
    const d = meta({ id: "d", status: "perso", createdAt: iso(T0 + 3 * H) });
    const manual = meta({ id: "m", source: "manuale", status: "vinto" });
    const events = [
      OLD_WELCOME,
      call("non_risponde", T0 + 3 * MIN, { leadId: "a" }), call("richiamare", T0 + 2 * H, { leadId: "a" }),
      ev({ leadId: "b", type: "status", fromStatus: "nuovo", toStatus: "appuntamento", actorName: "Cal.com", createdAt: iso(T0 + 2 * H) }),
      call("assente", T0 + 30 * H, { leadId: "b", fromStatus: "appuntamento", toStatus: "da_richiamare" }),
      call("appuntamento", T0 + 2 * H + 20 * MIN, { leadId: "c", fromStatus: "nuovo", toStatus: "appuntamento" }),
      ev({ leadId: "c", type: "call", actorName: "Fathom", createdAt: iso(T0 + 26 * H) }),
      call("appuntamento", T0 + 3 * H + 30 * MIN, { leadId: "d", fromStatus: "nuovo", toStatus: "appuntamento" }),
      call("non_interessato", T0 + 40 * H, { leadId: "d", fromStatus: "appuntamento", toStatus: "perso" }),
    ];
    const k = planKpis([a, b, c, d, manual], events);
    assert.equal(k.testFrom, null);
    assert.equal(k.leads, 4);
    assert.deepEqual([k.called, k.calledIn5, k.medianFirstCallMs], [3, 1, 20 * MIN]);
    assert.deepEqual([k.reached, k.appointments, k.upcoming, k.held, k.noShows, k.sales], [3, 3, 0, 2, 1, 1]);
  });
  await ok("numeri del piano: le consulenze ancora da fare non contano tra le presenze", () => {
    const now = T0 + 48 * H;
    const later = meta({ id: "f", status: "appuntamento", nextActionAt: iso(now + 24 * H) });
    const passed = meta({ id: "p", status: "appuntamento", nextActionAt: iso(now - H), createdAt: iso(T0 + H) });
    const held = meta({ id: "h", status: "proposta", createdAt: iso(T0 + 2 * H) });
    const k = planKpis([later, passed, held], [], now);
    assert.deepEqual([k.appointments, k.upcoming, k.held], [3, 1, 1]);
    assert.equal(pct(k.held, k.appointments - k.upcoming), "50%");
    // Same leads a day later: the booked one is now in the past too
    const after = planKpis([later, passed, held], [], now + 25 * H);
    assert.equal(after.upcoming, 0);
  });
  await ok("numeri del piano: il test parte dal primo lead col nuovo WhatsApp", () => {
    const old = meta({ id: "old", status: "vinto" });
    const first = meta({ id: "n1", createdAt: iso(T0 + 24 * H) });
    const second = meta({ id: "n2", status: "appuntamento", createdAt: iso(T0 + 25 * H) });
    const events = [{ ...NEW_WELCOME, leadId: "n1" }, { ...NEW_WELCOME, leadId: "n2" }, { ...OLD_WELCOME, leadId: "old" }];
    const k = planKpis([old, first, second], events);
    assert.equal(k.testFrom, iso(T0 + 24 * H));
    assert.deepEqual([k.leads, k.appointments, k.sales, k.called, k.medianFirstCallMs], [2, 1, 0, 0, null]);
    assert.equal(k.upcoming, 1); // booked without a date: not counted as passed
  });

  console.log(`\n${n} prove superate`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
