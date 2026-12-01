import { NextRequest, NextResponse } from "next/server";
import { users } from "@/lib/appwrite";
import { parseResetToken, verifyResetToken } from "@/lib/password-reset";

export const runtime = "nodejs";

const MIN_LENGTH = 8;
const MAX_LENGTH = 256;
const EXPIRED = "Il link è scaduto o è già stato usato. Chiedine uno nuovo.";

function fail(error: string, status: number, field?: "newPassword") {
  return NextResponse.json({ success: false, error, field }, { status });
}

export async function POST(request: NextRequest) {
  let body: { token?: unknown; newPassword?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail("Richiesta non valida", 400);
  }
  const token = typeof body.token === "string" ? body.token : "";
  const { newPassword } = body;
  if (typeof newPassword !== "string" || newPassword.length < MIN_LENGTH) {
    return fail(`La nuova password deve avere almeno ${MIN_LENGTH} caratteri`, 400, "newPassword");
  }
  if (newPassword.length > MAX_LENGTH) {
    return fail(`La nuova password può avere al massimo ${MAX_LENGTH} caratteri`, 400, "newPassword");
  }

  const parsed = parseResetToken(token);
  if (!parsed) return fail(EXPIRED, 400);
  let user;
  try {
    user = await users.get(parsed.userId);
  } catch {
    return fail(EXPIRED, 400);
  }
  if (!user.status || verifyResetToken(token, user.passwordUpdate || "") !== user.$id) return fail(EXPIRED, 400);

  try {
    await users.updatePassword(user.$id, newPassword);
    // Logs out every device: whoever had the old password is out
    await users.deleteSessions(user.$id).catch(() => undefined);
    return NextResponse.json({ success: true, email: user.email });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    const type = (error as { type?: string }).type ?? "";
    if (type === "password_recently_used") return fail("Hai usato questa password di recente: scegline un'altra", 400, "newPassword");
    if (type === "password_personal_data") return fail("La password non può contenere il tuo nome, l'email o il telefono", 400, "newPassword");
    if (message.includes("commonly used")) return fail("Questa password è troppo comune: scegline un'altra", 400, "newPassword");
    console.error("[PASSWORD RESET ERROR]", message);
    return fail("Non è stato possibile cambiare la password. Riprova.", 500);
  }
}
