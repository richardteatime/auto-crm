// Avviso «WhatsApp VendiOra scollegato»: quando parte, quando no, testi e destinatari.
// Solo funzioni pure e variabili finte: nessuna email, nessun database. node_modules/.bin/tsx scripts/test-wa-avviso.ts
import assert from "node:assert/strict";
import { durationIt, initialWaWatch, stepWaWatch, waAlertText, type WaWatchEvent, type WaWatchState, type WaState } from "../src/lib/vendiora/wa-watch";

const MIN = 60_000;
const H = 60 * MIN;
let n = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log("ok ", name); };

/** Readings [minute, status] in order; returns the alerts with the minute they fire */
function run(readings: [number, WaState][], reason: string | null = null): { at: number; e: WaWatchEvent }[] {
  let s: WaWatchState = initialWaWatch();
  const out: { at: number; e: WaWatchEvent }[] = [];
  for (const [m, status] of readings) {
    const r = stepWaWatch(s, { status, reason }, m * MIN);
    s = r.state;
    if (r.event) out.push({ at: m, e: r.event });
  }
  return out;
}
/** One reading every 2 minutes, like the CRM round */
const every2 = (from: number, to: number, status: WaState): [number, WaState][] => {
  const a: [number, WaState][] = [];
  for (let m = from; m <= to; m += 2) a.push([m, status]);
  return a;
};
const kinds = (ev: { at: number; e: WaWatchEvent }[]) => ev.map((x) => [x.at, x.e.kind]);

async function main() {
  await ok("sempre collegato: nessun avviso", () => assert.deepEqual(run(every2(0, 600, "connected")), []));

  await ok("caduta breve come le 4 del 04-05/12: nessun avviso", () =>
    assert.deepEqual(run([[0, "connected"], [2, "reconnecting"], [4, "connected"], [6, "connected"]]), []));

  await ok("giù 8 minuti e poi torna: nessun avviso, neanche «di nuovo collegato»", () =>
    assert.deepEqual(run([[0, "connected"], ...every2(2, 10, "reconnecting"), [12, "connected"]]), []));

  await ok("giù da più di 10 minuti: un avviso solo, al decimo minuto", () => {
    const ev = run([[0, "connected"], ...every2(2, 60, "reconnecting")]);
    assert.deepEqual(kinds(ev), [[12, "down"]]);
    assert.equal(ev[0].e.downForMs, 10 * MIN);
  });

  await ok("resta giù: promemoria ogni 3 ore, poi «di nuovo collegato» una volta", () => {
    const ev = run([[0, "connected"], ...every2(2, 400, "reconnecting"), [402, "connected"], [404, "connected"]]);
    assert.deepEqual(kinds(ev), [[12, "down"], [192, "still_down"], [372, "still_down"], [402, "up"]]);
    assert.equal(ev[3].e.downForMs, 400 * MIN);
  });

  await ok("come il 06/12 (giù dalle 01:12 per 12 ore): avviso entro 12 minuti", () => {
    const start = 72; // 01:12
    const ev = run([[start - 2, "connected"], ...every2(start, start + 12 * 60, "reconnecting")]);
    assert.equal(ev[0].e.kind, "down");
    assert.ok(ev[0].at - start <= 12);
  });

  await ok("servizio che non risponde, QR e sessione chiusa contano come scollegato", () => {
    for (const s of ["unreachable", "qr", "logged_out", "disconnected", "connecting"] as WaState[]) {
      assert.deepEqual(kinds(run(every2(0, 12, s))), [[10, "down"]], s);
    }
  });

  await ok("stato che cambia mentre è giù: il conto non riparte", () =>
    assert.deepEqual(kinds(run([[0, "reconnecting"], [4, "qr"], [8, "logged_out"], [10, "unreachable"]])), [[10, "down"]]));

  await ok("WhatsApp non configurato: mai avvisi", () => assert.deepEqual(run(every2(0, 300, "not_configured")), []));

  await ok("testi dell'avviso", () => {
    const t = waAlertText({ kind: "down", status: "reconnecting", reason: "WhatsApp ha rifiutato la versione del programma, riprovo", downForMs: 12 * MIN });
    assert.equal(t.subject, "WhatsApp VendiOra scollegato da 12 min");
    assert.equal(t.lines[0], "Il numero WhatsApp di VendiOra non è collegato da 12 min: sta provando a ricollegarsi. Motivo indicato: WhatsApp ha rifiutato la versione del programma, riprovo");
    assert.match(t.lines[2], /scansionato dal telefono del numero VendiOra/);
    assert.equal(t.push.title, "WhatsApp VendiOra scollegato");
    const again = waAlertText({ kind: "still_down", status: "logged_out", reason: null, downForMs: 3 * H + 10 * MIN });
    assert.equal(again.subject, "WhatsApp VendiOra ancora scollegato (da 3 h 10 min)");
    assert.doesNotMatch(again.lines[0], /Motivo/);
    const up = waAlertText({ kind: "up", downForMs: 2 * H });
    assert.equal(up.subject, "WhatsApp VendiOra di nuovo collegato");
    assert.equal(up.lines[0], "Il numero WhatsApp di VendiOra è di nuovo collegato. Era scollegato da 2 h.");
    for (const x of [t, again, up]) assert.doesNotMatch(JSON.stringify(x), /sarconx/i);
  });

  await ok("durate", () => {
    assert.equal(durationIt(30_000), "1 min");
    assert.equal(durationIt(59 * MIN), "59 min");
    assert.equal(durationIt(60 * MIN), "1 h");
    assert.equal(durationIt(125 * MIN), "2 h 5 min");
  });

  await ok("destinatari: lista dei lead + lista in più, senza doppioni, ognuno col suo CRM", async () => {
    process.env.LEAD_ALERT_EMAILS = "leo@example.com, matteo@example.com";
    process.env.LEAD_ALERT_LINKS = "matteo@example.com=https://crm-matteo.example/";
    delete process.env.APP_URL;
    const { teamAlertGroups } = await import("../src/lib/leads/notify");
    assert.deepEqual(teamAlertGroups("francesco@example.com; LEO@example.com"), [
      ["https://crm.app.easlydev.online", ["leo@example.com", "francesco@example.com"]],
      ["https://crm-matteo.example", ["matteo@example.com"]],
    ]);
    assert.deepEqual(teamAlertGroups(undefined).map(([, to]) => to.length), [1, 1]);
  });

  console.log(`\n${n} prove ok`);
}

main().catch((e) => { console.error(e); process.exit(1); });
