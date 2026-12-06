// The numbers the partner's plan asks to record for the VendiOra Meta campaign (p. 5), next to the plan's illustrative
// rates. Rendered on the server by the leads page (no client code).
import { waitText } from "@/lib/vendiora/contact-plan";
import { PLAN_RATES, TEST_LEADS, pct, type PlanKpis } from "@/lib/vendiora/plan-kpis";

const dayFmt = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", timeZone: "Europe/Rome" });
const rate = (r: number) => `${Math.round(r * 100)}%`;

export function PlanKpisCard({ k }: { k: PlanKpis }) {
  const test = `${TEST_LEADS.min}–${TEST_LEADS.max}`;
  const scope = k.testFrom
    ? `Test sui prossimi ${test} lead: ${k.leads} finora, dal ${dayFmt.format(Date.parse(k.testFrom))}.`
    : `Tutti i ${k.leads} lead della campagna finora: il test sui prossimi ${test} lead parte col primo lead che riceve il nuovo WhatsApp.`;
  const stats = [
    {
      label: "Tempo alla prima chiamata",
      value: k.medianFirstCallMs == null ? "—" : waitText(k.medianFirstCallMs),
      // The CRM only sees when the outcome is logged, not when the phone call was made
      sub: k.called ? `a metà dei lead chiamati, fino all'esito registrato · entro 5 min: ${k.calledIn5} su ${k.called}` : "nessuna chiamata registrata",
    },
    { label: "Contatti raggiunti", value: k.reached, sub: `${pct(k.reached, k.leads)} dei lead` },
    { label: "Appuntamenti", value: k.appointments, sub: `${pct(k.appointments, k.leads)} dei lead · piano ${rate(PLAN_RATES.appointments)}` },
    {
      label: "Presenze",
      value: k.held,
      // Only consultations whose date has passed: a booked one still ahead is neither a presence nor an absence yet
      sub: `${pct(k.held, k.appointments - k.upcoming)} delle consulenze già passate · piano ${rate(PLAN_RATES.held)}${k.upcoming ? ` · ${k.upcoming} ancora da fare` : ""}${k.noShows ? ` · assenze: ${k.noShows}` : ""}`,
    },
    { label: "Vendite", value: k.sales, sub: `${pct(k.sales, k.held)} delle consulenze · piano ${rate(PLAN_RATES.sales)}` },
  ];
  return (
    <section className="rounded-xl border bg-card p-4 shadow-card" aria-labelledby="piano-numeri-titolo">
      <h2 id="piano-numeri-titolo" className="text-sm font-semibold">Campagna Meta VendiOra: i numeri del piano</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">{scope}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg bg-muted/40 p-3">
            <dt className="text-xs font-medium text-muted-foreground">{s.label}</dt>
            <dd className="mt-0.5 text-xl font-semibold tabular-nums">{s.value}</dd>
            <dd className="text-xs text-muted-foreground">{s.sub}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        Le percentuali «piano» sono quelle della simulazione del PDF: valori illustrativi, non risultati attesi garantiti.
      </p>
    </section>
  );
}
