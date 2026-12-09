"use client";

// The partner's plan («Piano conversione lead Meta», pp. 2–4) on the page of a VendiOra campaign lead: the call script, the
// follow-up steps with what the CRM already knows, the message for leads already acquired. The texts can be copied:
// nothing is sent from here. Shown to whoever opens the lead (the salesperson who calls), not only to VendiOra admins.
import { toast } from "sonner";
import {
  CalendarPlus, CheckCircle2, ChevronRight, Circle, CircleDot, CircleSlash, Copy, Info, ListChecks, MinusCircle, OctagonX, TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLeadBrand } from "@/components/shared/CurrentUserContext";
import { cn } from "@/lib/utils";
import type { Lead, LeadEvent } from "@/lib/leads/types";
import {
  BOOKING_URL, CADENCE_INTRO, CADENCE_TITLE, CALL_GUIDANCE, CALL_NOTE, CALL_SCRIPT, CALL_TITLE, RECOVERY_TEXT, RECOVERY_TITLE, STOP_LABELS,
  STOP_RULE, budgetAnswer, cadenceView, fillPlanText, followupSent, goalPhrase, isVendioraCampaignLead, stopReason, unfilled, type StepState,
  type StepView,
} from "@/lib/vendiora/contact-plan";

const whenFmt = new Intl.DateTimeFormat("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });

type Note = { tone: "warn" | "info"; text: string };

export function LeadContactPlanCard({ lead, events, nowMs, consultant }: { lead: Lead; events: LeadEvent[]; nowMs: number; consultant: string | null }) {
  const brand = useLeadBrand();
  if (brand !== "VendiOra" || !isVendioraCampaignLead(lead)) return null;

  const stop = stopReason(lead, events);
  const goal = goalPhrase(lead);
  const budget = budgetAnswer(lead);
  const fields = { name: lead.name, consultant, goal };
  const view = cadenceView(lead, events, nowMs);
  // The automatic «+ 72 ore» closes the cycle («chiudere il ciclo senza insistere»): no recovery message after it, the lead is closed
  const lastSent = followupSent(events, "72h");
  const current = view.steps.find((s) => s.state === "in_ritardo") ?? view.steps.find((s) => s.state === "adesso");
  const status = stop ? "Tentativi fermi" : view.over ? "Sequenza conclusa" : current ? `Adesso: ${current.what}` : null;

  const callNotes: Note[] = goal ? [] : [{ tone: "warn", text: "Nelle risposte non c'è l'obiettivo: [risposta del form] va chiesta a voce." }];
  const recoveryNotes: Note[] = [
    ...(goal ? [] : [{ tone: "warn" as const, text: "Nelle risposte non c'è l'obiettivo: completa [obiettivo reale] prima di mandarlo." }]),
    budget
      ? { tone: "info" as const, text: `Budget indicato nel modulo: ${budget}.` }
      : {
          tone: "warn" as const,
          text: `Nelle risposte non c'è un budget${lead.source === "meta_form" ? " (il modulo Meta non lo chiede)" : ""}: il testo del piano dice «anche in base al budget che hai indicato», valuta tu prima di mandarlo.`,
        },
  ];

  return (
    <section className="rounded-xl border bg-card shadow-card" aria-labelledby="piano-contatto-titolo">
      <header className="flex flex-wrap items-center gap-2 px-4 pb-2 pt-3.5">
        <ListChecks className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="piano-contatto-titolo" className="text-sm font-semibold">Piano di contatto</h2>
        {status && <span className="ml-auto text-xs font-medium text-muted-foreground">{status}</span>}
      </header>
      <div className="space-y-2.5 px-4 pb-4">
        {stop ? (
          <div className="flex gap-2.5 rounded-lg bg-muted/50 p-3 text-sm">
            <OctagonX className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="font-medium">{STOP_LABELS[stop]}</p>
              <p className="mt-1 text-xs text-muted-foreground">{STOP_RULE}</p>
            </div>
          </div>
        ) : (
          <>
            <Part title={CALL_TITLE} open={!view.over && (current?.key === "5min" || current?.key === "24h")}>
              <p className="text-xs text-muted-foreground">{CALL_GUIDANCE}</p>
              <TextToCopy text={fillPlanText(CALL_SCRIPT, fields)} notes={callNotes} />
              <p className="text-xs text-muted-foreground">{CALL_NOTE}</p>
              <a
                href={BOOKING_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-primary hover:underline"
              >
                <CalendarPlus className="size-4" aria-hidden="true" />
                Fissa la consulenza su Cal.com
              </a>
            </Part>

            <Part title={CADENCE_TITLE} open={!view.over}>
              <p className="text-xs text-muted-foreground">{CADENCE_INTRO}</p>
              {view.over ? (
                <p className="rounded-lg bg-muted/50 p-3 text-sm">
                  {lastSent
                    ? "L'ultimo messaggio (+ 72 ore) è partito in automatico e chiude il ciclo. Se non arriva risposta, chiudi il lead come «Non interessato» con motivo «Non è il momento»."
                    : <>Le 72 ore della sequenza sono passate ({whenFmt.format(view.overAt)}): per riprendere il contatto c&apos;è il messaggio di recupero qui sotto.</>}
                </p>
              ) : (
                <ol className="space-y-1">
                  {view.steps.map((s) => <Step key={s.key} step={s} />)}
                </ol>
              )}
              <p className="text-xs text-muted-foreground">{STOP_RULE}</p>
            </Part>

            {!lastSent && (
              <Part title={RECOVERY_TITLE} open={view.over}>
                <TextToCopy text={fillPlanText(RECOVERY_TEXT, fields)} notes={recoveryNotes} />
              </Part>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Part({ title, open, children }: { title: string; open: boolean; children: React.ReactNode }) {
  return (
    <details open={open} className="group rounded-lg border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
        {title}
      </summary>
      <div className="space-y-2.5 px-3 pb-3">{children}</div>
    </details>
  );
}

function TextToCopy({ text, notes }: { text: string; notes: Note[] }) {
  const missing = unfilled(text);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(missing.length ? `Testo copiato: prima di usarlo completa ${missing.join(", ")}` : "Testo copiato");
    } catch {
      toast.error("Non riesco a copiare: seleziona il testo a mano");
    }
  }
  return (
    <div className="space-y-2">
      <blockquote className="whitespace-pre-line rounded-lg bg-muted/50 p-3 text-sm leading-relaxed">{text}</blockquote>
      {notes.map((n) => (
        <p key={n.text} className={cn("flex gap-1.5 text-xs", n.tone === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
          {n.tone === "warn" ? <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" /> : <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />}
          {n.text}
        </p>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        <Copy />
        Copia il testo
      </Button>
    </div>
  );
}

const STATE: Record<StepState, { icon: typeof Circle; tone: string; label: string }> = {
  fatto: { icon: CheckCircle2, tone: "text-emerald-600 dark:text-emerald-400", label: "Fatto" },
  adesso: { icon: CircleDot, tone: "text-primary", label: "Adesso" },
  in_ritardo: { icon: TriangleAlert, tone: "text-amber-600 dark:text-amber-400", label: "In ritardo" },
  non_partito: { icon: CircleSlash, tone: "text-amber-600 dark:text-amber-400", label: "Non partito" },
  non_serve: { icon: MinusCircle, tone: "text-muted-foreground", label: "Non serve" },
  passato: { icon: Circle, tone: "text-muted-foreground/60", label: "Passato" },
  prossimo: { icon: Circle, tone: "text-muted-foreground/40", label: "Più avanti" },
};

function Step({ step: s }: { step: StepView }) {
  const st = STATE[s.state];
  const Icon = st.icon;
  const now = s.state === "adesso" || s.state === "in_ritardo";
  return (
    <li className={cn("flex gap-2.5 rounded-lg px-2 py-1.5", now && "bg-primary/[0.05] ring-1 ring-primary/15")}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", st.tone)} aria-hidden="true" />
      <div className="min-w-0 text-sm">
        <p>
          <span className="font-medium">{s.when} / {s.what}</span>{" "}
          <span className="text-xs text-muted-foreground">· {st.label} · {whenFmt.format(s.dueAt)}</span>
        </p>
        <p className="text-muted-foreground">{s.text}</p>
        {s.detail && <p className="text-xs text-muted-foreground">{s.detail}</p>}
      </div>
    </li>
  );
}
