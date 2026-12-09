// Expiry of an offer chosen by hand: the chosen day lasts until the end of that day in Rome (23:59:59), so
// «valida fino al 13 dicembre» stays open all Sunday and expires at midnight. Pure functions: the API uses them to
// check the day, the offer form to propose a date and bound the date picker.
const TZ = "Europe/Rome";
const DAY = 86_400_000;
/** Farthest expiry that can be chosen, in days from today (same cap as validDays in the API) */
export const MAX_OFFER_DAYS = 90;

function romeParts(ms: number): Record<string, string> {
  const p: Record<string, string> = {};
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}

/** The day in Rome at that instant, as YYYY-MM-DD (the value of an <input type="date">) */
export function romeYmd(ms: number): string {
  const p = romeParts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

/** End of day ymd (YYYY-MM-DD) in Rome as an ISO instant: 23:59:59.999 with the right offset, winter or summer time */
export function romeEndOfDay(ymd: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const noon = new Date(Date.UTC(y, mo, d, 12));
  if (noon.getUTCFullYear() !== y || noon.getUTCMonth() !== mo || noon.getUTCDate() !== d) return null; // e.g. 2026-02-30
  const guess = Date.UTC(y, mo, d, 23, 59, 59, 999);
  const p = romeParts(guess);
  // How far Rome is ahead of UTC at that moment: 1 h in winter, 2 h in summer
  const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second, 999) - guess;
  return new Date(guess - offset).toISOString();
}

export type OfferExpiry = { iso: string } | { error: string };

/**
 * Expiry of a new offer. With a day chosen in the form (YYYY-MM-DD, from today to MAX_OFFER_DAYS ahead, Rome days)
 * the offer lasts until the end of that day; without one, `days` days from now as before.
 */
export function offerValidUntil(day: unknown, days: number, nowMs: number): OfferExpiry {
  if (day === undefined || day === null || day === "") return { iso: new Date(nowMs + days * DAY).toISOString() };
  const ymd = typeof day === "string" ? day.trim() : "";
  const iso = romeEndOfDay(ymd);
  if (!iso) return { error: "Data di scadenza non valida" };
  if (ymd < romeYmd(nowMs)) return { error: "La data di scadenza è già passata: scegline una da oggi in poi" };
  if (ymd > romeYmd(nowMs + MAX_OFFER_DAYS * DAY)) return { error: `La scadenza può essere al massimo tra ${MAX_OFFER_DAYS} giorni` };
  return { iso };
}
