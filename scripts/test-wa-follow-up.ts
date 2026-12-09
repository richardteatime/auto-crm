// Prove dei follow-up automatici del piano del socio (+ 48 ore invito alla call, + 72 ore ultimo messaggio), con servizi finti:
// nessun messaggio vero, nessun database. Spenti di default, regola di arresto, una sola volta, mai con parentesi.
//   node_modules/.bin/tsx scripts/test-wa-follow-up.ts        (provarlo anche con TZ=UTC e TZ=America/New_York)
import assert from "node:assert/strict";
import { WaSendError } from "../src/lib/vendiora/wa";
import { isQuietHours } from "../src/lib/vendiora/wa-rules";
import { DEFAULT_AUTOMATIONS, followupSince, type AutoMessage, type LeadFollowupKey } from "../src/lib/vendiora/types";
import { cadenceView, followupNote, goalPhrase } from "../src/lib/vendiora/contact-plan";
import { followupText, templateGaps } from "../src/lib/vendiora/followup-text";
import { dueStep, runLeadFollowups, type FollowupDeps } from "../src/lib/vendiora/followups";

type Card = Awaited<ReturnType<FollowupDeps["candidates"]>>[number];
type Ev = Awaited<ReturnType<FollowupDeps["eventsOf"]>>[number];

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** Martedì 8 dicembre 2026, 10:00 a Roma (UTC+1) */
const T0 = Date.parse("2026-12-08T09:00:00.000Z");
const SINCE = iso(T0 - H);
/** Scritto per esteso (non importato): se cambia il link nel codice, questa prova se ne accorge */
const LINK = "https://cal.com/vendiora-call/call";

/** Un testo con parentesi ancora da completare a mano (come il caso studio di prima): non deve partire */
const BRACKETS = "Ciao {nome}, quando ha iniziato con noi [Cliente] aveva [punto di partenza]. Scegli tu qui: {link}";

type Cfg = Record<LeadFollowupKey, AutoMessage>;
const cfg = (o: Partial<Record<LeadFollowupKey, Partial<AutoMessage>>> = {}): Cfg => ({
  leadCaseStudy: { enabled: true, since: SINCE, text: DEFAULT_AUTOMATIONS.leadCaseStudy.text, ...o.leadCaseStudy },
  leadLastMessage: { enabled: true, since: SINCE, text: DEFAULT_AUTOMATIONS.leadLastMessage.text, ...o.leadLastMessage },
});

const card = (o: Partial<Card> = {}): Card => ({
  id: "L1", createdAt: iso(T0), status: "nuovo", line: "ecommerce", source: "meta_form", phoneE164: "+390000000001", email: "prova@esempio.it",
  name: "mario rossi", formData: JSON.stringify({ obiettivo: "avviare_il_mio_primo_ecommerce", punto_di_partenza: "da_zero" }), assignedTo: "u1",
  ...o,
});
const ev = (note: string | null, at: number, o: Partial<Ev> = {}): Ev =>
  ({ type: "note", outcome: null, toStatus: null, note, actorName: "Bot WhatsApp", createdAt: iso(at), ...o }) as Ev;
const WELCOME = ev("WhatsApp: benvenuto inviato: proposti oggi alle 12:30 oppure alle 18:00 (…), orari liberi su Cal.com ma NON prenotati.", T0 + 6_000);

/** Servizi finti: le note scritte tornano tra gli eventi, così un secondo giro vede quello che ha fatto il primo */
function world(o: {
  settings?: Cfg; leads?: Card[]; events?: Record<string, Ev[]>; others?: Card[]; booked?: Card[];
  messages?: { direction: string; at: string }[]; connected?: boolean; deps?: Partial<FollowupDeps>;
} = {}) {
  let nowMs = T0;
  const sent: { phone: string; text: string }[] = [];
  const notes: { leadId: string; note: string; at: number }[] = [];
  const saved: { leadId: string; text: string }[] = [];
  const leads = o.leads ?? [card()];
  const events: Record<string, Ev[]> = { L1: [WELCOME], ...o.events };
  const deps: FollowupDeps = {
    settings: async () => o.settings ?? cfg(),
    quiet: (d) => isQuietHours(d),
    connected: async () => o.connected ?? true,
    candidates: async () => leads,
    bookedCards: async () => o.booked ?? [],
    eventsOf: async (id) => [...(events[id] ?? []), ...notes.filter((n) => n.leadId === id).map((n) => ev(n.note, n.at))],
    sameNumber: async (phone) => [...leads, ...(o.others ?? [])].filter((l) => l.phoneE164 === phone),
    messagesOf: async () => o.messages ?? [],
    consultantName: async () => "leonardo",
    saveEvent: async (e) => { notes.push({ ...e, at: nowMs }); },
    saveMessage: async (m) => { saved.push({ leadId: m.leadId, text: m.text }); },
    sendText: async (phone, text) => { sent.push({ phone, text }); return { id: "w1" }; },
    now: () => new Date(nowMs),
    ...o.deps,
  };
  return {
    sent, notes, saved,
    /** a check of the CRM at T0 + h hours */
    at: (h: number) => { nowMs = T0 + h * H; return runLeadFollowups(deps); },
  };
}

let n = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => { await fn(); n++; console.log("ok ", name); };

async function main() {
  console.log(`(fuso del processo: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);

  // ------------------------------------------------------------------ accensione e testi
  await ok("spenti di default: nessun invio, nessuna nota", async () => {
    const w = world({ settings: { leadCaseStudy: DEFAULT_AUTOMATIONS.leadCaseStudy, leadLastMessage: DEFAULT_AUTOMATIONS.leadLastMessage } });
    assert.equal(DEFAULT_AUTOMATIONS.leadCaseStudy.enabled, false);
    assert.equal(DEFAULT_AUTOMATIONS.leadLastMessage.enabled, false);
    assert.deepEqual(await w.at(48), { sent: 0, tried: 0, reason: "spenti" });
    assert.equal(w.sent.length + w.notes.length, 0);
  });

  await ok("testi base senza parentesi; un testo con parentesi da completare non parte", async () => {
    assert.deepEqual(templateGaps(DEFAULT_AUTOMATIONS.leadCaseStudy.text), []);
    assert.deepEqual(templateGaps(DEFAULT_AUTOMATIONS.leadLastMessage.text), []);
    assert.deepEqual(templateGaps(BRACKETS), ["[Cliente]", "[punto di partenza]"]);
    assert.deepEqual(templateGaps("Ciao {nome}, ecco {pacchetto}"), ["{pacchetto}"]);
    const w = world({ settings: cfg({ leadCaseStudy: { text: BRACKETS }, leadLastMessage: { enabled: false, since: null } }) });
    assert.deepEqual(await w.at(48), { sent: 0, tried: 0, reason: "testo da completare" });
    assert.equal(w.sent.length + w.notes.length, 0);
  });

  await ok("acceso senza data di accensione (mai salvato): non parte", async () => {
    const w = world({ settings: cfg({ leadCaseStudy: { since: null }, leadLastMessage: { since: null } }) });
    assert.equal((await w.at(48)).sent, 0);
    assert.equal(w.sent.length, 0);
  });

  await ok("testo: nome, obiettivo e link; senza nome «Ciao,»; il consulente solo se il testo lo usa", () => {
    const a = followupText(DEFAULT_AUTOMATIONS.leadLastMessage.text, { name: "mario rossi", consultant: "leonardo", goal: "avviare il tuo primo eCommerce", link: LINK });
    assert.deepEqual(a.gaps, []);
    assert.ok(a.text.startsWith("Ciao Mario, sono un consulente di VendiOra."));
    assert.ok(a.text.includes("Vuoi ancora avviare il tuo primo eCommerce? Basta un sì o un no."));
    assert.ok(a.text.includes(`ti propongo una call con Leonardo, scegli tu qui: ${LINK}`));
    // il + 48 non chiede né obiettivo né consulente: parte anche senza
    const b = followupText(DEFAULT_AUTOMATIONS.leadCaseStudy.text, { name: "prova@esempio.it", consultant: "", goal: "", link: LINK });
    assert.ok(b.text.startsWith("Ciao, ti riscrivo da VendiOra."));
    assert.deepEqual(b.gaps, []);
    assert.deepEqual(followupText(DEFAULT_AUTOMATIONS.leadLastMessage.text, { name: "Mario", consultant: "", goal: "", link: LINK }).gaps, [
      "l'obiettivo nelle risposte del modulo",
    ]);
    const withName = "Ciao {nome}, sono {consulente} di VendiOra.";
    assert.equal(followupText(withName, { name: "Mario", consultant: "leonardo", goal: "", link: LINK }).text, "Ciao Mario, sono Leonardo di VendiOra.");
    assert.deepEqual(followupText(withName, { name: "Mario", consultant: "", goal: "", link: LINK }).gaps, ["il nome del consulente"]);
  });

  await ok("+ 72 con le risposte vere del modulo (obiettivo): la domanda si legge bene", () => {
    const cases: [string, string][] = [
      ["avviare_il_mio_primo_ecommerce", "Vuoi ancora avviare il tuo primo eCommerce? Basta un sì o un no."],
      ["costruire_un_business_a_tempo_pieno", "Vuoi ancora costruire un business a tempo pieno? Basta un sì o un no."],
      ["creare_una_seconda_entrata", "Vuoi ancora creare una seconda entrata? Basta un sì o un no."],
    ];
    for (const [answer, line] of cases) {
      const goal = goalPhrase(card({ formData: JSON.stringify({ obiettivo: answer }) }));
      const t = followupText(DEFAULT_AUTOMATIONS.leadLastMessage.text, { name: "Mario", consultant: "leonardo", goal, link: LINK });
      assert.deepEqual(t.gaps, []);
      assert.ok(t.text.includes(line), `${answer} → ${t.text}`);
    }
  });

  await ok("data di accensione: si mette all'accensione, resta mentre è acceso, si toglie allo spegnimento", () => {
    const now = "2026-12-09T10:00:00.000Z";
    assert.equal(followupSince({ enabled: false, since: null }, true, now), now);
    assert.equal(followupSince({ enabled: true, since: SINCE }, true, now), SINCE);
    assert.equal(followupSince({ enabled: true, since: SINCE }, false, now), null);
    assert.equal(followupSince(undefined, true, now), now);
    assert.equal(followupSince({ enabled: false, since: SINCE }, true, now), now); // riacceso: riparte da adesso
  });

  // ------------------------------------------------------------------ tempi
  await ok("+ 48 ore: parte una volta sola, con la nota prima dell'invio", async () => {
    const w = world();
    assert.deepEqual(await w.at(47.98), { sent: 0, tried: 0 });
    assert.deepEqual(await w.at(48), { sent: 1, tried: 1 });
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].phone, "+390000000001");
    assert.ok(w.sent[0].text.startsWith("Ciao Mario, ti riscrivo da VendiOra."));
    assert.ok(w.sent[0].text.endsWith(`Prenota qui sotto il giorno e l'ora che preferisci 👇\n${LINK}`));
    assert.deepEqual(w.notes.map((x) => x.note), [
      `${followupNote("48h")} in invio (invito alla call)`,
      `${followupNote("48h")} inviato (invito alla call): partito in automatico su WhatsApp`,
    ]);
    assert.equal(w.saved.length, 1);
    assert.deepEqual(await w.at(48.05), { sent: 0, tried: 0 });
    assert.equal(w.sent.length, 1);
  });

  await ok("finestre: il + 48 non parte dopo le 72 ore, il + 72 non dopo le 96", async () => {
    const only48 = world({ settings: cfg({ leadLastMessage: { enabled: false, since: null } }) });
    assert.equal((await only48.at(72)).sent, 0);
    const w = world({ settings: cfg({ leadCaseStudy: { enabled: false, since: null } }) });
    assert.equal((await w.at(96)).sent, 0);
    assert.equal(w.sent.length, 0);
    assert.equal(dueStep(card(), cfg(), T0 + 71.99 * H)?.plan, "48h");
    assert.equal(dueStep(card(), cfg(), T0 + 72 * H)?.plan, "72h");
    assert.equal(dueStep(card(), cfg(), T0 + 96 * H), null);
  });

  await ok("lead arrivato prima dell'accensione: niente", async () => {
    const w = world({ settings: cfg({ leadCaseStudy: { since: iso(T0 + 60_000) } }) });
    assert.equal((await w.at(48)).sent, 0);
    assert.equal(w.sent.length + w.notes.length, 0);
  });

  await ok("di notte aspetta, la mattina dopo parte (dentro la sua giornata)", async () => {
    // arrivato alle 21:30 di Roma: le 48 ore cadono alle 21:30, fuori orario; parte alle 8:30 del giorno dopo (59 ore)
    const late = card({ createdAt: iso(T0 + 11.5 * H) });
    const w = world({ leads: [late] });
    assert.deepEqual(await w.at(11.5 + 48), { sent: 0, tried: 0, reason: "fuori orario" });
    assert.deepEqual(await w.at(11.5 + 58.9), { sent: 0, tried: 0, reason: "fuori orario" });
    assert.deepEqual(await w.at(11.5 + 59), { sent: 1, tried: 1 });
  });

  await ok("+ 72 ore almeno 12 ore dopo il + 48", async () => {
    const w = world({ events: { L1: [WELCOME, ev(`${followupNote("48h")} inviato (invito alla call): partito in automatico su WhatsApp`, T0 + 66 * H)] } });
    assert.equal((await w.at(72)).sent, 0);
    assert.equal((await w.at(77.9)).sent, 0);
    assert.equal((await w.at(78)).sent, 1);
    assert.ok(w.sent[0].text.includes("Vuoi ancora avviare il tuo primo eCommerce?"));
  });

  // ------------------------------------------------------------------ regola di arresto
  const stops: [string, Parameters<typeof world>[0]][] = [
    ["ha scritto STOP", { events: { L1: [WELCOME, ev("WhatsApp: STOP: il lead ha chiesto di non essere più scritto su WhatsApp («stop»)", T0 + H)] } }],
    ["chiuso come perso", { leads: [card({ status: "perso" })] }],
    ["appuntamento adesso", { leads: [card({ status: "appuntamento" })] }],
    ["appuntamento passato (poi assente, torna da richiamare)", {
      leads: [card({ status: "da_richiamare" })],
      events: { L1: [WELCOME, ev(null, T0 + 2 * H, { type: "status", toStatus: "appuntamento" }), ev(null, T0 + 30 * H, { type: "call", outcome: "assente", toStatus: "da_richiamare" })] },
    }],
    ["chiamata con risposta", { events: { L1: [WELCOME, ev(null, T0 + H, { type: "call", outcome: "richiamare" })] } }],
    ["chiamata registrata da Fathom", { events: { L1: [WELCOME, ev("Chiamata registrata", T0 + H, { type: "call", actorName: "Fathom" })] } }],
    ["ha risposto su WhatsApp", { messages: [{ direction: "in", at: iso(T0 + 3 * H) }] }],
    ["STOP su un'altra scheda dello stesso numero", {
      others: [card({ id: "L0", createdAt: iso(T0 - 30 * 24 * H), status: "perso" })],
      events: { L1: [WELCOME], L0: [ev("WhatsApp: STOP: il lead ha chiesto di non essere più scritto su WhatsApp («basta»)", T0 - 29 * 24 * H)] },
    }],
    ["prenotazione su un'altra scheda dello stesso numero", { others: [card({ id: "L2", status: "appuntamento", email: "altra@esempio.it" })] }],
    ["prenotazione con la stessa email e senza numero (Cal.com)", { booked: [card({ id: "B1", status: "appuntamento", phoneE164: null, name: "Altro Nome" })] }],
    ["prenotazione con lo stesso nome e cognome, altra email e senza numero", { booked: [card({ id: "B2", status: "appuntamento", phoneE164: null, email: "altra@esempio.it", name: "  MARIO  Rossi " })] }],
    ["il benvenuto del piano non è partito (numero già scritto)", { events: { L1: [ev("WhatsApp: benvenuto non inviato: questo numero l'ha già ricevuto (altro lead)", T0 + 6_000)] } }],
    ["lead non della campagna (inserito a mano)", { leads: [card({ source: "manuale" })] }],
  ];
  for (const [why, setup] of stops) {
    await ok(`regola di arresto: ${why} → niente, nessuna nota`, async () => {
      const w = world(setup);
      await w.at(50);
      await w.at(74);
      assert.equal(w.sent.length, 0);
      assert.equal(w.notes.length, 0);
    });
  }

  await ok("già partito da un'altra scheda dello stesso numero (anche con l'etichetta di prima): non parte due volte", async () => {
    const w = world({
      others: [card({ id: "L3" })],
      // nota con l'etichetta di prima («caso studio»): conta lo stesso, si guarda solo l'inizio della nota
      events: { L1: [WELCOME], L3: [ev(`${followupNote("48h")} inviato (caso studio): partito in automatico su WhatsApp`, T0 + 48.5 * H)] },
    });
    assert.equal((await w.at(50)).sent, 0);
    assert.equal(w.sent.length + w.notes.length, 0);
  });

  await ok("non fermano: chiamata senza risposta, messaggio arrivato prima del lead, vecchia scheda persa", async () => {
    const w = world({
      events: { L1: [WELCOME, ev(null, T0 + H, { type: "call", outcome: "non_risponde", toStatus: "da_richiamare" })], L0: [] },
      messages: [{ direction: "in", at: iso(T0 - 5 * 24 * H) }, { direction: "out", at: iso(T0 + 6_000) }],
      others: [card({ id: "L0", createdAt: iso(T0 - 30 * 24 * H), status: "perso" })],
    });
    assert.equal((await w.at(48)).sent, 1);
  });

  await ok("WhatsApp non collegato: niente nota e niente invio (riprova al giro dopo)", async () => {
    const w = world({ connected: false });
    assert.deepEqual(await w.at(48), { sent: 0, tried: 0, reason: "WhatsApp non collegato" });
    assert.equal(w.notes.length, 0);
  });

  // ------------------------------------------------------------------ una volta sola
  await ok("nota «in invio» non scritta: il messaggio non parte", async () => {
    const w = world({ deps: { saveEvent: async () => { throw new Error("database non raggiungibile"); } } });
    assert.deepEqual(await w.at(48), { sent: 0, tried: 0 });
    assert.equal(w.sent.length, 0);
  });

  await ok("lettura non riuscita: salta il lead, niente nota", async () => {
    const w = world({ deps: { messagesOf: async () => { throw new Error("timeout"); } } });
    assert.deepEqual(await w.at(48), { sent: 0, tried: 0 });
    assert.equal(w.sent.length + w.notes.length, 0);
  });

  await ok("invio fallito dopo la nota: lo scrive e non riprova", async () => {
    let calls = 0;
    const w = world({ deps: { sendText: async () => { calls++; throw new WaSendError("WhatsApp non collegato (reconnecting)", 409); } } });
    const r = await w.at(48);
    assert.equal(r.sent, 0);
    assert.equal(r.tried, 1);
    assert.ok(w.notes[1].note.startsWith(`${followupNote("48h")} NON inviato (WhatsApp non collegato`));
    await w.at(48.1);
    assert.equal(calls, 1);
  });

  await ok("manca l'obiettivo: una nota sola, nessun messaggio, non riprova", async () => {
    const w = world({ leads: [card({ formData: JSON.stringify({ punto_di_partenza: "da_zero" }) })] });
    assert.equal((await w.at(72)).sent, 0);
    await w.at(72.1);
    assert.equal(w.sent.length, 0);
    assert.deepEqual(w.notes.map((x) => x.note), [`${followupNote("72h")} non inviato: manca l'obiettivo nelle risposte del modulo`]);
  });

  await ok("uno per giro: due lead pronti, uno ora e l'altro al giro dopo", async () => {
    const a = card();
    const b = card({ id: "L9", phoneE164: "+390000000009", createdAt: iso(T0 + 60_000) });
    const w = world({ leads: [b, a], events: { L1: [WELCOME], L9: [ev(WELCOME.note, T0 + 66_000)] } });
    assert.equal((await w.at(48.1)).sent, 1);
    assert.equal(w.sent[0].phone, "+390000000001"); // il più vecchio prima
    assert.equal((await w.at(48.2)).sent, 1);
    assert.equal(w.sent[1].phone, "+390000000009");
    assert.equal((await w.at(48.3)).sent, 0);
  });

  // ------------------------------------------------------------------ scheda del lead
  await ok("scheda: il + 48 partito in automatico risulta fatto", () => {
    const events = [WELCOME, ev(`${followupNote("48h")} inviato (invito alla call): partito in automatico su WhatsApp`, T0 + 48 * H)];
    const steps = cadenceView({ createdAt: iso(T0) }, events as never, T0 + 50 * H).steps;
    assert.equal(steps.find((s) => s.key === "48h")?.state, "fatto");
    assert.notEqual(steps.find((s) => s.key === "72h")?.state, "fatto");
  });

  console.log(`\n${n} prove ok`);
}

main().catch((e) => { console.error(e); process.exit(1); });
