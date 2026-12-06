import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { notifyTeamWaStatus } from "@/lib/leads/notify";
import { waAlertText } from "@/lib/vendiora/wa-watch";

/** Test of the "WhatsApp disconnected" alert: email and notification only to the admin who asks, «PROVA» in the subject */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.error) return auth.error;
  if (!auth.user.email) return NextResponse.json({ success: false, error: "Il tuo account non ha un'email" }, { status: 400 });
  const t = waAlertText({ kind: "down", status: "reconnecting", reason: null, downForMs: 12 * 60_000 });
  const r = await notifyTeamWaStatus(
    {
      subject: `PROVA · ${t.subject}`,
      lines: ["Questa è solo una prova dell'avviso: in realtà WhatsApp funziona.", ...t.lines],
      push: { title: `PROVA · ${t.push.title}`, body: t.push.body },
    },
    { email: auth.user.email, userId: auth.user.id },
  );
  return NextResponse.json({ success: true, mailed: r.mailed > 0, pushed: r.pushed });
}
