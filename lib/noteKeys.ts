/*
 * The WhatsApp message categories you save messages for in Settings. Shared by the server and the browser.
 * A lead's category: cleared, or else tax / commercial debt / lawsuit, in its language (Portuguese for Brazil).
 *
 * Each category has two texts, both editable in Settings:
 *   - the opening template: the greeting and the company's situation, built from placeholders filled per lead;
 *   - the category message: what you say next, the same for every lead in the category.
 * For Brazilian categories you can write either in English; NEXGEN saves it in Portuguese.
 */

export type NoteKey = "tax_en" | "debt_en" | "suit_en" | "cleared_en" | "tax_pt" | "suit_pt" | "cleared_pt";

export const NOTE_KEYS: { key: NoteKey; label: string; lang: "en" | "pt" }[] = [
  { key: "tax_pt", label: "Brazil — federal tax debt", lang: "pt" },
  { key: "suit_pt", label: "Brazil — tax debt in court", lang: "pt" },
  { key: "cleared_pt", label: "Brazil — cleared debts", lang: "pt" },
  { key: "tax_en", label: "US — tax debt", lang: "en" },
  { key: "debt_en", label: "US — commercial debt (charged-off loans)", lang: "en" },
  { key: "suit_en", label: "US — lawsuits", lang: "en" },
  { key: "cleared_en", label: "US — cleared debts", lang: "en" },
];

export const NOTE_KEY_NAME = Object.fromEntries(NOTE_KEYS.map((k) => [k.key, k.label])) as Record<NoteKey, string>;

/** Where each text is kept in the saved messages: `${key}` message, `${key}.open` opening; `.en` = your English draft. */
export const openKey = (k: NoteKey) => `${k}.open`;
export const enKey = (field: string) => `${field}.en`;

/** What the opening template can use, filled from each lead's record. */
export const PLACEHOLDERS: { token: string; en: string }[] = [
  { token: "first_name", en: "The owner's first name (left out if the record has none)" },
  { token: "company", en: "The company's name" },
  { token: "amount", en: "The exact amount owed (reais for Brazil)" },
  { token: "situation", en: "What the record shows: amount, debts, taxes, dates, court" },
  { token: "stage", en: "Where it stands now and the next step (bank freeze, seizure, auction, levy)" },
  { token: "risk", en: "What not paying costs: no clearance certificate, partners' assets, interest" },
];

const PT_HOOK = "Ainda há caminhos para mudar o rumo disso antes do próximo passo — mas, nesta fase, o tempo conta muito.";
const EN_HOOK = "There are still ways to change how this ends before the next step, but at this stage timing matters a great deal.";

/** The opening each category starts with until you edit it. */
export const DEFAULT_OPEN: Record<NoteKey, string> = {
  tax_pt: `Olá {first_name}, tudo bem?\n\n{situation}\n\n{stage}\n\n{risk}\n\n${PT_HOOK}`,
  suit_pt: `Olá {first_name}, tudo bem?\n\n{situation}\n\n{stage}\n\n{risk}\n\n${PT_HOOK}`,
  cleared_pt: `Olá {first_name}, tudo bem?\n\n{situation}\n\nAcompanho empresas que acabaram de passar por esse processo, e há um ponto sobre o momento da {company} que vale uma conversa rápida.`,
  tax_en: `Hello {first_name},\n\n{situation}\n\n{stage}\n\n${EN_HOOK}`,
  debt_en: `Hello {first_name},\n\n{situation}\n\n{stage}\n\n${EN_HOOK}`,
  suit_en: `Hello {first_name},\n\n{situation}\n\n{stage}\n\n${EN_HOOK}`,
  cleared_en: `Hello {first_name},\n\n{situation}\n\nI work with companies that have just been through this, and there's one point about where {company} stands now that's worth a quick conversation.`,
};

/** A Brazilian category written in English: the starting draft (it is saved in Portuguese). */
export const DEFAULT_OPEN_EN: Partial<Record<NoteKey, string>> = {
  tax_pt: `Hello {first_name},\n\n{situation}\n\n{stage}\n\n{risk}\n\n${EN_HOOK}`,
  suit_pt: `Hello {first_name},\n\n{situation}\n\n{stage}\n\n{risk}\n\n${EN_HOOK}`,
  cleared_pt: DEFAULT_OPEN.cleared_en,
};

export type OpeningVars = Record<"first_name" | "company" | "amount" | "situation" | "stage" | "risk", string>;

/** The opening for one lead: the template with its placeholders filled; empty parts and their blank lines drop out. */
export function fillOpening(tpl: string, v: Partial<OpeningVars>): string {
  const name = (v.first_name ?? "").trim();
  let s = tpl.replace(/,?[ \t]*\{first_name\}/g, (m) => (name ? m.replace("{first_name}", name) : ""));
  s = s.replace(/\{(company|amount|situation|stage|risk)\}/g, (_, k: keyof OpeningVars) => (v[k] ?? "").trim());
  return s
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+$/gm, ""))
    .filter((p) => p.trim())
    .join("\n\n")
    .trim();
}

/** Placeholders written in a text, e.g. to check a translation kept them all. */
export const tokensIn = (s: string) => [...new Set((s.match(/\{[a-z_]+\}/g) ?? []).sort())];
