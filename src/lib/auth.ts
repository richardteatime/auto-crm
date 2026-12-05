import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { roleFromLabels, canEnterCrm, isBlockedUser, vendioraEnabled, vendioraSalesCan, VENDIORA_LABEL, type Role } from "@/lib/roles";

const APPWRITE_ENDPOINT =
  process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT || "http://localhost:80/v1";
const APPWRITE_PROJECT_ID = process.env.APPWRITE_PROJECT_ID || "";
const APPWRITE_API_KEY = process.env.APPWRITE_API_KEY || "";

// Dedicated session secret — decoupled from the Appwrite API key so that
// rotating the API key does not invalidate all active user sessions.
const SESSION_SECRET = process.env.SESSION_SECRET || APPWRITE_API_KEY;

const SESSION_COOKIE = "appwrite-session";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

// ---------------------------------------------------------------------------
// Signed session token (HMAC-SHA256)
// Cookie format: userId.sessionId.hmac
// ---------------------------------------------------------------------------

function signToken(userId: string, sessionId: string): string {
  const payload = `${userId}.${sessionId}`;
  const hmac = createHmac("sha256", SESSION_SECRET)
    .update(payload)
    .digest("hex");
  return `${payload}.${hmac}`;
}

export function verifyToken(
  token: string
): { userId: string; sessionId: string } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [userId, sessionId, signature] = parts;
  const expected = createHmac("sha256", SESSION_SECRET)
    .update(`${userId}.${sessionId}`)
    .digest("hex");
  try {
    if (
      !timingSafeEqual(
        Buffer.from(signature, "hex"),
        Buffer.from(expected, "hex")
      )
    )
      return null;
  } catch {
    return null;
  }
  return { userId, sessionId };
}

// ---------------------------------------------------------------------------
// Cookie helpers
// ---------------------------------------------------------------------------

export function setSessionCookie(
  response: NextResponse,
  userId: string,
  sessionId: string
) {
  const token = signToken(userId, sessionId);
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_MAX_AGE,
  });
  return response;
}

export function clearSessionCookie(response: NextResponse) {
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export function getSessionToken(request: NextRequest): string | null {
  return request.cookies.get(SESSION_COOKIE)?.value ?? null;
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  labels: string[];
  role: Role;
};

/**
 * Get the current user from the signed session cookie.
 * Uses Admin API (API key) to fetch user details.
 */
export async function getCurrentUser(
  request: NextRequest
): Promise<AuthUser | null> {
  const raw = getSessionToken(request);
  if (!raw) return null;

  const parsed = verifyToken(raw);
  if (!parsed || isBlockedUser(parsed.userId)) return null;

  try {
    const baseUrl = APPWRITE_ENDPOINT.replace(/\/v1\/?$/, "");
    const res = await fetch(`${baseUrl}/v1/users/${parsed.userId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Appwrite-Project": APPWRITE_PROJECT_ID,
        "X-Appwrite-Key": APPWRITE_API_KEY,
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const labels: string[] = Array.isArray(data.labels) ? data.labels : [];
    if (!canEnterCrm(labels)) return null;
    return {
      id: data.$id,
      email: data.email,
      name: data.name,
      labels,
      role: roleFromLabels(labels),
    };
  } catch {
    return null;
  }
}

/**
 * Require authentication. Returns either the user or a 401 NextResponse.
 */
export async function requireAuth(
  request: NextRequest
): Promise<
  | { user: AuthUser; error?: never }
  | { user?: never; error: NextResponse }
> {
  const user = await getCurrentUser(request);
  if (user) return { user };

  return {
    error: NextResponse.json(
      { success: false, error: "Non autenticato" },
      { status: 401 }
    ),
  };
}

/**
 * Vendiora routes: founders, or a salesperson with the "vendiora" label for what
 * vendioraSalesCan allows (see lead work, never configuration). 401/403 otherwise.
 */
export async function requireVendiora(
  request: NextRequest
): Promise<
  | { user: AuthUser; error?: never }
  | { user?: never; error: NextResponse }
> {
  const auth = await requireAuth(request);
  if (auth.error) return auth;
  if (auth.user.role === "admin") return auth;
  const { pathname } = new URL(request.url);
  if (vendioraEnabled() && auth.user.labels.includes(VENDIORA_LABEL) && vendioraSalesCan(pathname, request.method)) return auth;
  return {
    error: NextResponse.json(
      { success: false, error: "Non hai i permessi per questa azione" },
      { status: 403 }
    ),
  };
}

/**
 * Require a full-access user (not a salesperson). Returns the user or a 401/403 response.
 */
export async function requireAdmin(
  request: NextRequest
): Promise<
  | { user: AuthUser; error?: never }
  | { user?: never; error: NextResponse }
> {
  const auth = await requireAuth(request);
  if (auth.error) return auth;
  if (auth.user.role !== "admin") {
    return {
      error: NextResponse.json(
        { success: false, error: "Non hai i permessi per questa azione" },
        { status: 403 }
      ),
    };
  }
  return auth;
}

/**
 * Check whether any users have been registered yet.
 */
export async function isFirstUser(): Promise<boolean> {
  try {
    const baseUrl = APPWRITE_ENDPOINT.replace(/\/v1\/?$/, "");
    const res = await fetch(`${baseUrl}/v1/users`, {
      headers: {
        "X-Appwrite-Project": APPWRITE_PROJECT_ID,
        "X-Appwrite-Key": APPWRITE_API_KEY,
      },
    });
    if (res.ok) {
      const data = await res.json();
      return data.total === 0;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Server-side login: create an email+password session via REST to verify
 * credentials, then return userId and sessionId for our signed cookie.
 */
export async function createSession(
  email: string,
  password: string
): Promise<{ userId: string; sessionId: string }> {
  const baseUrl = APPWRITE_ENDPOINT.replace(/\/v1\/?$/, "");
  const res = await fetch(`${baseUrl}/v1/account/sessions/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Appwrite-Project": APPWRITE_PROJECT_ID,
    },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text.slice(0, 500));
  }

  const data = await res.json();
  return {
    userId: data.userId,
    sessionId: data.$id,
  };
}

/**
 * Server-side logout: delete the session via Admin API.
 */
export async function deleteSession(
  userId: string,
  sessionId: string
): Promise<void> {
  const baseUrl = APPWRITE_ENDPOINT.replace(/\/v1\/?$/, "");
  await fetch(`${baseUrl}/v1/users/${userId}/sessions/${sessionId}`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      "X-Appwrite-Project": APPWRITE_PROJECT_ID,
      "X-Appwrite-Key": APPWRITE_API_KEY,
    },
  });
}
