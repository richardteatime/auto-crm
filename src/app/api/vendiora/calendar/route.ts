import { NextRequest, NextResponse } from "next/server";
import { requireVendiora } from "@/lib/auth";
import { listLeads } from "@/lib/db/leads";
import { listCalls, listClients } from "@/lib/vendiora/db";
import { LEAD_STATUS_CONFIG, type LeadStatus } from "@/lib/leads/types";
import { fail } from "@/lib/vendiora/http";
import type { VdCalEvent } from "@/lib/vendiora/types";

export const dynamic = "force-dynamic";

const OPEN: LeadStatus[] = ["nuovo", "da_richiamare", "appuntamento", "proposta"];
const LABELS: Record<string, string> = {
  nuovo: "Da contattare",
  da_richiamare: "Da richiamare",
  appuntamento: "Appuntamento",
  proposta: "Proposta: sentire",
};

/**
 * Vendiora calendar: next contact of every open lead (the date set on the lead card, also when
 * Cal.com books a sales call) + the coaching calls of the clients. ?from=ISO&to=ISO (both optional).
 */
export async function GET(request: NextRequest) {
  const auth = await requireVendiora(request);
  if (auth.error) return auth.error;
  const sp = request.nextUrl.searchParams;
  const from = sp.get("from") ? Date.parse(sp.get("from")!) : -Infinity;
  const to = sp.get("to") ? Date.parse(sp.get("to")!) : Infinity;
  const inRange = (iso: string | null): iso is string => {
    if (!iso) return false;
    const t = Date.parse(iso);
    return Number.isFinite(t) && t >= from && t < to;
  };

  try {
    const [leads, calls, clients] = await Promise.all([listLeads({ statuses: OPEN }), listCalls(), listClients()]);
    const events: VdCalEvent[] = [];

    for (const l of leads) {
      if (!inRange(l.nextActionAt)) continue;
      events.push({
        id: `lead:${l.id}`,
        kind: "lead",
        title: l.name,
        start: l.nextActionAt,
        href: `/leads/${l.id}`,
        color: LEAD_STATUS_CONFIG[l.status].color,
        label: LABELS[l.status] ?? LEAD_STATUS_CONFIG[l.status].label,
        note: l.nextActionNote ?? l.service ?? null,
        line: l.line,
        movable: l.status !== "appuntamento",
        done: false,
        leadId: l.id,
      });
    }

    const live = new Map(clients.map((c) => [c.id, c]));
    for (const c of calls) {
      if (!live.has(c.clientId) || !inRange(c.scheduledAt)) continue;
      events.push({
        id: `call:${c.id}`,
        kind: "call",
        title: c.clientName,
        start: c.scheduledAt,
        href: `/vendiora/clienti/${c.clientId}`,
        color: "#f97316",
        label: `Call ${c.number}${c.title ? ` · ${c.title}` : ""}`,
        note: c.status === "saltata" ? "Saltata" : null,
        line: null,
        movable: false,
        done: c.status === "fatta",
      });
    }

    events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    return NextResponse.json({ events });
  } catch (e) {
    return fail(e);
  }
}
