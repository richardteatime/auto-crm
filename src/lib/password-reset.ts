// «Password dimenticata»: link firmato, valido 1 ora, che smette di funzionare
// appena la password cambia (la firma include la data dell'ultimo cambio password).
// Nessun dato salvato: basta il segreto delle sessioni. Server only.
import { createHmac, timingSafeEqual } from "node:crypto";

export const RESET_TTL_MS = 60 * 60 * 1000;

function secret(): string {
  return process.env.SESSION_SECRET || process.env.APPWRITE_API_KEY || "";
}

function sign(userId: string, exp: number, passwordUpdate: string): string {
  return createHmac("sha256", secret()).update(`reset.${userId}.${exp}.${passwordUpdate}`).digest("hex");
}

export function createResetToken(userId: string, passwordUpdate: string, now = Date.now()): string {
  const exp = now + RESET_TTL_MS;
  return `${userId}.${exp}.${sign(userId, exp, passwordUpdate)}`;
}

/** Splits the token without trusting it: the caller must still call verifyResetToken. */
export function parseResetToken(token: string): { userId: string; exp: number; sig: string } | null {
  const parts = (token || "").split(".");
  if (parts.length !== 3) return null;
  const [userId, expRaw, sig] = parts;
  const exp = Number(expRaw);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId) || !Number.isFinite(exp) || !/^[0-9a-f]{64}$/.test(sig)) return null;
  return { userId, exp, sig };
}

export function verifyResetToken(token: string, passwordUpdate: string, now = Date.now()): string | null {
  const p = parseResetToken(token);
  if (!p || !secret() || p.exp < now) return null;
  const expected = Buffer.from(sign(p.userId, p.exp, passwordUpdate), "hex");
  const got = Buffer.from(p.sig, "hex");
  return expected.length === got.length && timingSafeEqual(expected, got) ? p.userId : null;
}

// Max 3 requests per email every 15 minutes (per server process)
const hits = new Map<string, number[]>();
export function tooManyResetRequests(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 3) return true;
  recent.push(now);
  hits.set(key, recent);
  return false;
}
