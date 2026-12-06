import webpush from "web-push";
import nodemailer from "nodemailer";
import { users } from "@/lib/appwrite";
import { Query } from "@/lib/query17";
import {
  listLeads,
  listPushSubscriptions,
  deletePushSubscriptionById,
  updateLead,
} from "@/lib/db/leads";
import { LEAD_STATUS_CONFIG, LEAD_SOURCE_LABELS, LEAD_LINE_LABELS, isLeadLine, type Lead } from "@/lib/leads/types";
import { roleFromLabels } from "@/lib/roles";
import { TIME_ZONE } from "@/lib/dates";

// New-lead alerts: web push on the devices where someone turned notifications on,
// plus an email backup. A periodic check escalates leads nobody called and
// reminds the salesperson of due call-backs.

export const APP_URL = (process.env.APP_URL || "https://crm.app.easlydev.online").replace(/\/$/, "");

// ---------------------------------------------------------------------------
// Web push
// ---------------------------------------------------------------------------

let vapidReady = false;
function initVapid(): boolean {
  if (vapidReady) return true;
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:info@sarconx.com", pub, priv);
  vapidReady = true;
  return true;
}

export function pushConfigured(): boolean {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

/** Sends to the given users' devices (all devices when userIds is undefined). Returns delivered count. */
export async function sendPush(payload: PushPayload, userIds?: string[]): Promise<number> {
  if (!initVapid()) return 0;
  if (userIds && userIds.length === 0) return 0;
  const subs = await listPushSubscriptions(userIds);
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 6, urgency: "high" }
        );
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        // The browser dropped the subscription: forget it
        if (code === 404 || code === 410) await deletePushSubscriptionById(s.id);
        else console.error("[push]", code, (e as Error).message);
      }
    })
  );
  return sent;
}

// ---------------------------------------------------------------------------
// Email (SMTP of sarconx.com)
// ---------------------------------------------------------------------------

function mailer() {
  const pass = process.env.SMTP_PASS;
  if (!pass) return null;
  const port = Number(process.env.SMTP_PORT || 465);
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || "mail.sarconx.com",
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER || "noreply@sarconx.com", pass },
  });
}

const emailList = (v: string | undefined) =>
  (v || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.includes("@"));

export async function sendMail(to: string[], subject: string, html: string, text: string, fromName = "SarconX CRM", replyTo?: string) {
  const t = mailer();
  if (!t || to.length === 0) return false;
  try {
    await t.sendMail({
      from: `${fromName} <${process.env.SMTP_FROM || process.env.SMTP_USER || "noreply@sarconx.com"}>`,
      ...(replyTo ? { replyTo } : {}),
      to: to.join(", "),
      subject,
      html,
      text,
    });
    return true;
  } catch (e) {
    console.error("[mail]", (e as Error).message);
    return false;
  }
}

// VendiOra's own mailbox (VENDIORA_SMTP_*). Its leads and clients never get mail from the
// SarconX mailbox: without these variables nothing is sent to them by email (WhatsApp still goes).

export function vendioraMailReady(): boolean {
  return !!(process.env.VENDIORA_SMTP_HOST && process.env.VENDIORA_SMTP_USER && process.env.VENDIORA_SMTP_PASS);
}

/** Email to a VendiOra lead or client, from VendiOra's mailbox only. Not configured → false, nothing sent */
export async function sendVendioraMail(to: string[], subject: string, html: string, text: string, brand = "VendiOra") {
  if (!vendioraMailReady() || to.length === 0) return false;
  const port = Number(process.env.VENDIORA_SMTP_PORT || 465);
  const t = nodemailer.createTransport({
    host: process.env.VENDIORA_SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.VENDIORA_SMTP_USER, pass: process.env.VENDIORA_SMTP_PASS },
  });
  try {
    await t.sendMail({
      from: `${brand} <${process.env.VENDIORA_SMTP_FROM || process.env.VENDIORA_SMTP_USER}>`,
      to: to.join(", "),
      subject,
      html,
      text,
    });
    return true;
  } catch (e) {
    console.error("[mail vendiora]", (e as Error).message);
    return false;
  }
}

export const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function leadSummary(lead: Lead): string {
  return [lead.company, lead.service].filter(Boolean).join(" · ") || LEAD_SOURCE_LABELS[lead.source] || "Nuovo contatto";
}

const lineLabel = (lead: Lead) => (isLeadLine(lead.line) ? LEAD_LINE_LABELS[lead.line] : null);

async function userName(id: string | null): Promise<string | null> {
  if (!id) return null;
  try {
    const u = await users.get(id);
    return (u.name || u.email || "").split(" ")[0] || null;
  } catch {
    return null;
  }
}

/** Env LEAD_ALERT_LINKS="email=https://other-crm,…": that recipient opens the lead in its own CRM instance */
function alertBase(email: string): string {
  for (const pair of (process.env.LEAD_ALERT_LINKS || "").split(",")) {
    const [e, url] = pair.split("=").map((s) => s?.trim());
    if (e && url && e.toLowerCase() === email.toLowerCase()) return url.replace(/\/$/, "");
  }
  return APP_URL;
}

// ---------------------------------------------------------------------------
// Users by role
// ---------------------------------------------------------------------------

async function userIdsByRole(): Promise<{ sales: string[]; admins: string[]; adminEmails: string[] }> {
  const res = await users.list([Query.limit(100)]);
  const sales: string[] = [];
  const admins: string[] = [];
  const adminEmails: string[] = [];
  for (const u of res.users) {
    if (roleFromLabels(u.labels) === "commerciale") sales.push(u.$id);
    else {
      admins.push(u.$id);
      if (u.email) adminEmails.push(u.email);
    }
  }
  return { sales, admins, adminEmails };
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Who gets the lead emails (LEAD_ALERT_EMAILS), grouped by the CRM each one opens */
function alertGroups(): [string, string[]][] {
  const byBase = new Map<string, string[]>();
  for (const r of emailList(process.env.LEAD_ALERT_EMAILS)) byBase.set(alertBase(r), [...(byBase.get(alertBase(r)) ?? []), r]);
  return [...byBase];
}

/** LEAD_ALERT_EMAILS plus the comma list `extra`, without duplicates, grouped by the CRM each one opens */
export function teamAlertGroups(extra?: string): [string, string[]][] {
  const seen = new Set<string>();
  const byBase = new Map<string, string[]>();
  for (const r of [...emailList(process.env.LEAD_ALERT_EMAILS), ...emailList(extra)]) {
    const key = r.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const base = alertBase(r);
    byBase.set(base, [...(byBase.get(base) ?? []), r]);
  }
  return [...byBase];
}

/**
 * VendiOra WhatsApp down / connected again: email to LEAD_ALERT_EMAILS + WA_ALERT_EMAILS (each with the link
 * to its own CRM) and a notification to every subscribed device. `onlyTo`: just that person (test).
 */
export async function notifyTeamWaStatus(
  msg: { subject: string; lines: string[]; push: { title: string; body: string } },
  onlyTo?: { email: string; userId: string },
): Promise<{ groups: number; mailed: number; pushed: number }> {
  const path = "/vendiora/whatsapp";
  const groups: [string, string[]][] = onlyTo ? [[APP_URL, [onlyTo.email]]] : teamAlertGroups(process.env.WA_ALERT_EMAILS);
  const sent = await Promise.all(
    groups.map(([base, to]) => {
      const url = `${base}${path}`;
      const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">
        ${msg.lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join("")}
        <p style="margin:16px 0"><a href="${url}" style="background:#c2410c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Apri WhatsApp nel CRM</a></p>
      </div>`;
      return sendMail(to, msg.subject, html, `${msg.lines.join("\n\n")}\n\n${url}`);
    }),
  );
  const pushed = await sendPush({ ...msg.push, url: path, tag: "wa-status" }, onlyTo ? [onlyTo.userId] : undefined).catch(() => 0);
  return { groups: groups.length, mailed: sent.filter(Boolean).length, pushed };
}

export async function notifyNewLead(lead: Lead): Promise<void> {
  const summary = leadSummary(lead);
  const line = lineLabel(lead);
  const who = await userName(lead.assignedTo);
  const tagline = [line, who ? `lo chiama ${who}` : null].filter(Boolean).join(" · ");
  // Everyone gets the alert (Leo: "le lead le vediamo tutti"); the line says who calls it
  await Promise.allSettled([
    sendPush({ title: `Nuovo lead${line ? ` ${line}` : ""}: ${lead.name}`, body: `${tagline ? `${tagline}\n` : ""}${summary}\nTocca per aprire e chiamare`, url: `/leads/${lead.id}`, tag: `lead-${lead.id}` }),
    ...alertGroups().map(([base, to]) => {
      const url = `${base}/leads/${lead.id}`;
      return sendMail(
      to,
      `Nuovo lead${line ? ` ${line}` : ""}: ${lead.name}${lead.company ? ` (${lead.company})` : ""}${who ? ` → ${who}` : ""}`,
      `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">
        <p style="margin:0 0 8px"><strong>${esc(lead.name)}</strong>${lead.company ? ` · ${esc(lead.company)}` : ""}</p>
        ${tagline ? `<p style="margin:0 0 8px;font-weight:600">${esc(tagline)}</p>` : ""}
        ${lead.service ? `<p style="margin:0 0 8px">Interesse: ${esc(lead.service)}</p>` : ""}
        ${lead.phone ? `<p style="margin:0 0 8px">Telefono: <a href="tel:${esc(lead.phoneE164 || lead.phone)}">${esc(lead.phone)}</a></p>` : ""}
        ${lead.email ? `<p style="margin:0 0 8px">Email: ${esc(lead.email)}</p>` : ""}
        ${lead.campaign ? `<p style="margin:0 0 8px;color:#666">Campagna: ${esc(lead.campaign)}</p>` : ""}
        <p style="margin:16px 0"><a href="${url}" style="background:#c2410c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Apri il lead nel CRM</a></p>
      </div>`,
      `Nuovo lead: ${lead.name}\n${tagline ? `${tagline}\n` : ""}${summary}\nTelefono: ${lead.phone ?? "-"}\n${url}`
      );
    }),
  ]);
}

/**
 * A lead wrote on WhatsApp and a person has to answer: email to the same list as the new-lead alert.
 * (Push and in-app notifications are the bot handoff's job.) The message text comes from outside: escaped, never in the subject.
 */
export async function emailLeadReply(lead: Lead, message: string, opts: { stop?: boolean; afterStop?: boolean } = {}): Promise<void> {
  const who = await userName(lead.assignedTo);
  const name = lead.name.replace(/\s+/g, " ").trim();
  const quote = message.trim().slice(0, 600);
  const phone = lead.phoneE164 || lead.phone;
  const what = opts.stop ? "ha scritto STOP su WhatsApp" : "ha scritto su WhatsApp";
  const todo = opts.stop
    ? "Niente più messaggi WhatsApp a questo numero: se serve, meglio telefonare."
    : opts.afterStop
      ? "Da questo numero era arrivato uno STOP: dalla scheda nel CRM l'invio su WhatsApp resta bloccato. Se serve rispondere, meglio telefonare."
      : "Si risponde dalla scheda nel CRM (il messaggio parte dal numero VendiOra) oppure telefonando. Per messaggi ravvicinati non arriva un'email ciascuno: nella chat ci sono tutti.";
  await Promise.all(alertGroups().map(([base, to]) => {
    const url = `${base}/leads/${lead.id}`;
    return sendMail(
      to,
      `${opts.stop ? "STOP su WhatsApp" : "Risposta su WhatsApp"}: ${name}${who ? ` → ${who}` : ""}`,
      `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">
        <p style="margin:0 0 8px"><strong>${esc(name)}</strong> ${what}:</p>
        <p style="margin:0 0 12px;padding:10px 14px;background:#f4f4f5;border-radius:8px;white-space:pre-wrap">${esc(quote)}</p>
        ${who ? `<p style="margin:0 0 8px;font-weight:600">Segue: ${esc(who)}</p>` : ""}
        ${phone ? `<p style="margin:0 0 8px">Telefono: <a href="tel:${esc(phone)}">${esc(phone)}</a></p>` : ""}
        <p style="margin:16px 0"><a href="${url}" style="background:#c2410c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Apri la chat nel CRM</a></p>
        <p style="margin:0;color:#666;font-size:13px">${todo}</p>
      </div>`,
      `${name} ${what}:\n\n«${quote}»\n\n${who ? `Segue: ${who}\n` : ""}Telefono: ${phone ?? "-"}\n${url}\n\n${todo}`,
    );
  }));
}

/**
 * "We got your request" email to the lead. Only website leads (SarconX, Matteo calls them):
 * e-commerce leads get the VendiOra WhatsApp instead. On with LEAD_ACK_SITO=1.
 */
export async function sendLeadAck(lead: Lead): Promise<boolean> {
  if (process.env.LEAD_ACK_SITO !== "1" || lead.line !== "sito" || !lead.email) return false;
  const first = (lead.name || "").split(" ")[0];
  const caller = (await userName(lead.assignedTo)) || "un nostro consulente";
  const text = `Ciao ${first},\n\ngrazie per averci scritto: abbiamo ricevuto la tua richiesta per il sito web.\n\n${caller} di SarconX ti chiamerà a breve${lead.phone ? ` al numero ${lead.phone}` : ""} per capire di cosa hai bisogno. Nessun impegno: la prima chiacchierata serve a noi per capire la tua attività e a te per capire se possiamo esserti utili.\n\nA presto,\nIl team SarconX\nsarconx.com`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:560px">${esc(text).replace(/\n/g, "<br>")}</div>`;
  return sendMail([lead.email], "Abbiamo ricevuto la tua richiesta · SarconX", html, text, "SarconX", process.env.LEAD_ACK_REPLY_TO || "info@sarconx.com");
}

// ---------------------------------------------------------------------------
// Working hours (Europe/Rome). LEAD_WORK_HOURS="1-5 09:00-19:00" (days 1=Mon … 7=Sun)
// ---------------------------------------------------------------------------

function parseHours(spec?: string) {
  const raw = spec || process.env.LEAD_WORK_HOURS || "1-5 09:00-19:00";
  const m = raw.match(/^(\d)-(\d)\s+(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
  if (!m) return { d0: 1, d1: 5, start: 9 * 60, end: 19 * 60 };
  return { d0: +m[1], d1: +m[2], start: +m[3] * 60 + +m[4], end: +m[5] * 60 + +m[6] };
}

const romeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DOW: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function romeClock(ms: number) {
  const p = Object.fromEntries(romeFmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return { dow: DOW[p.weekday] ?? 1, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** spec overrides LEAD_WORK_HOURS, same format ("1-7 08:00-20:00") */
export function isWorkingTime(ms: number, spec?: string): boolean {
  const h = parseHours(spec);
  const { dow, minutes } = romeClock(ms);
  return dow >= h.d0 && dow <= h.d1 && minutes >= h.start && minutes < h.end;
}

/** Minutes of working time the lead has waited today (leads from the night count from opening time) */
export function workingMinutesWaited(createdMs: number, nowMs: number): number {
  if (!isWorkingTime(nowMs)) return 0;
  const h = parseHours();
  const { minutes } = romeClock(nowMs);
  const openedMs = nowMs - (minutes - h.start) * 60_000;
  return Math.max(0, Math.floor((nowMs - Math.max(createdMs, openedMs)) / 60_000));
}

// ---------------------------------------------------------------------------
// Periodic check (every few minutes, single instance: LEAD_CRON_ENABLED=1)
// ---------------------------------------------------------------------------

export async function runLeadChecks(nowMs = Date.now()): Promise<{ escalated: number; reminded: number }> {
  const escalateAfter = Number(process.env.LEAD_ESCALATE_MINUTES || 15);
  const open = await listLeads({ statuses: ["nuovo", "da_richiamare", "appuntamento", "proposta"], max: 1000 });
  const roles = await userIdsByRole();
  let escalated = 0;
  let reminded = 0;

  // 1) New leads nobody called within N working minutes → founders
  for (const lead of open) {
    if (lead.status !== "nuovo" || lead.firstContactAt || lead.escalatedAt) continue;
    const waited = workingMinutesWaited(Date.parse(lead.createdAt), nowMs);
    if (waited < escalateAfter) continue;
    await updateLead(lead.id, { escalatedAt: new Date(nowMs).toISOString() });
    escalated++;
    const url = `${APP_URL}/leads/${lead.id}`;
    await Promise.allSettled([
      sendPush(
        { title: `Lead in attesa da ${waited} min`, body: `${lead.name} · ${leadSummary(lead)} non è ancora stato chiamato`, url: `/leads/${lead.id}`, tag: `esc-${lead.id}` },
        [...roles.admins, ...roles.sales]
      ),
      sendMail(
        emailList(process.env.LEAD_ESCALATION_EMAILS).length ? emailList(process.env.LEAD_ESCALATION_EMAILS) : roles.adminEmails,
        `Lead non ancora chiamato: ${lead.name}`,
        `<p style="font-family:system-ui,sans-serif">${esc(lead.name)} (${esc(leadSummary(lead))}) aspetta da ${waited} minuti lavorativi.<br><a href="${url}">Apri il lead</a></p>`,
        `${lead.name} aspetta da ${waited} minuti lavorativi. ${url}`
      ),
    ]);
  }

  // 2) Call-backs that are due now → the salesperson
  const twelveHours = 12 * 60 * 60_000;
  for (const lead of open) {
    if (!lead.nextActionAt) continue;
    const due = Date.parse(lead.nextActionAt);
    if (due > nowMs || nowMs - due > twelveHours) continue;
    if (lead.remindedAt && Date.parse(lead.remindedAt) >= due) continue;
    await updateLead(lead.id, { remindedAt: new Date(nowMs).toISOString() });
    reminded++;
    const targets = lead.assignedTo ? [lead.assignedTo] : roles.sales.length ? roles.sales : roles.admins;
    await sendPush(
      {
        title: `${LEAD_STATUS_CONFIG[lead.status].label}: ${lead.name}`,
        body: lead.nextActionNote || `È ora di richiamare ${lead.name}`,
        url: `/leads/${lead.id}`,
        tag: `due-${lead.id}`,
      },
      targets
    ).catch(() => 0);
  }

  return { escalated, reminded };
}
