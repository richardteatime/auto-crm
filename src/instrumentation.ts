// Background checks.
// - Lead checks (escalation of uncalled leads, due call-back reminders): only where
//   LEAD_CRON_ENABLED=1, i.e. the SarconX production instance. The preview shares
//   the same database and must not send duplicate alerts; separate CRMs share the
//   leads too, so they keep it off.
// - Quote expiry alerts (3 days before + expiry day, unpaid quotes): where
//   LEAD_CRON_ENABLED=1 or QUOTE_CRON_ENABLED=1. Each CRM instance with its own
//   database (e.g. CRM Matteo) sets QUOTE_CRON_ENABLED=1; the preview sets neither.
// - Vendiora automatic WhatsApp (call reminders, offer follow-ups/expiry, end of coaching, lead follow-ups +48/+72 h):
//   only with LEAD_CRON_ENABLED=1 in the SarconX CRM (vendioraAutomationsHere), so one instance sends them.
//   The same round checks that the WhatsApp number is connected and alerts the team if not (wa-watch.ts).

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as unknown as { __leadChecks?: NodeJS.Timeout; __quoteChecks?: NodeJS.Timeout; __vdChecks?: NodeJS.Timeout };

  if (process.env.LEAD_CRON_ENABLED === "1" && !g.__leadChecks) {
    const everyMs = Math.max(60_000, Number(process.env.LEAD_CHECK_INTERVAL_MS || 120_000));
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const { runLeadChecks } = await import("@/lib/leads/notify");
        const r = await runLeadChecks();
        if (r.escalated || r.reminded) console.log(`[lead checks] escalated=${r.escalated} reminded=${r.reminded}`);
      } catch (e) {
        console.error("[lead checks]", e instanceof Error ? e.message : e);
      } finally {
        running = false;
      }
    };
    g.__leadChecks = setInterval(tick, everyMs);
    setTimeout(tick, 15_000);
  }

  const quotesOn = process.env.QUOTE_CRON_ENABLED === "1" || process.env.LEAD_CRON_ENABLED === "1";
  if (quotesOn && process.env.QUOTE_CRON_ENABLED !== "0" && !g.__quoteChecks) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const { runQuoteExpiryChecks } = await import("@/lib/quotes/expiry-alerts");
        const r = await runQuoteExpiryChecks();
        if (r.pre || r.due) console.log(`[quote checks] pre=${r.pre} due=${r.due}`);
      } catch (e) {
        console.error("[quote checks]", e instanceof Error ? e.message : e);
      } finally {
        running = false;
      }
    };
    g.__quoteChecks = setInterval(tick, 30 * 60_000);
    setTimeout(tick, 60_000);
  }

  if (process.env.LEAD_CRON_ENABLED === "1" && process.env.VENDIORA_CRON_ENABLED !== "0" && !g.__vdChecks) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const { vendioraAutomationsHere } = await import("@/lib/roles");
        if (!vendioraAutomationsHere()) return; // never in a separate instance, even with LEAD_CRON_ENABLED=1 there
        // WhatsApp still connected? The team is alerted when it stays down (see wa-watch.ts)
        const { runWaWatch } = await import("@/lib/vendiora/wa-watch");
        await runWaWatch().catch((e) => console.error("[wa watch]", e instanceof Error ? e.message : e));
        // First contacts that were held back (see wa-guard.ts) go out here, never at night
        const { runFirstContactQueue } = await import("@/lib/vendiora/wa-guard");
        const q = await runFirstContactQueue().catch((e) => { console.error("[vendiora wa queue]", e instanceof Error ? e.message : e); return null; });
        if (q?.sent) console.log(`[vendiora wa queue] sent=${q.sent} waiting=${q.waiting}`);
        const { getSettings } = await import("@/lib/vendiora/db");
        if ((await getSettings()).playbook.enabled) {
          // Playbook on: it replaces the simple automations (same moments, more steps)
          const { runPlaybook } = await import("@/lib/vendiora/engine");
          const r = await runPlaybook();
          if (Object.keys(r).length) console.log(`[vendiora playbook] ${JSON.stringify(r)}`);
        } else {
          const { runVendioraAutomations } = await import("@/lib/vendiora/automations");
          const r = await runVendioraAutomations().catch((e) => { console.error("[vendiora auto]", e instanceof Error ? e.message : e); return null; });
          if (r && (r.reminders || r.followups || r.expired || r.coachingEnd)) console.log(`[vendiora auto] ${JSON.stringify(r)}`);
          // Lead follow-ups of the partner's plan (+48 h, +72 h): off until switched on in Vendiora settings (see followups.ts)
          const { runLeadFollowups } = await import("@/lib/vendiora/followups");
          const f = await runLeadFollowups().catch((e) => { console.error("[vendiora follow-up]", e instanceof Error ? e.message : e); return null; });
          if (f?.tried) console.log(`[vendiora follow-up] ${JSON.stringify(f)}`);
        }
      } catch (e) {
        console.error("[vendiora auto]", e instanceof Error ? e.message : e);
      } finally {
        running = false;
      }
    };
    g.__vdChecks = setInterval(tick, Math.max(60_000, Number(process.env.VENDIORA_CHECK_INTERVAL_MS || 2 * 60_000)));
    setTimeout(tick, 90_000);
  }
}
