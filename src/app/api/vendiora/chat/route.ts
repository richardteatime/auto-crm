import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { getLead, leadInScope } from "@/lib/db/leads";
import { getConversationByLead, listLeadChat } from "@/lib/vendiora/db";
import { freshDraft, openHermesDraft } from "@/lib/vendiora/hermes";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;
  const leadId = request.nextUrl.searchParams.get("leadId") || "";
  const lead = leadId ? await getLead(leadId) : null;
  if (!lead || !leadInScope(lead)) return NextResponse.json({ error: "Lead non trovato" }, { status: 404 });
  const [messages, conversation, draft] = await Promise.all([
    listLeadChat(lead),
    getConversationByLead(leadId),
    // Hermes' open draft for this card, if any: the chat must load even when the tasks can't be read
    openHermesDraft(leadId).catch(() => null),
  ]);
  return NextResponse.json({ messages, conversation, draft: freshDraft(draft, messages) });
}
