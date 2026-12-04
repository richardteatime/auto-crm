// Client for the WhatsApp gateway (wa-gateway/ in this repo, its own Coolify app).
const URL_ = (process.env.WA_GATEWAY_URL || "").replace(/\/$/, "");
const SECRET = process.env.WA_GATEWAY_SECRET || "";

export function waConfigured(): boolean {
  return !!(URL_ && SECRET);
}

export interface WaStatus {
  status: "disconnected" | "connecting" | "reconnecting" | "qr" | "connected" | "logged_out" | "not_configured" | "unreachable";
  reason: string | null;
  phone: string | null;
  qr: string | null;
}

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`${URL_}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-WA-Secret": SECRET, ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(25_000),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

export async function waStatus(): Promise<WaStatus> {
  if (!waConfigured()) return { status: "not_configured", reason: null, phone: null, qr: null };
  try {
    return (await call<WaStatus>("/status")).data;
  } catch {
    return { status: "unreachable", reason: "Il servizio WhatsApp non risponde", phone: null, qr: null };
  }
}

export async function waAction(action: "connect" | "logout"): Promise<WaStatus> {
  if (!waConfigured()) return { status: "not_configured", reason: null, phone: null, qr: null };
  return (await call<WaStatus>(`/${action}`, { method: "POST" })).data;
}

export class WaSendError extends Error {
  constructor(message: string, public code: number, public fromProxy = false) { super(message); }
}

/** The gateway always says why it refused in `error`: a failed answer without it comes from the proxy in front of it */
const sendFailure = (status: number, error?: string) => new WaSendError(error || `Invio fallito (${status})`, status, !error);

/** The gateway refused before sending anything because the number is not connected (409): safe to try again later */
export const isWaOffline = (e: unknown): boolean => e instanceof WaSendError && e.code === 409;

type NetError = { code?: string; syscall?: string; errors?: NetError[] };

/** The connection to the gateway never opened. Node's fetch puts the reason in `cause`, one per address in `cause.errors` */
function neverConnected(e: unknown): boolean {
  const cause = e instanceof Error ? (e.cause as NetError | undefined) : undefined;
  if (!cause) return false;
  return (cause.errors?.length ? cause.errors : [cause]).every(
    (c) => c.syscall === "connect" || c.syscall === "getaddrinfo" || c.code === "UND_ERR_CONNECT_TIMEOUT",
  );
}

/**
 * True only when it is certain that nothing was sent, so trying again cannot send it twice: the number is not
 * connected (409), the proxy had no gateway to pass the request to (its own 503 or 404), or the connection never
 * opened. Everything else is final: after a timeout or a dropped connection the message may have left, and the
 * gateway's own 503 (number check failed) can repeat while the number looks connected, so the queue would loop on it.
 */
export function isWaUnsent(e: unknown): boolean {
  if (isWaOffline(e)) return true;
  if (e instanceof WaSendError) return e.fromProxy && (e.code === 503 || e.code === 404);
  return neverConnected(e);
}

export async function waSend(phoneE164: string, text: string): Promise<{ chatId: string; lid: string | null; id: string | null }> {
  if (!waConfigured()) throw new WaSendError("WhatsApp non è configurato", 503);
  const r = await call<{ ok?: boolean; chatId?: string; lid?: string | null; id?: string | null; error?: string }>("/send", {
    method: "POST",
    body: JSON.stringify({ phone: phoneE164, text }),
  });
  if (r.status !== 200 || !r.data.ok) throw sendFailure(r.status, r.data.error);
  return { chatId: r.data.chatId!, lid: r.data.lid ?? null, id: r.data.id ?? null };
}

/** Sends a document (e.g. the PDF guide) with an optional caption. Needs the gateway's POST /send-document. */
export async function waSendDocument(
  phoneE164: string,
  doc: { data: Buffer; fileName: string; mimetype?: string; caption?: string },
): Promise<{ chatId: string; lid: string | null; id: string | null }> {
  if (!waConfigured()) throw new WaSendError("WhatsApp non è configurato", 503);
  const r = await call<{ ok?: boolean; chatId?: string; lid?: string | null; id?: string | null; error?: string }>("/send-document", {
    method: "POST",
    body: JSON.stringify({
      phone: phoneE164,
      base64: doc.data.toString("base64"),
      fileName: doc.fileName,
      mimetype: doc.mimetype ?? "application/pdf",
      caption: doc.caption ?? "",
    }),
  });
  if (r.status !== 200 || !r.data.ok) throw sendFailure(r.status, r.data.error);
  return { chatId: r.data.chatId!, lid: r.data.lid ?? null, id: r.data.id ?? null };
}

export function waInboundAuthorized(header: string | null): boolean {
  if (!SECRET || !header || header.length !== SECRET.length) return false;
  let diff = 0;
  for (let i = 0; i < SECRET.length; i++) diff |= SECRET.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}
