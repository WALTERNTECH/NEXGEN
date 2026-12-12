import "server-only";
import { getSetting, setSetting } from "./config";
import { groupOfLead, keyOfLead, WA_LEAD_COLS, type WaLead } from "./whatsapp";
import { DEFAULT_OPEN, enKey, fillOpening, NOTE_KEYS, openKey, type NoteKey, type OpeningVars } from "./noteKeys";

/*
 * The WhatsApp message you send yourself, lead by lead, from your own WhatsApp.
 *
 * Each message opens with that company's situation, written from its record so the person sees you know exactly where
 * they stand — the amounts, what the debt is, dates, and whether it's in court — without saying where you learned it
 * (no record names, agencies' data portals or "public record"). Below it goes the text you type, then your name.
 * One text for English (US companies) and one for Portuguese (Brazil).
 */

export type NoteLang = "en" | "pt";
/**
 * Your saved texts (Settings): per category the message (`tax_pt`), the opening template (`tax_pt.open`), and for
 * Brazil your English drafts of both (`.en`). The older one-per-language texts (en / pt) remain as a fallback.
 */
export type Note = Record<string, string>;
const ALL_KEYS: string[] = [
  "en",
  "pt",
  ...NOTE_KEYS.flatMap((k) => [k.key, openKey(k.key), ...(k.lang === "pt" ? [enKey(k.key), enKey(openKey(k.key))] : [])]),
];
export type NoteLead = WaLead & {
  founder_title: string | null;
  biz_city: string | null;
  biz_state: string | null;
  cleared_at?: string | null;
  cleared_kind?: string | null;
  cleared_from?: string | number | null;
  cleared_to?: string | number | null;
  cleared_seen_last?: string | null;
  urgency?: number | null;
};
export const NOTE_LEAD_COLS = `${WA_LEAD_COLS}, founder_title, biz_city, biz_state, cleared_at, cleared_kind, cleared_from, cleared_to, cleared_seen_last, urgency`;

export async function getNote(): Promise<Note> {
  const saved = (await getSetting<Note>("wa_note")) ?? {};
  return Object.fromEntries(ALL_KEYS.map((k) => [k, saved[k] ?? ""]));
}
export async function saveNote(n: Partial<Note>) {
  const cur = await getNote();
  const t = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
  const next = Object.fromEntries(ALL_KEYS.map((k) => [k, n[k] !== undefined ? t(n[k]) : cur[k]]));
  await setSetting("wa_note", next);
  return next;
}
export const isNoteField = (k: string) => ALL_KEYS.includes(k);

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

/** The lead's message category: cleared, or tax / commercial debt / lawsuit, in its language. */
export function noteKeyOf(l: NoteLead): NoteKey {
  const lang = langOf(l);
  if (l.cleared_at) return `cleared_${lang}` as NoteKey;
  const g = groupOfLead(l);
  const k = `${g}_${lang}`;
  return (NOTE_KEYS.some((x) => x.key === k) ? k : `tax_${lang}`) as NoteKey;
}
/** Your saved message for the lead's category (or the older one-per-language text). */
export function categoryText(note: Note, l: NoteLead) {
  return note[noteKeyOf(l)] || note[langOf(l)] || "";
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

/**
 * The opening: greeting, the company's situation, then where it stands — the step it has reached, what the creditor can
 * do next, and what not paying costs. In the lead's language (Portuguese for Brazil), naming no source.
 */
export function situation(l: NoteLead, note?: Note): string {
  const key = noteKeyOf(l);
  const tpl = (note?.[openKey(key)] ?? "").trim() || DEFAULT_OPEN[key];
  return fillOpening(tpl, openingVars(l));
}

/** The pieces the opening template is filled with, for one lead (in its language). */
export function openingVars(l: NoteLead): OpeningVars {
  const f = facts(l);
  const cut = f.indexOf("\n\n");
  const first = titleCase((l.founder_first_name || (l.founder_full_name ?? "").split(" ")[0] || "").trim());
  const p = pressure(l);
  const [stage, ...rest] = p ? p.split("\n\n") : [""];
  return {
    first_name: first,
    company: (l.dba || l.company_name).replace(/[.\s]+$/, ""),
    amount: money(l.cleared_at ? l.cleared_from : l.debt_amount, l.currency) ?? money(l.tax_debt, l.currency) ?? "",
    situation: cut >= 0 ? f.slice(cut + 2) : f,
    stage: stage ?? "",
    risk: rest.join("\n\n"),
  };
}

/** "março de 2026" / "March 2026". */
function monthOf(d: string | null | undefined, lang: NoteLang) {
  if (!d) return null;
  const t = new Date(`${String(d).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(t.getTime())) return null;
  return t.toLocaleDateString(lang === "pt" ? "pt-BR" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
/** When a cleared debt left the record: between the last time it was seen owed and the first time it was seen gone. */
function clearedWhen(l: NoteLead, lang: NoteLang) {
  const raw = (l.raw ?? {}) as { cleared?: { to_quarter?: string } };
  const q = raw.cleared?.to_quarter;
  const end = q ? `${q.slice(0, 4)}-${["03-31", "06-30", "09-30", "12-31"][Number(q.slice(-2)) - 1]}` : l.cleared_at;
  const a = monthOf(l.cleared_seen_last, lang);
  const b = monthOf(end, lang);
  if (!a || !b) return "";
  if (a === b) return lang === "pt" ? ` em ${a}` : ` in ${a}`;
  return lang === "pt" ? ` entre ${a} e ${b}` : ` between ${a} and ${b}`;
}

/** Brazil: the step the debt has reached (lib/urgency.ts scores) and what comes next. */
const PT_STAGE: Record<number, string> = {
  100: "Os bens penhorados da empresa já estão com leilão (hasta pública) designado. Se nada for feito antes da data, eles serão vendidos.",
  95: "A falência da empresa já foi decretada, e os bens passam a responder pela dívida.",
  92: "Bens da empresa já foram penhorados. O próximo passo é a designação de leilão para vendê-los.",
  90: "A PGFN já pediu a penhora de bens da empresa: as contas bancárias podem ser bloqueadas pelo SISBAJUD e bens penhorados a qualquer momento.",
  80: "A empresa já foi citada na execução fiscal. Sem pagamento ou garantia, o próximo passo é o bloqueio das contas bancárias pelo SISBAJUD e a penhora de bens, e isso pode acontecer a qualquer momento.",
  68: "O parcelamento foi rescindido: o valor total voltou para cobrança e a execução fiscal segue, com risco de bloqueio de contas e penhora de bens.",
  65: "A empresa está discutindo a cobrança na Justiça. Se a decisão for desfavorável, a penhora de bens e o bloqueio das contas vêm em seguida.",
  60: "Com a execução fiscal em andamento, o próximo passo é a citação e, sem pagamento ou garantia em 5 dias, o bloqueio das contas pelo SISBAJUD e a penhora de bens.",
  55: "Esses débitos estão sendo preparados para execução fiscal. Depois do ajuizamento vêm a citação, o bloqueio das contas e a penhora de bens.",
  50: "Os débitos já foram protestados em cartório, o que restringe o crédito da empresa, e a execução fiscal é o próximo passo.",
  20: "O próximo passo da PGFN é ajuizar a execução fiscal, e depois dela vêm o bloqueio das contas pelo SISBAJUD e a penhora de bens.",
  12: "Há uma negociação em andamento. Se ela não for concluída ou for rescindida, a cobrança volta com bloqueio de contas e penhora de bens.",
  10: "A cobrança está suspensa por enquanto, mas pode ser retomada a qualquer momento.",
};

/** Where the debt stands and what not paying costs. Empty for a cleared debt. */
function pressure(l: NoteLead): string {
  if (l.cleared_at) return "";
  const raw = (l.raw ?? {}) as { in_court?: boolean; corresponsaveis?: string[]; bank?: string };
  if (langOf(l) === "pt") {
    const stage = PT_STAGE[Number(l.urgency)] ?? PT_STAGE[raw.in_court ? 60 : 20];
    const partners = (raw.corresponsaveis ?? []).length > 0;
    const risk = `Enquanto a dívida estiver ativa, a empresa fica sem certidão negativa (CND), o que trava crédito, licitações e contratos${
      partners ? ", e há sócios já incluídos como corresponsáveis, o que coloca o patrimônio pessoal deles em risco" : ""
    }. E o valor continua crescendo com juros e multa.`;
    return `${stage}\n\n${risk}`;
  }
  const src = String(l.source ?? "");
  if (src.startsWith("apify_ny"))
    return "A tax warrant works like a court judgment: the state can levy the company's bank accounts and garnish what it is owed at any time, without another notice. It also stays on the company's credit record until it is paid.";
  if (src === "apify_fl_ftl")
    return "With a federal tax lien in place, the IRS's next step is a levy: freezing the company's bank accounts and seizing its receivables. The lien also attaches to everything the company owns and shows up to every lender and supplier until it is released.";
  if (src === "cdtfa")
    return "With the lien in place, the state can levy the company's bank accounts, take its receivables and revoke its seller's permit. Penalties and interest keep adding up every month it stays open.";
  if (src.startsWith("tax_"))
    return "At this stage the state can levy the company's bank accounts, garnish its receivables and suspend its licenses until the balance is cleared. Penalties and interest keep adding up every month it stays open.";
  if (src === "sba")
    return "Once a loan is charged off, the balance goes to the U.S. Treasury for collection: federal payments and tax refunds can be offset, receivables garnished, and collection fees are added on top. The owners who signed personal guarantees can be pursued personally.";
  if (src === "courtlistener")
    return "If the court enters a judgment, the creditor can garnish the company's bank accounts and put liens on its property, while legal fees and interest keep growing.";
  return "";
}

/** The company's situation, in the lead's language, naming no source. */
function facts(l: NoteLead): string {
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
      const when = clearedWhen(l, "pt");
      const end = after
        ? `, e${when ? `,${when},` : ""} reduziu esse valor para ${after}.`
        : how === "installments" || l.cleared_kind === "in_plan"
          ? `, e${when ? `,${when},` : ""} esses débitos foram parcelados.`
          : how === "suspended"
            ? `, e${when ? `,${when},` : ""} a cobrança desses débitos foi suspensa.`
            : `, e${when ? `,${when},` : ""} esses débitos foram regularizados.`;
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
    return `${hi}\n\nI'm reaching out about ${company}. I understand the company had ${before ?? "a balance"} in unpaid state taxes${date ? ` from ${date}` : ""}, and has since ${done}${clearedWhen(l, "en") ? ` (${clearedWhen(l, "en").trim()})` : ""}.`;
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
