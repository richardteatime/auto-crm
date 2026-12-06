import type { Metadata } from "next";
import { listEventsForLeads, listLeads } from "@/lib/db/leads";
import { getServerUser } from "@/lib/auth-server";
import { firstNameOf } from "@/lib/names";
import { vendioraEnabled } from "@/lib/roles";
import { isVendioraCampaignLead } from "@/lib/vendiora/contact-plan";
import { planKpis } from "@/lib/vendiora/plan-kpis";
import { LeadsWorkspace } from "@/components/leads/LeadsWorkspace";
import { PlanKpisCard } from "@/components/vendiora/PlanKpisCard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Lead" };

export default async function LeadsPage() {
  const [leads, user] = await Promise.all([listLeads(), getServerUser()]);
  const now = new Date();
  // VendiOra CRM: the numbers of the partner's plan for the Meta campaign (one events query for all its leads)
  const campaign = vendioraEnabled() ? leads.filter(isVendioraCampaignLead) : [];
  const events = campaign.length ? await listEventsForLeads(campaign.map((l) => l.id)).catch(() => null) : null;
  const plan = events ? <PlanKpisCard k={planKpis(campaign, events, now.getTime())} /> : null;
  return <LeadsWorkspace leads={leads} nowMs={now.getTime()} userFirstName={user ? firstNameOf(user.name) : null} extra={plan} />;
}
