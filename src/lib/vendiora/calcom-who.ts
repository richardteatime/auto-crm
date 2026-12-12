// Who cancelled a Cal.com booking, read from the webhook payload.
// Cal.com sends `cancelledBy` (an email) only sometimes: a cancel made from the Cal.com account sends the
// organizer's email, but a booking page opened from a link without logging in often sends nothing.
// So "unknown" is common, and it must never be shown to the team as "the lead cancelled".
// Pure: no imports, tested by scripts/test-calcom-chi-annulla.ts.

export type CancelWho = "ospite" | "account" | "calendario" | "altro" | "sconosciuto";

export interface CancelFacts {
  trigger: string;
  cancelledBy: string | null;
  organizerEmail: string | null;
  attendees: { email: string | null }[];
  cancelReason: string | null;
  requestReschedule: boolean;
}

/** Reason Cal.com writes when a booking is cancelled because its event was deleted from the organizer's calendar */
export const CALENDAR_SYNC_REASON = "Cancelled on user's calendar";

const norm = (v: string | null | undefined) => v?.trim().toLowerCase() || null;

/** `label` reads after "Call annullata …" in brackets, e.g. "Call annullata (non si sa da chi)" */
export function cancelWho(f: CancelFacts): { who: CancelWho; label: string } {
  const by = norm(f.cancelledBy);
  if (f.trigger === "BOOKING_REJECTED") return { who: "account", label: "rifiutata dal nostro account Cal.com" };
  if (f.cancelReason?.trim() === CALENDAR_SYNC_REASON) return { who: "calendario", label: "evento cancellato dal calendario Google" };
  if (f.requestReschedule) return { who: "account", label: "chiesto da noi di spostarla" };
  if (!by) return { who: "sconosciuto", label: "non si sa da chi" };
  if (f.attendees.some((a) => norm(a.email) === by)) return { who: "ospite", label: "da chi aveva prenotato" };
  if (norm(f.organizerEmail) === by) return { who: "account", label: "dal nostro account Cal.com" };
  // cancelledBy can come from a public link's query string: keep it short in titles and notes
  return { who: "altro", label: `da ${by.slice(0, 120)}` };
}

/** Push/notification body when Cal.com gives no reason */
export function cancelHint(who: CancelWho): string {
  return who === "sconosciuto"
    ? "Cal.com non dice chi l'ha annullata: non è detto che l'abbia fatto il lead. Da richiamare per riprenotare."
    : "Da richiamare per riprenotare.";
}
