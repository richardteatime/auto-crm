"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import itLocale from "@fullcalendar/core/locales/it";
import type { DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from "@fullcalendar/core";
import type { DateClickArg } from "@fullcalendar/interaction";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/shared/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { LEAD_STATUS_CONFIG, type Lead } from "@/lib/leads/types";
import type { VdCalEvent } from "@/lib/vendiora/types";
import { toLocalInput, datePresets } from "@/components/leads/lead-ui";
import { api, Field, inputCls, textareaCls } from "./ui";

type LineFilter = "tutti" | "ecommerce" | "sito";
const LINE_LABEL: Record<LineFilter, string> = { tutti: "Tutti", ecommerce: "E-commerce / DFY", sito: "Sito web" };
const LEGEND: Array<[string, string]> = [
  [LEAD_STATUS_CONFIG.nuovo.color, "Da contattare"],
  [LEAD_STATUS_CONFIG.da_richiamare.color, "Da richiamare"],
  [LEAD_STATUS_CONFIG.appuntamento.color, "Appuntamento / call di vendita"],
  [LEAD_STATUS_CONFIG.proposta.color, "Proposta: sentire"],
  ["#f97316", "Call con i clienti"],
];

/** Vendiora calendar: when to call each lead back (the «Prossimo contatto» of the lead card) + the clients' coaching calls */
export function CalendarBoard() {
  const router = useRouter();
  const calRef = useRef<FullCalendar>(null);
  const [view, setView] = useState<"dayGridMonth" | "listMonth" | null>(null);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [events, setEvents] = useState<VdCalEvent[] | null>(null);
  const [line, setLine] = useState<LineFilter>("tutti");
  const [dialog, setDialog] = useState<{ open: boolean; day: Date | null }>({ open: false, day: null });

  useEffect(() => {
    // Phone: month list (a month grid is unreadable at 360 px); computer: month grid
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView(window.innerWidth < 768 ? "listMonth" : "dayGridMonth");
  }, []);

  const load = useCallback(() => {
    if (!range) return;
    api<{ events: VdCalEvent[] }>(`/api/vendiora/calendar?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`)
      .then((r) => setEvents(r.events))
      .catch((e) => toast.error((e as Error).message));
  }, [range]);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => (events ?? []).filter((e) => line === "tutti" || e.kind === "call" || e.line === line), [events, line]);
  const fcEvents: EventInput[] = useMemo(
    () => shown.map((e) => ({
      id: e.id, title: e.title, start: e.start, backgroundColor: e.color, borderColor: e.color, textColor: "#fff",
      startEditable: e.movable, durationEditable: false, classNames: e.done ? ["opacity-50"] : [], extendedProps: { ev: e },
    })),
    [shown],
  );

  function onDates(a: DatesSetArg) {
    const from = a.start.toISOString(), to = a.end.toISOString();
    setRange((r) => (r && r.from === from && r.to === to ? r : { from, to }));
  }

  async function onDrop(a: EventDropArg) {
    const ev = a.event.extendedProps.ev as VdCalEvent;
    if (ev.kind !== "lead" || !ev.leadId || !a.event.start) return a.revert();
    try {
      await api(`/api/leads/${ev.leadId}`, { method: "PATCH", json: { nextActionAt: a.event.start.toISOString() } });
      toast.success(`${ev.title}: contatto spostato`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
      a.revert();
    }
  }

  function onClick(a: EventClickArg) {
    a.jsEvent.preventDefault();
    router.push((a.event.extendedProps.ev as VdCalEvent).href);
  }

  function onDateClick(a: DateClickArg) {
    const d = new Date(a.date);
    d.setHours(10, 0, 0, 0);
    setDialog({ open: true, day: d });
  }

  const upcoming = shown.filter((e) => !e.done).length;

  return (
    <div className="space-y-5 pb-10">
      <PageHeader
        title="Calendario"
        description={events ? `${upcoming} ${upcoming === 1 ? "contatto o call" : "contatti e call"} in programma nel periodo mostrato. Clicca un impegno per aprire la scheda; trascina un contatto per spostarlo.` : "Quando richiamare i lead e le call con i clienti."}
        actions={<Button onClick={() => setDialog({ open: true, day: null })}><Plus /> Fissa un contatto</Button>}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(LINE_LABEL) as LineFilter[]).map((l) => (
          <button key={l} type="button" onClick={() => setLine(l)} className={cn("rounded-full border px-3 py-1 text-[12.5px] font-medium", line === l ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300" : "hover:bg-accent")}>
            {LINE_LABEL[l]}
          </button>
        ))}
        <span className="ml-auto hidden flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground lg:flex">
          {LEGEND.map(([c, t]) => <span key={t} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: c }} />{t}</span>)}
        </span>
      </div>

      <div className="min-w-0 overflow-hidden rounded-xl border bg-card p-2 shadow-card md:p-4">
        {!view ? <Skeleton className="h-96 rounded-lg" /> : (
          <FullCalendar
            ref={calRef}
            plugins={[dayGridPlugin, listPlugin, interactionPlugin]}
            initialView={view}
            headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,listMonth" }}
            buttonText={{ today: "Oggi", month: "Mese", list: "Elenco" }}
            locale={itLocale}
            firstDay={1}
            height="auto"
            eventDisplay="block"
            dayMaxEvents={4}
            fixedWeekCount={false}
            nowIndicator
            eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
            noEventsContent="Niente in programma in questo periodo."
            events={fcEvents}
            datesSet={onDates}
            eventClick={onClick}
            eventDrop={onDrop}
            dateClick={onDateClick}
            eventContent={renderEvent}
          />
        )}
      </div>

      <ContactDialog
        open={dialog.open}
        day={dialog.day}
        onClose={() => setDialog({ open: false, day: null })}
        onSaved={() => { setDialog({ open: false, day: null }); load(); }}
      />
    </div>
  );
}

function renderEvent(a: EventContentArg) {
  const ev = a.event.extendedProps.ev as VdCalEvent;
  const list = a.view.type.startsWith("list");
  return (
    <div className={cn("flex min-w-0 flex-col leading-tight", list ? "py-0.5" : "px-1 py-px")}>
      <span className={cn("text-[12px] font-semibold", list ? "whitespace-normal break-words" : "truncate")}>{!list && a.timeText ? `${a.timeText} ` : ""}{ev.title}</span>
      <span className={cn("text-[11px]", list ? "whitespace-normal break-words text-muted-foreground" : "truncate opacity-90")}>{ev.label}{ev.note && ev.kind === "lead" ? ` · ${ev.note}` : ""}</span>
    </div>
  );
}

/** Pick an open lead, a date and a note: it becomes the lead's «Prossimo contatto» (same field as on the lead card) */
function ContactDialog({ open, day, onClose, onSaved }: { open: boolean; day: Date | null; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Fissa un contatto</DialogTitle>
          <DialogDescription>Scegli il lead, il giorno e scrivi cosa ha detto (es. «vuole partire a gennaio con DFY 2k full»). Compare nel calendario e avvisa all&apos;ora giusta.</DialogDescription>
        </DialogHeader>
        {open && <ContactForm day={day} onClose={onClose} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}

function ContactForm({ day, onClose, onSaved }: { day: Date | null; onClose: () => void; onSaved: () => void }) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [q, setQ] = useState("");
  const [lead, setLead] = useState<Lead | null>(null);
  const [when, setWhen] = useState(() => toLocalInput(day ?? datePresets()[2].date));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<Lead[]>("/api/leads?status=nuovo,da_richiamare,appuntamento,proposta").then(setLeads).catch((e) => toast.error((e as Error).message));
  }, []);

  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    const digits = t.replace(/\D/g, "");
    return (leads ?? [])
      .filter((l) => !t || l.name.toLowerCase().includes(t) || (l.company ?? "").toLowerCase().includes(t) || (digits.length > 3 && (l.phone ?? "").replace(/\D/g, "").includes(digits)))
      .slice(0, 8);
  }, [leads, q]);

  function pick(l: Lead) {
    setLead(l);
    setNote(l.nextActionNote ?? "");
    if (l.nextActionAt && !day) setWhen(toLocalInput(new Date(l.nextActionAt)));
  }

  async function save() {
    const ms = Date.parse(when);
    if (!lead) return toast.error("Scegli prima il lead");
    if (Number.isNaN(ms)) return toast.error("Indica giorno e ora");
    setSaving(true);
    try {
      await api(`/api/leads/${lead.id}`, { method: "PATCH", json: { nextActionAt: new Date(ms).toISOString(), nextActionNote: note.trim() || null } });
      toast.success(`${lead.name}: contatto fissato`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
      setSaving(false);
    }
  }

  const fmt = new Intl.DateTimeFormat("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
  return (
    <div className="space-y-4">
      {lead ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{lead.name}</p>
            <p className="truncate text-xs text-muted-foreground">{LEAD_STATUS_CONFIG[lead.status].label}{lead.service ? ` · ${lead.service}` : ""}</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => { setLead(null); setNote(""); }}>Cambia</Button>
        </div>
      ) : (
        <Field label="Lead">
          <input className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca per nome, azienda o telefono…" autoFocus />
          <ul className="mt-1.5 max-h-52 divide-y overflow-y-auto rounded-lg border">
            {!leads ? <li className="p-3 text-sm text-muted-foreground">Carico i lead…</li> : matches.length === 0 ? <li className="p-3 text-sm text-muted-foreground">Nessun lead aperto trovato.</li> : matches.map((l) => (
              <li key={l.id}>
                <button type="button" onClick={() => pick(l)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent">
                  <span className="min-w-0 truncate text-sm font-medium">{l.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{LEAD_STATUS_CONFIG[l.status].label}</span>
                </button>
              </li>
            ))}
          </ul>
        </Field>
      )}

      {lead?.nextActionAt && (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          Aveva già un contatto fissato per {fmt.format(new Date(lead.nextActionAt))}{lead.nextActionNote ? ` («${lead.nextActionNote}»)` : ""}: il nuovo lo sostituisce.
        </p>
      )}

      <Field label="Quando">
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {datePresets().map((p) => (
            <button key={p.label} type="button" onClick={() => setWhen(toLocalInput(p.date))} className={cn("h-7 rounded-md border bg-card px-2 text-xs font-medium transition-colors hover:bg-muted", when === toLocalInput(p.date) && "border-primary text-primary")}>{p.label}</button>
          ))}
        </div>
        <input type="datetime-local" className={inputCls} value={when} onChange={(e) => setWhen(e.target.value)} />
      </Field>

      <Field label="Nota">
        <textarea className={textareaCls + " min-h-[80px]"} value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} placeholder="Es. Vuole partire a gennaio, DFY 2k full. Richiamare per il contratto." />
      </Field>

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Annulla</Button>
        <Button onClick={save} disabled={saving || !lead}>Fissa il contatto</Button>
      </div>
    </div>
  );
}
