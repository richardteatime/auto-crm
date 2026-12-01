import { NextRequest, NextResponse } from "next/server";
import { Query } from "node-appwrite";
import { users } from "@/lib/appwrite";
import { createResetToken, tooManyResetRequests } from "@/lib/password-reset";
import { sendMail, esc, APP_URL } from "@/lib/leads/notify";
import { canEnterCrm, isBlockedUser } from "@/lib/roles";

export const runtime = "nodejs";

// Same answer whether the email exists or not: nobody can probe who has an account
const OK = { success: true };

export async function POST(request: NextRequest) {
  let email = "";
  try {
    const body = await request.json();
    email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  } catch {
    return NextResponse.json({ success: false, error: "Richiesta non valida" }, { status: 400 });
  }
  if (!email || !email.includes("@") || email.length > 254) {
    return NextResponse.json({ success: false, error: "Inserisci un'email valida" }, { status: 400 });
  }
  if (tooManyResetRequests(email)) {
    return NextResponse.json({ success: false, error: "Troppe richieste. Riprova tra qualche minuto." }, { status: 429 });
  }

  try {
    const res = await users.list([Query.equal("email", email), Query.limit(1)]);
    const user = res.users[0];
    if (!user || !user.status || !canEnterCrm(user.labels) || isBlockedUser(user.$id)) return NextResponse.json(OK);

    const token = createResetToken(user.$id, user.passwordUpdate || "");
    const link = `${APP_URL}/reset-password?t=${encodeURIComponent(token)}`;
    const name = (user.name || "").split(" ")[0] || "ciao";
    const html = `<p>Ciao ${esc(name)},</p>
<p>hai chiesto di reimpostare la password del CRM SarconX.</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:10px 18px;background:#111;color:#fff;border-radius:8px;text-decoration:none">Scegli la nuova password</a></p>
<p>Il link vale 1 ora e si può usare una volta sola. Se non sei stato tu, ignora questa mail: la tua password resta quella di prima.</p>`;
    const text = `Ciao ${name},\n\nhai chiesto di reimpostare la password del CRM SarconX.\nScegli la nuova password da qui (vale 1 ora):\n${link}\n\nSe non sei stato tu, ignora questa mail.`;
    const sent = await sendMail([user.email], "Reimposta la password · CRM SarconX", html, text);
    if (!sent) throw new Error("smtp send failed");
  } catch (error: unknown) {
    console.error("[FORGOT PASSWORD ERROR]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: "Non riesco a mandare la mail adesso. Riprova tra poco." }, { status: 500 });
  }
  return NextResponse.json(OK);
}
