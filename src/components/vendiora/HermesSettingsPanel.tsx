"use client";

import type { VendioraSettings } from "@/lib/vendiora/types";
import { Field, Panel, textareaCls } from "./ui";

/** Hermes, step 1: drafts of the replies to leads. On/off and the guide of what it may say (saved with the page) */
export function HermesSettingsPanel({ s, setS, hasKey }: { s: VendioraSettings; setS: (next: VendioraSettings) => void; hasKey: boolean }) {
  const h = s.playbook.hermes;
  const set = (p: Partial<typeof h>) => setS({ ...s, playbook: { ...s.playbook, hermes: { ...h, ...p } } });
  return (
    <Panel
      title="Hermes: bozze delle risposte"
      action={
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-4 accent-orange-500" checked={h.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          {h.enabled ? "Acceso" : "Spento"}
        </label>
      }
    >
      <div className="space-y-4">
        <p className="text-[13px] text-muted-foreground">
          Quando un lead risponde su WhatsApp e tocca a voi, dopo un minuto di silenzio Hermes prepara la risposta nella chat del lead, con il
          tasto «Usa». Non manda niente in automatico: la manda chi la usa, col tasto di sempre. Se il messaggio va gestito da una persona
          (lamentele, sconti, pagamenti, richieste di essere chiamati) lo segnala senza scrivere la bozza. Ad Anthropic arrivano solo il nome di
          battesimo, la chat, i pacchetti e questa guida: niente telefono, email o cognome.
        </p>
        {!hasKey && (
          <p className="text-[13px] font-medium text-amber-700 dark:text-amber-300">
            Sul server manca la chiave di Hermes (HERMES_ANTHROPIC_API_KEY): finché non c&apos;è, Hermes non scrive bozze anche se è acceso.
          </p>
        )}
        <Field label="Guida: cosa può dire Hermes" hint="L'offerta, le risposte alle domande che arrivano più spesso, cosa non promettere. Hermes usa solo questa guida, i pacchetti e gli orari liberi della call.">
          <textarea className={textareaCls} rows={14} value={h.guide} onChange={(e) => set({ guide: e.target.value })} />
        </Field>
      </div>
    </Panel>
  );
}
