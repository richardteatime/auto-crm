// Prove del kit di benvenuto con servizi finti (nessun messaggio vero): node_modules/.bin/tsx scripts/test-wa-welcome.ts
import assert from "node:assert/strict";
import { WaSendError } from "../src/lib/vendiora/wa";
import { sendWelcomeKit, type WelcomeDeps } from "../src/lib/vendiora/welcome";

const lead = { id: "l1", name: "Prova", line: "ecommerce", source: "meta_form", phoneE164: "+390000000000" } as Parameters<typeof sendWelcomeKit>[0];

function fake(sendText: WelcomeDeps["sendText"]) {
  const notes: string[] = [];
  const deps: WelcomeDeps = {
    enabled: () => true,
    configured: () => true,
    sendText,
    sendDoc: async () => ({ chatId: "c", lid: null, id: "d" }),
    readGuide: async () => Buffer.from("pdf"),
    saveMessage: (async () => null) as unknown as WelcomeDeps["saveMessage"],
    saveEvent: (async (e: { note: string | null }) => { notes.push(e.note || ""); }) as unknown as WelcomeDeps["saveEvent"],
    otherLeadsWithPhone: async () => [],
    eventsOf: async () => [],
    now: () => "2026-12-04T00:00:00.000Z",
  };
  return { deps, notes };
}

const fails = (e: Error): WelcomeDeps["sendText"] => async () => { throw e; };

let n = 0;
const ok = async (name: string, fn: () => Promise<void>) => { await fn(); n++; console.log("ok ", name); };

async function main() {
  await ok("invio riuscito: testo, PDF e una nota", async () => {
    const f = fake(async () => ({ chatId: "c", lid: null, id: "t" }));
    assert.deepEqual(await sendWelcomeKit(lead, f.deps), { sent: true });
    assert.deepEqual(f.notes, ["WhatsApp: benvenuto e guida PDF inviati"]);
  });

  await ok("numero scollegato (409): nessuna nota, così la coda può riprovare", async () => {
    const f = fake(fails(new WaSendError("WhatsApp non collegato (qr)", 409)));
    const r = await sendWelcomeKit(lead, f.deps);
    assert.equal(r.sent, false);
    assert.equal(r.offline, true);
    assert.deepEqual(f.notes, []);
  });

  await ok("altri errori restano definitivi (niente doppioni)", async () => {
    for (const e of [new WaSendError("Questo numero non ha WhatsApp", 422), new Error("The operation was aborted due to timeout")]) {
      const f = fake(fails(e));
      const r = await sendWelcomeKit(lead, f.deps);
      assert.equal(r.offline, undefined);
      assert.deepEqual(f.notes, [`WhatsApp: benvenuto NON inviato (${e.message})`]);
    }
  });

  console.log(`\n${n} gruppi di prove superati`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
