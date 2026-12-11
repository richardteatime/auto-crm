// Hermes (passo 1, solo bozze): cosa esce dal CRM, quando scrive la bozza e quando no, i controlli sul testo, la chiusura.
// Solo funzioni pure e dipendenze finte: nessun database, nessuna chiamata a Claude, nessun messaggio.
// Nomi, numeri e prezzi sono inventati.
//   node_modules/.bin/tsx scripts/test-hermes.ts
import assert from "node:assert/strict";
import {
  buildHermesInput, checkDraft, closeHermesDrafts, draftForLead, freshDraft, linksIn, moneyIn, openHermesDraft, parseHermesReply, roleOf,
  scheduleHermesDraft, slotsForDraft, type HermesDeps,
} from "../src/lib/vendiora/hermes";
import type { VdPackage, VdTask, WaMessage } from "../src/lib/vendiora/types";

let n = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log("ok ", name); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BOOKING = "https://cal.com/vendiora-call/call";
const PHONE = "+393330000001";
const SLOTS = "venerdì 11 dicembre alle 12:30 oppure alle 18:00";
const msg = (id: string, direction: "in" | "out", text: string, author: string | null, at = "2026-12-11T09:00:00Z"): WaMessage =>
  ({ id, leadId: "L1", clientId: null, phoneE164: PHONE, direction, author, text, waId: null, at });

const PKG: VdPackage = {
  id: "p1", name: "Percorso Prova", tagline: "Percorso guidato", deliverables: "- Store\n- Ads", price: 99900, vatRate: 22, includedCalls: 4,
  buildDays: 7, coachingDays: 60, guarantee: "Store online in 7 giorni o rimborso", paymentTerms: null, active: true, sortOrder: 1,
  code: "BASE", createdAt: "2026-11-12T00:00:00Z",
};
const GUIDE = "Il Percorso Prova costa 999 € + IVA. Per chi prenota entro venerdì c'è il 10% di sconto sull'affiancamento.";
const DRAFT = "Ciao Maria! Il Percorso Prova costa 999 € + IVA. Ti va una call venerdì alle 12:30 oppure alle 18:00?";
const CHAT = [msg("m1", "out", "Ciao Maria, sono Luca di VendiOra 👋", "automatico"), msg("m2", "in", "Quanto costa il percorso?", "Maria Rossi")];

/** Fake deps; `chats` are returned one per read (the last one stays) */
function fake(over: Partial<HermesDeps> = {}, chats: WaMessage[][] = [CHAT]) {
  const tasks: VdTask[] = [];
  const calls = { ask: 0, prompts: [] as string[] };
  let reads = 0;
  const d: HermesDeps = {
    here: () => true,
    apiKey: () => "chiave-finta",
    now: () => new Date("2026-12-11T09:06:00Z"),
    settings: async () => ({ enabled: true, guide: GUIDE }),
    lead: async (id) => ({ id, name: "Maria Rossi", phoneE164: PHONE }),
    chat: async () => chats[Math.min(reads++, chats.length - 1)],
    optedOut: async () => false,
    isClient: async () => false,
    packages: async () => [PKG],
    slots: async () => SLOTS,
    ask: async (input) => { calls.ask++; calls.prompts.push(input.system + input.user); return JSON.stringify({ azione: "bozza", testo: DRAFT, motivo: "" }); },
    findTask: async (key) => tasks.find((t) => t.key === key) ?? null,
    openTasks: async (leadId) => tasks.filter((t) => t.leadId === leadId && t.status === "aperto").reverse(),
    createTask: async (t) => {
      const task: VdTask = { ...t, id: `t${tasks.length + 1}`, status: "aperto", doneAt: null, doneBy: null, createdAt: new Date().toISOString() };
      tasks.push(task);
      return task;
    },
    closeTask: async (id, label, at) => { const t = tasks.find((x) => x.id === id); if (t) Object.assign(t, { status: "fatto", doneBy: label, doneAt: at }); },
    ...over,
  };
  return { d, tasks, calls };
}

async function main() {
  await ok("cosa esce: nome di battesimo sì; cognome, telefono, email e autori dei messaggi no", () => {
    const { system, user } = buildHermesInput({
      firstName: "Maria",
      history: [
        msg("a", "out", "Ciao Maria, ti scrivo per la call", "collega@example.com"),
        msg("b", "in", "Ciao! Quanto costa?", "Maria Rossi WA"),
        msg("c", "out", "Te lo dico subito", "telefono"),
      ],
      packages: [PKG], guide: "Guida", slots: SLOTS, bookingUrl: BOOKING, now: new Date("2026-12-11T09:06:00Z"),
    });
    const all = system + user;
    assert.ok(all.includes("Nome di battesimo del lead: Maria"));
    for (const secret of ["Rossi", "collega@example.com", "3330000001", "Maria Rossi WA"]) assert.ok(!all.includes(secret), secret);
    assert.ok(user.includes("· Lead] Ciao! Quanto costa?"));
    assert.ok(user.includes("· Team] Te lo dico subito"));
    // eur() puts a non-breaking space before €
    assert.ok(/prezzo 999\s€ IVA esclusa/.test(user) && user.includes(BOOKING) && user.includes(SLOTS));
  });

  await ok("chi ha scritto: solo Lead, Team o Automatico", () => {
    assert.equal(roleOf({ direction: "in", author: "Maria Rossi" }), "Lead");
    assert.equal(roleOf({ direction: "out", author: "bot" }), "Automatico");
    assert.equal(roleOf({ direction: "out", author: "automatico" }), "Automatico");
    assert.equal(roleOf({ direction: "out", author: "welcome" }), "Automatico");
    assert.equal(roleOf({ direction: "out", author: "telefono" }), "Team");
    assert.equal(roleOf({ direction: "out", author: "Luca" }), "Team");
  });

  await ok("orari con il giorno, mai «oggi» o «domani»", () => {
    assert.equal(slotsForDraft(["2026-12-11T11:30:00Z", "2026-12-11T17:00:00Z"]), "venerdì 11 dicembre alle 12:30 oppure alle 18:00");
    assert.equal(slotsForDraft(["2026-12-11T17:00:00Z", "2026-12-12T11:30:00Z"]), "venerdì 11 dicembre alle 18:00 oppure sabato 12 dicembre alle 12:30");
    assert.equal(slotsForDraft([]), "");
  });

  await ok("risposta del lead: una bozza, come attività del commerciale, sull'ultimo messaggio", async () => {
    const { d, tasks, calls } = fake();
    assert.equal(await draftForLead("L1", d), "bozza");
    assert.equal(calls.ask, 1);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].key, "hermes-bozza:L1:m2");
    assert.equal(tasks[0].role, "commerciale");
    assert.equal(tasks[0].detail, DRAFT);
    assert.match(tasks[0].title, /^Rispondi a Maria Rossi: bozza di Hermes pronta$/);
    assert.ok(!calls.prompts[0].includes("Rossi"));
  });

  await ok("STOP: nessuna chiamata a Claude", async () => {
    const { d, calls, tasks } = fake({ optedOut: async () => true });
    assert.equal(await draftForLead("L1", d), "STOP");
    assert.equal(calls.ask, 0);
    assert.equal(tasks.length, 0);
  });

  await ok("già cliente: nessuna chiamata a Claude, la chat resta nel CRM", async () => {
    const { d, calls, tasks } = fake({ isClient: async () => true });
    assert.equal(await draftForLead("L1", d), "cliente");
    assert.equal(calls.ask, 0);
    assert.equal(tasks.length, 0);
  });

  await ok("spento, senza chiave, fuori dal CRM delle automazioni: nessuna chiamata", async () => {
    for (const [over, why] of [
      [{ settings: async () => ({ enabled: false, guide: GUIDE }) }, "spento"],
      [{ apiKey: () => "" }, "senza chiave"],
      [{ here: () => false }, "non qui"],
    ] as [Partial<HermesDeps>, string][]) {
      const { d, calls } = fake(over);
      assert.equal(await draftForLead("L1", d), why);
      assert.equal(calls.ask, 0);
    }
  });

  await ok("ultimo messaggio già del team: niente bozza", async () => {
    const { d, calls } = fake({}, [[...CHAT, msg("m3", "out", "Ciao Maria, ti chiamo io", "Luca")]]);
    assert.equal(await draftForLead("L1", d), "già risposto");
    assert.equal(calls.ask, 0);
  });

  await ok("stesso messaggio due volte: una bozza sola", async () => {
    const { d, calls, tasks } = fake();
    await draftForLead("L1", d);
    assert.equal(await draftForLead("L1", d), "già fatta");
    assert.equal(calls.ask, 1);
    assert.equal(tasks.length, 1);
  });

  await ok("il lead riscrive mentre Claude scrive: la bozza vecchia non si salva", async () => {
    const { d, tasks } = fake({}, [CHAT, [...CHAT, msg("m4", "in", "E quanto dura?", "Maria Rossi")]]);
    assert.equal(await draftForLead("L1", d), "superata");
    assert.equal(tasks.length, 0);
  });

  await ok("nuova bozza: quella aperta prima si chiude come «sostituita»", async () => {
    let chat = CHAT;
    const { d, tasks } = fake({ chat: async () => chat });
    await draftForLead("L1", d);
    chat = [...CHAT, msg("m5", "in", "E la garanzia?", "Maria Rossi")];
    await draftForLead("L1", d);
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].status, "fatto");
    assert.equal(tasks[0].doneBy, "Hermes: sostituita");
    assert.equal(tasks[1].status, "aperto");
    assert.equal(tasks[1].key, "hermes-bozza:L1:m5");
  });

  await ok("da gestire a mano: niente bozza, attività col motivo", async () => {
    const { d, tasks } = fake({ ask: async () => JSON.stringify({ azione: "passa_al_team", testo: "", motivo: "Chiede uno sconto." }) });
    assert.equal(await draftForLead("L1", d), "persona");
    assert.equal(tasks[0].key, "hermes-persona:L1:m2");
    assert.equal(tasks[0].title, "Rispondi a Maria Rossi: Hermes lascia a te");
    assert.equal(tasks[0].detail, "Hermes non ha scritto la bozza. Chiede uno sconto.");
  });

  await ok("rifiuto o risposta rotta: niente attività", async () => {
    for (const raw of [null, "non è json", JSON.stringify({ azione: "manda", testo: "x" })]) {
      const { d, tasks } = fake({ ask: async () => raw });
      await draftForLead("L1", d);
      assert.equal(tasks.length, 0, String(raw));
    }
    assert.equal(parseHermesReply("{}"), null);
  });

  await ok("controlli sul testo: link, marchi, prezzi, percentuali, lunghezza", () => {
    const c = { packages: [PKG], guide: GUIDE, bookingUrl: BOOKING };
    const draft = (testo: string) => checkDraft({ azione: "bozza", testo, motivo: "" }, c).kind;
    assert.equal(draft(DRAFT), "bozza");
    assert.equal(draft(`Prenota qui: ${BOOKING}.`), "bozza");
    assert.equal(draft("Prenota qui: https://cal.com/vendiora-call/call?date=2026-12-12"), "bozza");
    assert.equal(draft("Guarda qui: https://esempio-truffa.com/offerta"), "persona");
    assert.equal(draft("Scrivi a info@altrosito.it"), "persona");
    assert.equal(draft("Siamo il team di SarconX"), "persona");
    assert.equal(draft("Con l'IVA sono 1.219 €"), "bozza"); // 999 € + 22% = 1.218,78 €
    assert.equal(draft("Con l'IVA sono 1.218,78 €"), "bozza");
    assert.equal(draft("Per te 997 euro"), "persona");
    assert.equal(draft("Hai il 10% di sconto sull'affiancamento"), "bozza");
    assert.equal(draft("Hai il 50% di sconto"), "persona");
    assert.equal(draft("a".repeat(701)), "persona");
    assert.equal(checkDraft({ azione: "passa_al_team", testo: "", motivo: "" }, c).text, "Meglio che risponda una persona.");
  });

  await ok("prezzi e link letti nel testo", () => {
    assert.deepEqual(moneyIn("1.250 € oppure € 1250,50 o 980 euro"), ["1250", "1250", "980"]);
    assert.deepEqual(linksIn("Vai su https://www.Cal.com/vendiora-call/call. Oppure esempio.it"), ["cal.com/vendiora-call/call", "esempio.it"]);
  });

  await ok("risposta mandata: la bozza si chiude e dice se è partita così com'era", async () => {
    const { d, tasks } = fake();
    await draftForLead("L1", d);
    tasks.push({ id: "altro", key: "manual:1", clientId: null, leadId: "L1", title: "Chiamare", detail: null, role: "commerciale", dueAt: null, status: "aperto", doneAt: null, doneBy: null, urgent: false, createdAt: "2026-12-11T08:00:00Z" });
    assert.equal(await closeHermesDrafts("L1", `  ${DRAFT.replace(/ /g, "  ")} `, d), 1);
    assert.equal(tasks[0].doneBy, "Hermes: bozza inviata così com'era");
    assert.equal(tasks[1].status, "aperto"); // the manual task is not Hermes'
    const second = fake();
    await draftForLead("L1", second.d);
    await closeHermesDrafts("L1", "Ciao Maria, ti chiamo tra poco", second.d);
    assert.equal(second.tasks[0].doneBy, "Hermes: risposta inviata");
  });

  await ok("la chat mostra la bozza aperta più nuova", async () => {
    const { d } = fake({ ask: async () => JSON.stringify({ azione: "passa_al_team", testo: "", motivo: "Lamentela." }) });
    assert.equal(await openHermesDraft("L1", d), null);
    await draftForLead("L1", d);
    const v = await openHermesDraft("L1", d);
    assert.equal(v?.kind, "persona");
    assert.equal(v?.messageId, "m2");
    assert.equal(v?.text, "Hermes non ha scritto la bozza. Lamentela.");
  });

  await ok("bozza superata nella chat: se dopo scrive qualcun altro, non si vede più", async () => {
    const { d } = fake();
    await draftForLead("L1", d);
    const v = await openHermesDraft("L1", d);
    assert.equal(freshDraft(v, CHAT)?.text, DRAFT);
    assert.equal(freshDraft(v, [...CHAT, msg("m6", "in", "Ci sei?", "Maria Rossi")]), null);
    assert.equal(freshDraft(v, [...CHAT, msg("m7", "out", "Ciao! Ti faccio due domande", "bot")]), null);
    assert.equal(freshDraft(null, CHAT), null);
  });

  await ok("più messaggi di fila: una bozza sola, dopo l'ultimo", async () => {
    const runs: string[] = [];
    const run = async (id: string) => { runs.push(id); return "bozza"; };
    scheduleHermesDraft("L9", { waitMs: 30, run });
    await sleep(10);
    scheduleHermesDraft("L9", { waitMs: 30, run });
    await sleep(15);
    assert.deepEqual(runs, []);
    await sleep(40);
    assert.deepEqual(runs, ["L9"]);
  });

  console.log(`\n${n} prove passate`);
}

main().catch((e) => { console.error(e); process.exit(1); });
