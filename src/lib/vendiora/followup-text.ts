// VendiOra lead follow-ups (+48 h, +72 h): the texts. Pure module (no server imports): the settings page uses it to say
// what is still to write, followups.ts to build each message.
import { welcomeFirstName } from "@/lib/vendiora/contact-plan";
import { fillTemplate } from "@/lib/vendiora/types";

/** The only placeholders the follow-up texts can use */
export const FOLLOWUP_PLACEHOLDERS = ["nome", "consulente", "obiettivo", "link"] as const;
const KNOWN = new Set<string>(FOLLOWUP_PLACEHOLDERS);

/** What still has to be written by hand: «[Cliente]» and the like, or a placeholder these messages cannot fill */
export function templateGaps(template: string): string[] {
  const brackets = template.match(/\[[^\]]+\]/g) ?? [];
  const unknown = (template.match(/\{\w+\}/g) ?? []).filter((p) => !KNOWN.has(p.slice(1, -1)));
  return [...new Set([...brackets, ...unknown])];
}

/** The text for one lead. No name: «Ciao, sono…» (as the welcome). gaps: what is missing, so it must not leave */
export function followupText(
  template: string,
  f: { name?: string | null; consultant?: string | null; goal?: string | null; link: string },
): { text: string; gaps: string[] } {
  const nome = welcomeFirstName(f.name);
  const chi = welcomeFirstName(f.consultant);
  const goal = (f.goal || "").trim();
  const gaps: string[] = [];
  if (template.includes("{consulente}") && !chi) gaps.push("il nome del consulente");
  if (template.includes("{obiettivo}") && !goal) gaps.push("l'obiettivo nelle risposte del modulo");
  if (template.includes("{link}") && !f.link.trim()) gaps.push("il link per prenotare");
  const text = fillTemplate(template.replace(/Ciao \{nome\}/g, nome ? `Ciao ${nome}` : "Ciao"), { nome, consulente: chi, obiettivo: goal, link: f.link }).trim();
  gaps.push(...templateGaps(text), ...(text.match(/\{\w+\}/g) ?? []));
  if (!text) gaps.push("il testo");
  return { text, gaps: [...new Set(gaps)] };
}
