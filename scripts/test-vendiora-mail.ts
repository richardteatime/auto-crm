// Email ai lead e clienti VendiOra: partono solo dalla casella VendiOra, mai da quella di SarconX.
// Variabili finte e un indirizzo che rifiuta la connessione: nessuna email vera. node_modules/.bin/tsx scripts/test-vendiora-mail.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let n = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log("ok ", name); };
const VD = ["VENDIORA_SMTP_HOST", "VENDIORA_SMTP_PORT", "VENDIORA_SMTP_USER", "VENDIORA_SMTP_PASS", "VENDIORA_SMTP_FROM"];

async function main() {
  // The SarconX mailbox is configured, VendiOra's is not
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_PORT = "1";
  process.env.SMTP_USER = "noreply@sarconx.example";
  process.env.SMTP_PASS = "prova";
  for (const k of VD) delete process.env[k];
  const { sendVendioraMail, vendioraMailReady } = await import("../src/lib/leads/notify");
  const errors: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };

  try {
    await ok("senza casella VendiOra: niente email, e nessun ripiego sulla casella SarconX", async () => {
      assert.equal(vendioraMailReady(), false);
      assert.equal(await sendVendioraMail(["lead@example.com"], "VendiOra · prova", "<p>x</p>", "x"), false);
      assert.equal(errors.length, 0, "nessun tentativo di invio");
    });

    await ok("casella VendiOra a metà (manca la password): ancora niente", async () => {
      process.env.VENDIORA_SMTP_HOST = "127.0.0.1";
      process.env.VENDIORA_SMTP_USER = "info@vendiora.example";
      assert.equal(vendioraMailReady(), false);
      assert.equal(await sendVendioraMail(["lead@example.com"], "s", "<p>x</p>", "x"), false);
      assert.equal(errors.length, 0);
    });

    await ok("con la casella VendiOra prova a spedire da lì (qui la connessione è rifiutata)", async () => {
      process.env.VENDIORA_SMTP_PORT = "1";
      process.env.VENDIORA_SMTP_PASS = "prova";
      assert.equal(vendioraMailReady(), true);
      assert.equal(await sendVendioraMail(["lead@example.com"], "s", "<p>x</p>", "x"), false);
      assert.ok(errors.some((e) => e.startsWith("[mail vendiora]")), "errore della casella VendiOra");
      assert.ok(!errors.some((e) => e.startsWith("[mail]")), "la casella SarconX non viene toccata");
    });

    await ok("nessun lead o cliente VendiOra riceve email dal mittente SarconX", () => {
      for (const f of ["src/lib/vendiora/engine.ts", "src/lib/vendiora/automations.ts"]) {
        const src = readFileSync(f, "utf8");
        assert.ok(!/\bsendMail\(/.test(src), `${f} usa ancora sendMail`);
        assert.ok(/sendVendioraMail\(/.test(src), `${f} usa sendVendioraMail`);
      }
    });
  } finally {
    console.error = orig;
  }
  console.log(`\n${n} prove passate`);
}

main().catch((e) => { console.error(e); process.exit(1); });
