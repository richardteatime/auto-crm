// Prove del primo messaggio WhatsApp (testo del piano del socio, due orari liberi da Cal.com) e della guida PDF dopo la
// prenotazione, con servizi finti: nessun messaggio vero, nessuna chiamata a Cal.com, nessun database.
//   node_modules/.bin/tsx scripts/test-wa-welcome.ts        (provarlo anche con TZ=UTC e TZ=America/New_York)
import assert from "node:assert/strict";
import { WaSendError } from "../src/lib/vendiora/wa";
import { WA_OPTOUT_EVENT_PREFIX } from "../src/lib/vendiora/wa-guard";
import {
  GUIDE_CAPTION, GUIDE_FILE, GUIDE_SCALE_FILE, pickSlots, sendGuideAfterBooking, sendWelcomeKit, slotPhrase, welcomeText, type WelcomeDeps,
} from "../src/lib/vendiora/welcome";

type L = Parameters<typeof sendWelcomeKit>[0];
const lead = { id: "l1", name: "mario rossi", line: "ecommerce", source: "meta_form", phoneE164: "+390000000000", assignedTo: "u1", formData: null } as unknown as L;
const scaleLead = { ...lead, formData: JSON.stringify({ "qual_è_il_tuo_punto_di_partenza?": "ho_già_uno_store,_ma_vendo_poco" }) } as L;

// Cal.com in December: Rome = UTC+1. Free times every half hour 9:00–19:30 (as the «Working hours» of the event)
const HALF_HOURS = Array.from({ length: 22 }, (_, i) => `${String(9 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const day = (date: string, times = HALF_HOURS) => times.map((t) => `${date}T${t}:00.000+01:00`);
/** Mon 7 – Fri 11 December 2026, then Mon 14 – Tue 15 (no weekend, like the event) */
const WEEK = [...day("2026-12-07"), ...day("2026-12-08"), ...day("2026-12-09"), ...day("2026-12-10"), ...day("2026-12-11"), ...day("2026-12-14"), ...day("2026-12-15")];
const rome = (date: string, hm: string) => new Date(`${date}T${hm}:00.000+01:00`);
const phrase = (starts: string[], now: Date) => { const two = pickSlots(starts, now); return two.length ? slotPhrase(two, now) : null; };

const BODY = "Ho ricevuto la tua candidatura per il progetto eCommerce. Vorrei approfondire un paio di aspetti per capire se possiamo aiutarti concretamente a partire.";
/** Scritto per esteso (non importato): se cambia il link nel codice, questa prova se ne accorge */
const LINK = "In alternativa ti lascio il link per prenotare in autonomia:\nhttps://cal.com/vendiora-call/call";

function fake(o: Partial<WelcomeDeps> = {}, events: Record<string, string[]> = {}) {
  const notes: string[] = [];
  const texts: string[] = [];
  const docs: { file: string; caption?: string }[] = [];
  const deps: WelcomeDeps = {
    enabled: () => true,
    configured: () => true,
    sendText: async (_p, text) => { texts.push(text); return { chatId: "c", lid: null, id: "t" }; },
    sendDoc: async (_p, d) => { docs.push({ file: d.fileName, caption: d.caption }); return { chatId: "c", lid: null, id: "d" }; },
    readGuide: async () => Buffer.from("pdf"),
    saveMessage: (async () => null) as unknown as WelcomeDeps["saveMessage"],
    saveEvent: (async (e: { note: string | null }) => { notes.push(e.note || ""); }) as unknown as WelcomeDeps["saveEvent"],
    otherLeadsWithPhone: async () => Object.keys(events).map((id) => ({ id })),
    eventsOf: async (id) => (events[id] ?? []).map((note) => ({ note })),
    consultantName: async () => "leonardo",
    freeSlots: async () => WEEK,
    now: () => "2026-12-07T07:45:00.000Z", // lunedì 8:45 a Roma
    ...o,
  };
  return { deps, notes, texts, docs };
}

let n = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => { await fn(); n++; console.log("ok ", name); };

async function main() {
  console.log(`(fuso del processo: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);

  // ------------------------------------------------------------------ orari proposti
  await ok("mattina: pausa pranzo e sera dello stesso giorno, come nel piano", () => {
    assert.equal(phrase(WEEK, rome("2026-12-07", "08:45")), "oggi alle 12:30 oppure alle 18:00");
  });
  await ok("dopo pranzo: stasera oppure domani a pranzo", () => {
    assert.equal(phrase(WEEK, rome("2026-12-07", "13:00")), "oggi alle 18:00 oppure domani alle 12:30");
  });
  await ok("almeno 2 ore di preavviso: alle 16:30 la sera parte dalle 18:30", () => {
    assert.equal(phrase(WEEK, rome("2026-12-07", "16:30")), "oggi alle 18:30 oppure domani alle 12:30");
  });
  await ok("sera tardi o notte: domani", () => {
    assert.equal(phrase(WEEK, rome("2026-12-07", "20:30")), "domani alle 12:30 oppure alle 18:00");
    assert.equal(phrase(WEEK, rome("2026-12-08", "02:00")), "oggi alle 12:30 oppure alle 18:00");
  });
  await ok("venerdì sera: lunedì (il fine settimana non ha orari)", () => {
    assert.equal(phrase(WEEK, rome("2026-12-11", "19:00")), "lunedì alle 12:30 oppure alle 18:00");
  });
  await ok("orari occupati: il primo libero di ogni fascia", () => {
    const busy = new Set(["2026-12-07T12:30", "2026-12-07T13:00", "2026-12-07T18:00"]);
    const starts = WEEK.filter((s) => !busy.has(s.slice(0, 16)));
    assert.equal(phrase(starts, rome("2026-12-07", "08:45")), "oggi alle 13:30 oppure alle 18:30");
  });
  await ok("pausa pranzo tutta piena: un altro orario libero, a 2 ore dall'altro", () => {
    const starts = WEEK.filter((s) => { const hm = s.slice(11, 16); return hm < "12:30" || hm >= "14:30"; });
    assert.equal(phrase(starts, rome("2026-12-07", "08:45")), "oggi alle 11:00 oppure alle 18:00");
  });
  await ok("meno di due orari liberi: nessun orario", () => {
    assert.equal(phrase(day("2026-12-07", ["18:00"]), rome("2026-12-07", "08:45")), null);
    assert.equal(phrase([], rome("2026-12-07", "08:45")), null);
    assert.equal(phrase(["non è una data", "2026-12-07T18:00:00.000+01:00"], rome("2026-12-07", "08:45")), null);
  });

  // ------------------------------------------------------------------ testo
  await ok("testo identico al piano del socio, poi il link per prenotare (chiesto da Leo il 7/12)", () => {
    assert.equal(
      welcomeText({ name: "mario rossi", consultant: "leonardo", times: "oggi alle 12:30 oppure alle 18:00" }),
      `Ciao Mario! Sono Leonardo del team VendiOra.\n\n${BODY}\n\nPossiamo sentirci per una breve chiamata conoscitiva gratuita? Ti è più comodo oggi alle 12:30 oppure alle 18:00?\n\n${LINK}`,
    );
  });
  await ok("senza nome, consulente e orari: stessa forma, «pausa pranzo o verso sera» (p. 3 del piano), link compreso", () => {
    assert.equal(
      welcomeText({ name: "mario@example.com", consultant: "", times: null }),
      `Ciao! Ti scrivo dal team VendiOra.\n\n${BODY}\n\nPossiamo sentirci per una breve chiamata conoscitiva gratuita? Ti è più comodo in pausa pranzo o verso sera?\n\n${LINK}`,
    );
  });
  await ok("il link è quello mandato a mano dal telefono, intero e su una riga sua", () => {
    const t = welcomeText({ name: "mario rossi", consultant: "leonardo", times: null });
    assert.ok(t.endsWith("\nhttps://cal.com/vendiora-call/call"));
    assert.equal(t.split("https://cal.com/vendiora-call/call").length, 2);
  });

  // ------------------------------------------------------------------ primo messaggio
  await ok("invio riuscito: un solo messaggio con gli orari, niente PDF, una nota con gli orari", async () => {
    const f = fake();
    assert.deepEqual(await sendWelcomeKit(lead, f.deps), { sent: true });
    assert.deepEqual(f.texts, [welcomeText({ name: "mario rossi", consultant: "leonardo", times: "oggi alle 12:30 oppure alle 18:00" })]);
    assert.deepEqual(f.docs, []);
    assert.equal(f.notes.length, 1);
    assert.match(f.notes[0], /^WhatsApp: benvenuto inviato: proposti oggi alle 12:30 oppure alle 18:00 \(.+12:30 e .+18:00\), orari liberi su Cal\.com ma NON prenotati\. /);
    assert.match(f.notes[0], /Se risponde, prenota tu la call su cal\.com\/vendiora-call\/call con l'email del lead: così parte da sola la guida PDF$/);
  });
  await ok("Cal.com non risponde: parte lo stesso, chiede pausa pranzo o sera, la nota lo dice", async () => {
    const f = fake({ freeSlots: async () => { throw new Error("The operation was aborted due to timeout"); } });
    assert.deepEqual(await sendWelcomeKit(lead, f.deps), { sent: true });
    assert.ok(f.texts[0].endsWith(`Ti è più comodo in pausa pranzo o verso sera?\n\n${LINK}`));
    assert.match(f.notes[0], /^WhatsApp: benvenuto inviato senza orari \(Cal\.com non ha risposto: The operation was aborted due to timeout\)/);
  });
  await ok("Cal.com senza due orari liberi: stessa cosa", async () => {
    const f = fake({ freeSlots: async () => day("2026-12-07", ["18:00"]) });
    assert.deepEqual(await sendWelcomeKit(lead, f.deps), { sent: true });
    assert.ok(f.texts[0].endsWith(`Ti è più comodo in pausa pranzo o verso sera?\n\n${LINK}`));
    assert.match(f.notes[0], /senza orari \(su Cal\.com non ci sono due orari liberi/);
  });
  await ok("nome del consulente non trovato: «Ti scrivo dal team VendiOra»", async () => {
    const f = fake({ consultantName: async () => { throw new Error("utente non trovato"); } });
    assert.deepEqual(await sendWelcomeKit(lead, f.deps), { sent: true });
    assert.ok(f.texts[0].startsWith("Ciao Mario! Ti scrivo dal team VendiOra.\n\n"));
  });
  await ok("stesso numero già servito da un altro lead: niente messaggio", async () => {
    const f = fake({}, { l0: ["WhatsApp: benvenuto e guida PDF inviati"] });
    const r = await sendWelcomeKit(lead, f.deps);
    assert.equal(r.sent, false);
    assert.deepEqual(f.texts, []);
  });
  await ok("numero scollegato (409): nessuna nota, così la coda può riprovare", async () => {
    const f = fake({ sendText: async () => { throw new WaSendError("WhatsApp non collegato (qr)", 409); } });
    const r = await sendWelcomeKit(lead, f.deps);
    assert.equal(r.sent, false);
    assert.equal(r.offline, true);
    assert.deepEqual(f.notes, []);
  });
  await ok("altri errori restano definitivi (niente doppioni)", async () => {
    for (const e of [new WaSendError("Questo numero non ha WhatsApp", 422), new Error("The operation was aborted due to timeout")]) {
      const f = fake({ sendText: async () => { throw e; } });
      const r = await sendWelcomeKit(lead, f.deps);
      assert.equal(r.offline, undefined);
      assert.deepEqual(f.notes, [`WhatsApp: benvenuto NON inviato (${e.message})`]);
    }
  });

  // ------------------------------------------------------------------ guida dopo la prenotazione
  await ok("dopo la prenotazione: la guida, una volta, con una nota", async () => {
    const f = fake();
    assert.deepEqual(await sendGuideAfterBooking(lead, f.deps), { sent: true });
    assert.deepEqual(f.docs, [{ file: GUIDE_FILE, caption: GUIDE_CAPTION }]);
    assert.deepEqual(f.texts, []);
    assert.deepEqual(f.notes, ["WhatsApp: guida PDF inviata dopo la prenotazione della call"]);
  });
  await ok("chi ha già uno store riceve la guida «Scale»", async () => {
    const f = fake();
    assert.deepEqual(await sendGuideAfterBooking(scaleLead, f.deps), { sent: true });
    assert.equal(f.docs[0].file, GUIDE_SCALE_FILE);
    assert.match(f.notes[0], /«Scale»/);
  });
  await ok("call spostata o riprenotata: la guida non riparte", async () => {
    const f = fake({}, { l1: ["WhatsApp: guida PDF inviata dopo la prenotazione della call"] });
    assert.equal((await sendGuideAfterBooking(lead, f.deps)).sent, false);
    assert.deepEqual(f.docs, []);
    assert.deepEqual(f.notes, []);
  });
  await ok("guida già arrivata col vecchio benvenuto (anche da un altro lead con lo stesso numero): non riparte", async () => {
    for (const old of ["WhatsApp: benvenuto e guida PDF inviati", "WhatsApp: benvenuto e guida PDF «Scale» inviati (ha già uno store)"]) {
      const f = fake({}, { l0: [old] });
      assert.equal((await sendGuideAfterBooking(lead, f.deps)).sent, false);
      assert.deepEqual(f.docs, []);
    }
  });
  await ok("vecchio benvenuto con guida NON inviata: la guida parte", async () => {
    const f = fake({}, { l1: ["WhatsApp: benvenuto inviato, guida PDF NON inviata (errore)"] });
    assert.equal((await sendGuideAfterBooking(lead, f.deps)).sent, true);
  });
  await ok("chi ha scritto STOP non riceve la guida", async () => {
    const f = fake({}, { l1: [`${WA_OPTOUT_EVENT_PREFIX}: il lead ha chiesto di non essere più scritto su WhatsApp («stop»)`] });
    assert.deepEqual(await sendGuideAfterBooking(lead, f.deps), { sent: false, reason: "ha scritto STOP" });
    assert.deepEqual(f.docs, []);
  });
  await ok("invio della guida fallito: una nota, nessun nuovo tentativo", async () => {
    const f = fake({ sendDoc: async () => { throw new WaSendError("WhatsApp non collegato (reconnecting)", 409); } });
    assert.equal((await sendGuideAfterBooking(lead, f.deps)).sent, false);
    assert.deepEqual(f.notes, ["WhatsApp: guida PDF NON inviata dopo la prenotazione (WhatsApp non collegato (reconnecting)): se serve, mandala a mano"]);
  });
  await ok("non è un lead della campagna, o benvenuto spento: niente guida", async () => {
    const other = fake();
    assert.equal((await sendGuideAfterBooking({ ...lead, source: "calcom" } as L, other.deps)).sent, false);
    const off = fake({ enabled: () => false });
    assert.equal((await sendGuideAfterBooking(lead, off.deps)).sent, false);
    assert.deepEqual([...other.docs, ...off.docs, ...other.notes, ...off.notes], []);
  });

  console.log(`\n${n} prove superate`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
