// Roles come from Appwrite user labels. No label = full access (founders);
// label "commerciale" = salesperson, who only sees the Lead section.
// Shared by the proxy (server) and the UI (client): keep it free of server imports.

export const SALES_LABEL = "commerciale";

export type Role = "admin" | "commerciale";

export function roleFromLabels(labels: readonly string[] | null | undefined): Role {
  // Separate CRM instance (server only): whoever is let in has full access there
  if (typeof process !== "undefined" && process.env.CRM_ACCESS_LABEL) return "admin";
  return labels?.includes(SALES_LABEL) ? "commerciale" : "admin";
}

/**
 * Separate CRM instance (CRM_ACCESS_LABEL set, server only): only users carrying
 * that Appwrite label may enter. The SarconX CRM lets every account in.
 */
export function canEnterCrm(labels: readonly string[] | null | undefined): boolean {
  const access = typeof process !== "undefined" ? (process.env.CRM_ACCESS_LABEL || "").trim() : "";
  return !access || !!labels?.includes(access);
}

/**
 * Accounts shut out of this CRM (comma list of Appwrite user ids in CRM_BLOCKED_USERS).
 * Used to keep someone who has their own CRM instance out of the SarconX one.
 */
export function isBlockedUser(userId: string | null | undefined): boolean {
  if (!userId || typeof process === "undefined") return false;
  return (process.env.CRM_BLOCKED_USERS || "").split(",").map((s) => s.trim()).filter(Boolean).includes(userId);
}

/**
 * Vendiora (the sub-CRM for the infobusiness): on in the SarconX CRM unless VENDIORA_ENABLED=0. A separate instance
 * (e.g. CRM Matteo) shows it only with VENDIORA_ENABLED=1: the same Vendiora data (it lives in the shared leads
 * database), worked by hand there, while the automatic part stays in the SarconX CRM (vendioraAutomationsHere). Server only.
 */
export function vendioraEnabled(): boolean {
  if (typeof process === "undefined") return false;
  const flag = (process.env.VENDIORA_ENABLED || "").trim();
  if ((process.env.CRM_ACCESS_LABEL || "").trim()) return flag === "1";
  return flag !== "0";
}

/**
 * Where Vendiora acts by itself: the WhatsApp to a lead that has just arrived, the queue, the playbook and the reminders,
 * the webhooks of Cal.com, Fathom and the WhatsApp gateway. Only in the SarconX CRM: a separate instance shares the same
 * leads and data, so doing it there as well would contact the same lead twice. Server only.
 */
export function vendioraAutomationsHere(): boolean {
  return vendioraEnabled() && !(process.env.CRM_ACCESS_LABEL || "").trim();
}

/** Everything a salesperson may open: the Lead section, own settings (password, notifications), auth */
const SALES_ALLOWED = [
  "/leads", "/settings", "/api/leads", "/api/push", "/api/auth", "/api/health",
];
// Vendiora for a salesperson: only with the "vendiora" label (vendioraSalesCan below)

export function salesCanAccess(pathname: string): boolean {
  return SALES_ALLOWED.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

// ---------------------------------------------------------------------------
// Vendiora for a salesperson: Appwrite label "vendiora" on a "commerciale" account.
// They see all of Vendiora and work the leads (calls, tasks, offers, WhatsApp),
// but never touch its configuration (settings, playbook, packages, WhatsApp link)
// nor the sold clients (contracts, Paperclip).
// ---------------------------------------------------------------------------
export const VENDIORA_LABEL = "vendiora";

export function hasVendioraAccess(role: Role, labels: readonly string[] | null | undefined): boolean {
  return role === "admin" || !!labels?.includes(VENDIORA_LABEL);
}

const under = (pathname: string, p: string) => pathname === p || pathname.startsWith(p + "/");

const VD_SALES_DENIED = ["/vendiora/impostazioni", "/vendiora/pacchetti", "/api/vendiora/settings"];
const VD_SALES_WRITES: Array<[string, string[]]> = [
  ["/api/vendiora/calls", ["POST", "PUT"]],
  ["/api/vendiora/tasks", ["POST", "PUT"]],
  ["/api/vendiora/offers", ["POST", "PUT"]],
  ["/api/vendiora/leads", ["POST", "PUT"]],
  ["/api/vendiora/wa/send", ["POST"]],
  ["/api/vendiora/wa/bot", ["POST"]],
];

/** What a salesperson with the "vendiora" label may open or do inside Vendiora */
export function vendioraSalesCan(pathname: string, method = "GET"): boolean {
  if (VD_SALES_DENIED.some((p) => under(pathname, p))) return false;
  if (under(pathname, "/vendiora")) return true;
  if (!under(pathname, "/api/vendiora")) return false;
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return true;
  return VD_SALES_WRITES.some(([p, ms]) => under(pathname, p) && ms.includes(m));
}

/** Where a salesperson lands */
export const SALES_HOME = "/leads";
