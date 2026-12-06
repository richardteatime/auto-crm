// VendiOra: what the partner's plan asks to record for the Meta campaign (p. 5: «Registrare tempi di risposta, contatti
// raggiunti, appuntamenti, presenze e vendite») and the test it asks for before raising the budget («Testare sui prossimi
// 30–50 lead prima di scalare il budget»). Pure: the leads page reads leads and events and passes them in.
import { OUTCOME_CONFIG, isCallOutcome, type Lead, type LeadEvent, type LeadStatus } from "@/lib/leads/types";
import { FATHOM_ACTOR, isPlanWelcomeNote, isVendioraCampaignLead, loggedCalls, wasReached } from "@/lib/vendiora/contact-plan";

/** The plan's scenario (p. 5): «Valori illustrativi, non risultati attesi garantiti» */
export const PLAN_RATES = { appointments: 0.4, held: 0.75, sales: 0.25 } as const;
/** «Testare sui prossimi 30–50 lead» */
export const TEST_LEADS = { min: 30, max: 50 } as const;
/** Note salesNoShow writes when Cal.com reports a no-show (engine.ts) */
const NO_SHOW_NOTE = "No-show alla call di vendita";
const FIVE_MIN = 5 * 60_000;
const BOOKED_OR_LATER: readonly LeadStatus[] = ["appuntamento", "proposta", "vinto"];

export interface PlanKpis {
  /** Arrival of the first lead that got the plan's WhatsApp: the test counts from there. null = not started yet */
  testFrom: string | null;
  /** Campaign leads counted: since testFrom, or all of them while the test has not started */
  leads: number;
  /** Leads with a call logged, how many within 5 minutes of arriving, median wait before the first call (ms) */
  called: number;
  calledIn5: number;
  medianFirstCallMs: number | null;
  reached: number;
  appointments: number;
  /** Booked leads whose consultation is still ahead (status «appuntamento», date missing or in the future): left out of the presence rate */
  upcoming: number;
  held: number;
  noShows: number;
  sales: number;
}

export function planKpis(allLeads: readonly Lead[], events: readonly LeadEvent[], nowMs: number = Date.now()): PlanKpis {
  const byLead = new Map<string, LeadEvent[]>();
  for (const e of events) {
    const list = byLead.get(e.leadId);
    if (list) list.push(e);
    else byLead.set(e.leadId, [e]);
  }
  const evOf = (l: Lead) => byLead.get(l.id) ?? [];
  const campaign = allLeads.filter(isVendioraCampaignLead);
  const starts = campaign.filter((l) => evOf(l).some((e) => isPlanWelcomeNote(e.note))).map((l) => Date.parse(l.createdAt));
  const from = starts.length ? Math.min(...starts) : null;
  const counted = from == null ? campaign : campaign.filter((l) => Date.parse(l.createdAt) >= from);

  const waits: number[] = [];
  const k = { reached: 0, appointments: 0, upcoming: 0, held: 0, noShows: 0, sales: 0 };
  for (const l of counted) {
    const ev = evOf(l);
    const first = loggedCalls(ev)[0];
    if (first) waits.push(Math.max(0, Date.parse(first.createdAt) - Date.parse(l.createdAt)));
    if (wasReached(ev)) k.reached++;
    if (BOOKED_OR_LATER.includes(l.status) || ev.some((e) => e.toStatus === "appuntamento")) k.appointments++;
    if (l.status === "appuntamento" && !(l.nextActionAt && Date.parse(l.nextActionAt) <= nowMs)) k.upcoming++;
    if (consultationHeld(l, ev)) k.held++;
    if (ev.some((e) => (e.type === "call" && e.outcome === "assente") || (e.note || "").startsWith(NO_SHOW_NOTE))) k.noShows++;
    if (l.status === "vinto") k.sales++;
  }
  waits.sort((a, b) => a - b);
  return {
    testFrom: from == null ? null : new Date(from).toISOString(),
    leads: counted.length,
    called: waits.length,
    calledIn5: waits.filter((w) => w <= FIVE_MIN).length,
    medianFirstCallMs: waits.length ? median(waits) : null,
    ...k,
  };
}

/** The consultation took place: proposal or sale, a call Fathom recorded, or a call logged on the booked lead with an answer other than a new date */
function consultationHeld(l: Lead, ev: readonly LeadEvent[]): boolean {
  if (l.status === "proposta" || l.status === "vinto") return true;
  return ev.some(
    (e) =>
      e.type === "call" &&
      (e.actorName === FATHOM_ACTOR ||
        (e.fromStatus === "appuntamento" && isCallOutcome(e.outcome) && e.outcome !== "appuntamento" && OUTCOME_CONFIG[e.outcome].countsAsAnswered)),
  );
}

function median(sorted: readonly number[]): number {
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

/** «12%», or «—» when there is nothing to divide by */
export function pct(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : "—";
}
