// Alert when the VendiOra WhatsApp number stays disconnected.
// On 06/12 the connection dropped at 01:12 and nobody noticed for 12 hours.
// Runs every 2 minutes, only in the SarconX CRM (instrumentation.ts, VendiOra automations round):
// - down for more than 10 minutes → email + phone notification to the team
//   (brief drops reconnect by themselves within seconds: 4 of them on 04-05/12);
// - still down → a reminder every 3 hours;
// - connected again after an alert → "connected again" email + notification.
// The state lives in the process memory: after a CRM restart the count starts over (at most one extra alert).
import type { WaStatus } from "@/lib/vendiora/wa";

export type WaState = WaStatus["status"];

export interface WaWatchState {
  downSince: number | null;
  alertedAt: number | null;
}

export type WaWatchEvent =
  | { kind: "down" | "still_down"; status: WaState; reason: string | null; downForMs: number }
  | { kind: "up"; downForMs: number };

export const WA_WATCH_GRACE_MS = 10 * 60_000;
export const WA_WATCH_REPEAT_MS = 3 * 3_600_000;

export const initialWaWatch = (): WaWatchState => ({ downSince: null, alertedAt: null });

/** Pure: from the previous state and the status read at `now`, the next state and the alert to send (null = none) */
export function stepWaWatch(
  prev: WaWatchState,
  read: Pick<WaStatus, "status" | "reason">,
  now: number,
  opts: { graceMs?: number; repeatMs?: number } = {},
): { state: WaWatchState; event: WaWatchEvent | null } {
  const graceMs = opts.graceMs ?? WA_WATCH_GRACE_MS;
  const repeatMs = opts.repeatMs ?? WA_WATCH_REPEAT_MS;
  // Not configured = WhatsApp deliberately not set up in this CRM: nothing to watch
  if (read.status === "not_configured") return { state: initialWaWatch(), event: null };
  if (read.status === "connected") {
    const event: WaWatchEvent | null =
      prev.alertedAt !== null && prev.downSince !== null ? { kind: "up", downForMs: now - prev.downSince } : null;
    return { state: initialWaWatch(), event };
  }
  const downSince = prev.downSince ?? now;
  const downForMs = now - downSince;
  const reason = read.reason?.trim() || null;
  if (prev.alertedAt === null) {
    if (downForMs < graceMs) return { state: { downSince, alertedAt: null }, event: null };
    return { state: { downSince, alertedAt: now }, event: { kind: "down", status: read.status, reason, downForMs } };
  }
  if (now - prev.alertedAt >= repeatMs) {
    return { state: { downSince, alertedAt: now }, event: { kind: "still_down", status: read.status, reason, downForMs } };
  }
  return { state: { downSince, alertedAt: prev.alertedAt }, event: null };
}

const LABELS: Partial<Record<WaState, string>> = {
  disconnected: "scollegato",
  connecting: "sta provando a ricollegarsi",
  reconnecting: "sta provando a ricollegarsi",
  qr: "aspetta che qualcuno scansioni il QR",
  logged_out: "sessione chiusa, serve di nuovo il QR",
  unreachable: "il servizio WhatsApp non risponde",
};
export const waStateLabel = (s: WaState): string => LABELS[s] ?? s;

/** «12 min», «1 h», «3 h 5 min» */
export function durationIt(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

export interface WaAlertText {
  subject: string;
  lines: string[];
  push: { title: string; body: string };
}

/** Pure: texts of the email and of the phone notification */
export function waAlertText(e: WaWatchEvent): WaAlertText {
  const d = durationIt(e.downForMs);
  if (e.kind === "up") {
    return {
      subject: "WhatsApp VendiOra di nuovo collegato",
      lines: [`Il numero WhatsApp di VendiOra è di nuovo collegato. Era scollegato da ${d}.`],
      push: { title: "WhatsApp VendiOra di nuovo collegato", body: `Era scollegato da ${d}.` },
    };
  }
  const state = waStateLabel(e.status);
  const why = e.reason ? ` Motivo indicato: ${e.reason.slice(0, 200)}` : "";
  const again = e.kind === "still_down";
  return {
    subject: again ? `WhatsApp VendiOra ancora scollegato (da ${d})` : `WhatsApp VendiOra scollegato da ${d}`,
    lines: [
      `Il numero WhatsApp di VendiOra non è collegato da ${d}: ${state}.${why}`,
      "Finché non torna, i lead nuovi non ricevono il benvenuto, i messaggi dal CRM non partono e le risposte dei lead non arrivano nel CRM.",
      "Cosa fare: apri WhatsApp nel CRM. Se chiede il QR, va scansionato dal telefono del numero VendiOra.",
    ],
    push: {
      title: again ? "WhatsApp VendiOra ancora scollegato" : "WhatsApp VendiOra scollegato",
      body: `Non collegato da ${d}: ${state}. Tocca per aprire.`,
    },
  };
}

/** Periodic check (SarconX CRM only): reads the gateway, keeps the state in the process, alerts the team */
export async function runWaWatch(now = Date.now()): Promise<WaWatchEvent | null> {
  const g = globalThis as unknown as { __waWatch?: WaWatchState };
  const { waStatus } = await import("@/lib/vendiora/wa");
  const read = await waStatus();
  const { state, event } = stepWaWatch(g.__waWatch ?? initialWaWatch(), read, now);
  g.__waWatch = state;
  if (event) {
    const { notifyTeamWaStatus } = await import("@/lib/leads/notify");
    const r = await notifyTeamWaStatus(waAlertText(event));
    const what = event.kind === "up" ? "connected" : event.status;
    console.log(`[wa watch] ${event.kind} (${what}) da ${durationIt(event.downForMs)} · email ${r.mailed}/${r.groups} · notifiche ${r.pushed}`);
  }
  return event;
}
