// VendiOra in a separate CRM instance (e.g. CRM Matteo): shown only with VENDIORA_ENABLED=1, while everything automatic
// (first WhatsApp, queue, playbook, webhooks) stays in the SarconX CRM; the SarconX CRM behaves as before.
// Run: node_modules/.bin/tsx scripts/test-vendiora-istanze.ts   (nothing here leaves this computer: Appwrite is a fake fetch)
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { vendioraAutomationsHere, vendioraEnabled } from "../src/lib/roles";
import { brandForLead } from "../src/lib/vendiora/contact-plan";

const SEP = "crmprova";
const SECRET = "segreto-di-prova";

function setEnv(label: string | null, flag: string | null) {
  if (label === null) delete process.env.CRM_ACCESS_LABEL;
  else process.env.CRM_ACCESS_LABEL = label;
  if (flag === null) delete process.env.VENDIORA_ENABLED;
  else process.env.VENDIORA_ENABLED = flag;
}

let n = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  n++;
  console.log("✓", name);
};

async function main() {
  for (const k of ["CRM_BLOCKED_USERS", "LEADS_SOURCES", "CRM_ACCESS_LABEL", "VENDIORA_ENABLED"]) delete process.env[k];

  await ok("interruttore: il CRM SarconX resta com'era", () => {
    for (const [flag, on] of [[null, true], ["", true], ["1", true], ["0", false]] as const) {
      setEnv(null, flag);
      assert.equal(vendioraEnabled(), on, `SarconX con VENDIORA_ENABLED=${flag}`);
      assert.equal(vendioraAutomationsHere(), on, `automatico nel CRM SarconX con VENDIORA_ENABLED=${flag}`);
    }
  });

  await ok("interruttore: un CRM separato la mostra solo con VENDIORA_ENABLED=1, e lì niente parte da solo", () => {
    for (const [flag, on] of [[null, false], ["", false], ["0", false], ["true", false], ["1", true], [" 1 ", true]] as const) {
      setEnv(SEP, flag);
      assert.equal(vendioraEnabled(), on, `CRM separato con VENDIORA_ENABLED=${flag}`);
      assert.equal(vendioraAutomationsHere(), false, `automatico nel CRM separato con VENDIORA_ENABLED=${flag}`);
    }
  });

  await ok("i punti che scrivono da soli ai lead decidono solo col CRM SarconX", () => {
    const files = [
      "src/lib/leads/service.ts", "src/instrumentation.ts", "src/lib/vendiora/bot.ts",
      "src/app/api/vendiora/wa/inbound/route.ts", "src/app/api/vendiora/calcom/route.ts", "src/app/api/vendiora/fathom/route.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      assert.ok(src.includes("vendioraAutomationsHere()"), `${f} deve usare vendioraAutomationsHere()`);
      assert.ok(!src.includes("vendioraEnabled()"), `${f} non deve più decidere con vendioraEnabled()`);
    }
  });

  await ok("marchio nei messaggi rapidi: VendiOra solo ai lead e-commerce", () => {
    assert.equal(brandForLead({ line: "ecommerce" }, "VendiOra"), "VendiOra");
    assert.equal(brandForLead({ line: "sito" }, "VendiOra"), "SarconX");
    assert.equal(brandForLead({ line: null }, "VendiOra"), "SarconX");
    assert.equal(brandForLead({ line: "ecommerce" }, "SarconX"), "SarconX");
  });

  // The proxy reads the session secret when loaded: set it before importing
  process.env.SESSION_SECRET = SECRET;
  process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT = "http://appwrite.prova.invalid/v1";
  const labels: Record<string, string[]> = { "u-sep": [SEP], "u-main": [] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const id = String(input).split("/users/")[1] ?? "";
    return new Response(JSON.stringify({ labels: labels[id] ?? [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const { proxy } = await import("../src/proxy");
  const { NextRequest } = await import("next/server");
  const token = (u: string) => `${u}.s1.${createHmac("sha256", SECRET).update(`${u}.s1`).digest("hex")}`;
  const hit = (path: string, user: string) =>
    proxy(new NextRequest(`https://crm.prova.invalid${path}`, { headers: { cookie: `appwrite-session=${token(user)}` } }));
  const passes = (r: Response) => r.headers.get("x-middleware-next") === "1";
  const goesTo = (r: Response) => new URL(r.headers.get("location") || "https://nessuno.invalid/").pathname;

  await ok("proxy: CRM separato con VendiOra spenta → si torna ai lead", async () => {
    setEnv(SEP, null);
    assert.equal(goesTo(await hit("/vendiora", "u-sep")), "/leads");
    assert.equal((await hit("/api/vendiora/calendar", "u-sep")).status, 404);
  });

  await ok("proxy: CRM separato con VendiOra accesa → si entra", async () => {
    setEnv(SEP, "1");
    assert.ok(passes(await hit("/vendiora", "u-sep")));
    assert.ok(passes(await hit("/vendiora/whatsapp", "u-sep")));
    assert.ok(passes(await hit("/api/vendiora/calendar", "u-sep")));
  });

  await ok("proxy: CRM SarconX come prima (accesa di base, spenta con 0)", async () => {
    setEnv(null, null);
    assert.ok(passes(await hit("/vendiora", "u-main")));
    setEnv(null, "0");
    assert.equal(goesTo(await hit("/vendiora", "u-main")), "/leads");
  });

  console.log(`\n${n} prove superate`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
