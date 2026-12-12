import "server-only";
import { getSetting, setSetting } from "./config";
import { keyOfLead, WA_LEAD_COLS, type WaLead } from "./whatsapp";

/*
 * The WhatsApp message you send yourself, lead by lead, from your own WhatsApp.
 *
 * Each message opens with that company's situation, written from its record so the person sees you know exactly where
 * they stand — the amounts, what the debt is, dates, and whether it's in court — without saying where you learned it
 * (no record names, agencies' data portals or "public record"). Below it goes the text you type, then your name.
 * One text for English (US companies) and one for Portuguese (Brazil).
 */

export type NoteLang = "en" | "pt";
export interface Note {
  en: string;
  pt: string;
}
export type NoteLead = WaLead & {
  founder_title: string | null;
  biz_city: string | null;
  biz_state: string | null;
  cleared_at?: string | null;
  cleared_kind?: string | null;
  cleared_from?: string | number | null;
  cleared_to?: string | number | null;
};
export const NOTE_LEAD_COLS = `${WA_LEAD_COLS}, founder_title, biz_city, biz_state, cleared_at, cleared_kind, cleared_from, cleared_to`;

export async function getNote(): Promise<Note> {
  return { en: "", pt: "", ...((await getSetting<Partial<Note>>("wa_note")) ?? {}) };
}
export async function saveNote(n: Partial<Note>, myName?: string) {
  const cur = await getNote();
  const t = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, 2500);
  const next: Note = { en: n.en !== undefined ? t(n.en) : cur.en, pt: n.pt !== undefined ? t(n.pt) : cur.pt };
  await setSetting("wa_note", next);
  if (myName !== undefined) await setSetting("wa_my_name", String(myName).trim().slice(0, 80));
  return next;
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());
const noParens = (s: string | null | undefined) => String(s ?? "").replace(/\s*\([^()]*\)\s*$/, "").trim();
function money(v: unknown, currency: string | null) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const cur = currency || "USD";
  return new Intl.NumberFormat(cur === "BRL" ? "pt-BR" : "en-US", { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(n);
}
function day(d: string | null | undefined, lang: NoteLang) {
  if (!d) return null;
  const t = new Date(`${String(d).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(t.getTime())) return null;
  return t.toLocaleDateString(lang === "pt" ? "pt-BR" : "en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
const list = (xs: string[], lang: NoteLang) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} ${lang === "pt" ? "e" : "and"} ${xs[xs.length - 1]}`;

export function langOf(l: Pick<WaLead, "country">): NoteLang {
  return String(l.country ?? "US").toUpperCase() === "BR" ? "pt" : "en";
}

type Insc = { k?: string; r?: string; v?: number; d?: string; a?: boolean };
/** "IPI", "IRRF", "contribuições previdenciárias"… from a PGFN inscription. */
function taxName(i: Insc) {
  if (i.k === "Previdenciario") return "contribuições previdenciárias";
  if (i.k === "FGTS") return "FGTS";
  const r = String(i.r ?? "")
    .replace(/receita da d[ií]vida ativa/i, "")
    .replace(/^[\s-–]+|[\s-–]+$/g, "")
    .replace(/\s{2,}/g, " ");
  return r && r.length <= 40 ? r : "tributos federais";
}

/** The opening: greeting and the company's situation, in the lead's language, naming no source. */
export function situation(l: NoteLead): string {
  const lang = langOf(l);
  const first = titleCase((l.founder_first_name || (l.founder_full_name ?? "").split(" ")[0] || "").trim());
  // Without a trailing full stop ("Inc."), so a sentence never ends in "..".
  const company = (l.dba || l.company_name).replace(/[.\s]+$/, "");
  const amount = money(l.debt_amount, l.currency) ?? money(l.tax_debt, l.currency);
  const raw = (l.raw ?? {}) as { bank?: string; inscriptions?: Insc[]; in_court?: boolean; cleared?: { how?: string } };
  const key = keyOfLead(l);

  if (lang === "pt") {
    const hi = first ? `Olá ${first}, tudo bem?` : "Olá, tudo bem?";
    const ins = raw.inscriptions ?? [];
    // The taxes behind the debt, largest first.
    const byTax = new Map<string, number>();
    for (const i of ins) byTax.set(taxName(i), (byTax.get(taxName(i)) ?? 0) + (Number(i.v) || 0));
    const taxes = [...byTax.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 3);
    const dates = ins.map((i) => i.d).filter(Boolean).sort() as string[];
    const latest = day(dates[dates.length - 1] ?? l.filing_date, "pt");
    const oldest = day(dates[0] ?? l.filing_date, "pt");
    const court = ins.filter((i) => i.a);
    const courtSum = money(court.reduce((s, i) => s + (Number(i.v) || 0), 0), "BRL");
    const parts = [
      `Escrevo sobre a ${company}. Pelo que acompanhei, a empresa tem hoje ${amount ?? "débitos"} em débitos com a União inscritos em dívida ativa`,
      ins.length > 1 ? `, em ${ins.length} inscrições` : "",
      taxes.length ? ` (${list(taxes, "pt")})` : "",
      oldest && latest && oldest !== latest ? `, de ${oldest} a ${latest}.` : latest ? `, desde ${latest}.` : ".",
    ];
    if (l.cleared_at) {
      // A debt that left collection: what it was, and that it's been dealt with.
      const before = money(l.cleared_from, "BRL") ?? amount ?? "débitos";
      const how = raw.cleared?.how;
      parts[0] = `Escrevo sobre a ${company}. Pelo que acompanhei, a empresa tinha ${before} em débitos com a União inscritos em dívida ativa`;
      parts[3] = oldest && latest && oldest !== latest ? `, de ${oldest} a ${latest}` : latest ? `, desde ${latest}` : "";
      const after = l.cleared_kind === "paid_down" && money(l.cleared_to, "BRL");
      const end = after
        ? `, e reduziu esse valor para ${after}.`
        : how === "installments" || l.cleared_kind === "in_plan"
          ? ", e esses débitos foram parcelados."
          : how === "suspended"
            ? ", e a cobrança desses débitos foi suspensa."
            : ", e esses débitos foram regularizados.";
      return `${hi}\n\n${parts.join("")}${end}`;
    }
    let text = parts.join("");
    if (court.length && court.length === ins.length) text += ` Esses débitos já estão em cobrança judicial (execução fiscal).`;
    else if (court.length) text += ` Parte deles${courtSum ? ` (${courtSum})` : ""} já está em cobrança judicial (execução fiscal).`;
    else if (key === "suit_pt" || raw.in_court) text += ` A cobrança já chegou à Justiça (execução fiscal).`;
    return `${hi}\n\n${text}`;
  }

  const hi = first ? `Hello ${first},` : "Hello,";
  const date = day(l.filing_date, "en");
  if (l.cleared_at) {
    const before = money(l.cleared_from, l.currency) ?? amount;
    // Cleared debts come from the state tax lists (US).
    const after = l.cleared_kind === "paid_down" ? money(l.cleared_to, l.currency) : null;
    const done = after ? `paid it down to ${after}` : l.cleared_kind === "in_plan" ? "put it on a payment plan" : "cleared it";
    return `${hi}\n\nI'm reaching out about ${company}. I understand the company had ${before ?? "a balance"} in unpaid state taxes${date ? ` from ${date}` : ""}, and has since ${done}.`;
  }
  if (key === "debt_en") {
    const loan = raw.bank ? `the company's SBA loan with ${raw.bank}` : "the company's SBA loan";
    return `${hi}\n\nI'm reaching out about ${company}. I understand ${loan} was charged off${date ? ` on ${date}` : ""}${amount ? `, and ${amount} is still owed on it` : ", and a balance is still owed on it"}.`;
  }
  if (key === "suit_en") {
    const who = noParens(l.creditor_summary) || "a creditor";
    const c0 = String(l.court_name ?? "").trim();
    const court = /^District Court,/i.test(c0)
      ? c0.replace(/^District Court,\s*/i, "U.S. District Court, ")
      : /^[NSEWCM]\.D\./.test(c0)
        ? `U.S. District Court, ${c0}`
        : c0;
    return `${hi}\n\nI'm reaching out about ${company}. I understand ${who} filed a lawsuit against the company${date ? ` on ${date}` : ""}${court ? ` in the ${court}` : ""}${l.case_number ? ` (case ${l.case_number})` : ""}${amount ? `, claiming ${amount}` : ""}.`;
  }
  const what = noParens(l.distress_type).replace(/^state tax delinquency\s*—\s*/i, "").toLowerCase() || "taxes";
  if (/lien|warrant/.test(what)) {
    const thing = /warrant/.test(what) ? "a tax warrant was issued" : `a ${what} was filed`;
    return `${hi}\n\nI'm reaching out about ${company}. I understand ${thing} against the company${date ? ` on ${date}` : ""}${amount ? ` for ${amount}` : ""}, and it hasn't been cleared.`;
  }
  return `${hi}\n\nI'm reaching out about ${company}. I understand the company has ${amount ?? "a balance"} outstanding in ${what}${date ? `, unpaid since ${date}` : ""}.`;
}

/** The whole message: the situation, your text, your name. */
export function compose(sit: string, text: string, myName: string) {
  return [sit, text.trim(), myName.trim()].filter(Boolean).join("\n\n");
}
