import "server-only";
import { q, one } from "./db";
import { appUrl, getSetting, getSettings, secret, setSetting } from "./config";
import { completeWhere } from "./leadQuery";
import { logRun } from "./runs";
import { ownerName, postalAddress, type AddrLead, type PostalAddress } from "./address";
import { groupOfLead, keyOfLead, waValues, WA_KEYS, WA_KEY_LABEL, WA_LEAD_COLS, type WaGroup, type WaKey, type WaLead } from "./whatsapp";

/*
 * Letters by post, printed and mailed by Lob (lob.com). Every lead carries a street address from its government record,
 * so a letter reaches companies that have no mobile or no WhatsApp. One letter per lead (per test/live mode).
 * The opening is built from the lead's record; the rest is your text for that group. Test keys (test_…) render a PDF and
 * mail nothing; live keys (live_…) print, mail and charge straight away.
 */

const LOB = "https://api.lob.com/v1";

export const LETTER_KEYS: WaKey[] = WA_KEYS;
export const LETTER_KEY_LABEL = WA_KEY_LABEL;

/** The opening of each letter: greeting, then the company's facts from the record. {{n}} are waValues() in order. */
const LETTER_INTRO: Record<WaKey, { greet: string; text: string }> = {
  tax_en: { greet: "Dear {{1}},", text: "I am writing to you about {{2}}. The {{3}} shows {{4}} owed for {{5}}, on record since {{6}}." },
  debt_en: { greet: "Dear {{1}},", text: "I am writing to you about {{2}}. The {{3}} shows {{4}} still owed on {{5}}, charged off on {{6}}." },
  suit_en: { greet: "Dear {{1}},", text: "I am writing to you about {{2}}. {{3}} filed a case against the company on {{4}} in the {{5}}, case {{6}}, claiming {{7}}." },
  tax_pt: {
    greet: "Prezado(a) {{1}},",
    text: "Escrevo a respeito da empresa {{2}}. Os dados abertos da Procuradoria-Geral da Fazenda Nacional (PGFN) mostram {{3}} inscritos em dívida ativa da União ({{4}}), desde {{5}}.",
  },
  suit_pt: {
    greet: "Prezado(a) {{1}},",
    text: "Escrevo a respeito da empresa {{2}}. Os dados abertos da PGFN mostram {{3}} inscritos em dívida ativa da União, em cobrança judicial (execução fiscal), desde {{4}}.",
  },
};

export interface LetterSetup {
  /** Return address — Lob requires a US address here, even for letters to Brazil. */
  from_name: string;
  from_company: string;
  from_line1: string;
  from_line2?: string;
  from_city: string;
  from_state: string;
  from_zip: string;
  /** How you sign, and how they reach you. */
  signature: string;
  title?: string;
  phone: string;
  whatsapp: boolean;
  email?: string;
  website?: string;
}
export type LetterTexts = Partial<Record<WaKey, string>>;

export async function letterSetup(): Promise<Partial<LetterSetup>> {
  return (await getSetting<Partial<LetterSetup>>("letter_setup")) ?? {};
}
export async function letterTexts(): Promise<LetterTexts> {
  return (await getSetting<LetterTexts>("letter_texts")) ?? {};
}
export async function letterAuto(): Promise<Record<WaGroup, boolean>> {
  return { tax: false, debt: false, suit: false, ...((await getSetting<Record<WaGroup, boolean>>("letter_auto")) ?? {}) };
}
export async function letterDailyCap(): Promise<number> {
  return Math.max(1, Math.min(2000, Number((await getSetting<number>("letter_daily_cap")) ?? 25) || 25));
}

/** What's missing from the return address / contact details, or null when complete. */
export function setupMissing(s: Partial<LetterSetup>): string | null {
  const need: [keyof LetterSetup, string][] = [
    ["from_name", "your name"],
    ["from_company", "your company"],
    ["from_line1", "return street address"],
    ["from_city", "return city"],
    ["from_state", "return state"],
    ["from_zip", "return ZIP"],
    ["signature", "how you sign the letter"],
    ["phone", "the number they call"],
  ];
  const miss = need.filter(([k]) => !String(s[k] ?? "").trim()).map(([, l]) => l);
  if (miss.length) return `Add ${miss.join(", ")} on the Letters page`;
  if (!/^[A-Z]{2}$/.test(String(s.from_state).trim().toUpperCase())) return "Return state must be the 2-letter US state code (e.g. NY)";
  if (!/^\d{5}(-\d{4})?$/.test(String(s.from_zip).trim())) return "Return ZIP must be a US ZIP code";
  return null;
}

export function cleanSetup(b: Partial<LetterSetup>): Partial<LetterSetup> {
  const t = (v: unknown, n = 64) => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, n);
  return {
    from_name: t(b.from_name, 40),
    from_company: t(b.from_company, 40),
    from_line1: t(b.from_line1),
    from_line2: t(b.from_line2),
    from_city: t(b.from_city, 60),
    from_state: t(b.from_state, 2).toUpperCase(),
    from_zip: t(b.from_zip, 10),
    signature: t(b.signature, 60),
    title: t(b.title, 80),
    phone: t(b.phone, 30),
    whatsapp: Boolean(b.whatsapp),
    email: t(b.email, 100),
    website: t(b.website, 100),
  };
}

export function checkLetterText(text: string): string | null {
  const t = text.trim();
  if (!t) return "Write your part of the letter first";
  if (/\{\{|\}\}/.test(t)) return "Leave out {{ }} — the company's details are filled in automatically above your text";
  if (t.length > 3000) return "Keep your part under 3,000 characters (about one page)";
  return null;
}

export async function lobMode(): Promise<"test" | "live" | null> {
  const k = await secret("LOB_API_KEY");
  if (!k) return null;
  return k.startsWith("live_") ? "live" : "test";
}

// ---------------------------------------------------------------------------------------------------------------
// The letter

export type LetterLead = WaLead &
  AddrLead & {
    founder_title: string | null;
    mail_optout_at: string | null;
    letter_sent_at: string | null;
  };
export const LETTER_LEAD_COLS = `${WA_LEAD_COLS}, biz_address, biz_city, biz_state, founder_title, mail_optout_at, letter_sent_at`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paras = (s: string) =>
  s
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");

/** The text of the letter (no layout): greeting, facts, your text. For previews and for the printed letter. */
export function letterParts(l: LetterLead, key: WaKey, text: string | undefined) {
  const lang = key.endsWith("_pt") ? "pt" : "en";
  const values = waValues(l, key);
  const person = ownerName(l) ?? "";
  values[0] = person || (lang === "pt" ? "Responsável" : "Business Owner");
  const fill = (t: string) => t.replace(/\{\{(\d+)\}\}/g, (_, n) => values[Number(n) - 1] ?? "");
  const pt = lang === "pt";
  const confidential = person
    ? pt ? `PESSOAL E CONFIDENCIAL — somente para ${person}` : `PERSONAL & CONFIDENTIAL — for ${person} only`
    : pt ? "PESSOAL E CONFIDENCIAL — somente para o(a) sócio(a) responsável" : "PERSONAL & CONFIDENTIAL — for the owner only";
  return { lang, confidential, greet: fill(LETTER_INTRO[key].greet), intro: fill(LETTER_INTRO[key].text), body: (text ?? "").trim() };
}

export function qrUrl() {
  return `${appUrl()}/api/qr/contact.png`;
}

/** The whole letter as HTML for Lob (8.5×11in pages; the top of page 1 is left blank for the addresses Lob prints). */
export function letterHtml(l: LetterLead, key: WaKey, text: string | undefined, s: Partial<LetterSetup>) {
  const p = letterParts(l, key, text);
  const pt = p.lang === "pt";
  const today = new Date().toLocaleDateString(pt ? "pt-BR" : "en-US", { day: "numeric", month: "long", year: "numeric" });
  const phone = s.phone || (pt ? "[seu telefone]" : "[your phone]");
  const reach = s.whatsapp
    ? pt
      ? `Ligue para <b>${esc(phone)}</b> ou fale comigo pelo WhatsApp no mesmo número — aponte a câmera do celular para o código ao lado.`
      : `Call me at <b>${esc(phone)}</b>, or message me on WhatsApp at the same number — point your phone's camera at the code beside this.`
    : pt
      ? `Ligue para <b>${esc(phone)}</b> — aponte a câmera do celular para o código ao lado para ligar.`
      : `Call me at <b>${esc(phone)}</b> — point your phone's camera at the code beside this to call.`;
  const from = s.from_company || (pt ? "[sua empresa]" : "[your company]");
  const sign = [s.signature || (pt ? "[seu nome]" : "[your name]"), s.title, s.from_company, s.email, s.website].filter(Boolean).map((x) => esc(String(x))).join("<br>");
  const foot = pt
    ? `${esc(from)} é uma empresa privada. Esta carta não é enviada nem endossada por nenhum órgão público ou tribunal; os valores citados vêm dos dados públicos indicados acima. Se preferir não receber nossas cartas, ligue ou escreva para ${esc(phone)} e não enviaremos outras.`
    : `${esc(from)} is a private company. This letter is not from, and is not endorsed by, any government agency or court; the figures above come from the public record named in it. If you would rather not hear from us, call or message ${esc(phone)} and we won't write again.`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:8.5in 11in;margin:0}
*{box-sizing:border-box}
body{margin:0;font-family:Georgia,'Times New Roman',serif;font-size:11.5pt;line-height:1.45;color:#111}
.page{padding:3.6in .85in .7in .85in}
.conf{font:bold 9.5pt/1.3 Arial,sans-serif;letter-spacing:.04em;margin-bottom:10pt}
.date{margin-bottom:14pt}
p{margin:0 0 10pt}
.reach{display:flex;gap:14pt;align-items:center;border:1px solid #bbb;border-radius:6pt;padding:9pt 11pt;margin:14pt 0}
.reach img{width:1.05in;height:1.05in;flex:none}
.sign{margin-top:16pt}
.foot{margin-top:22pt;font-size:8pt;line-height:1.35;color:#444;border-top:1px solid #ccc;padding-top:6pt}
</style></head><body><div class="page">
<div class="conf">${esc(p.confidential)}</div>
<div class="date">${esc(today)}</div>
<p>${esc(p.greet)}</p>
<p>${esc(p.intro)}</p>
${p.body ? paras(p.body) : `<p style="color:#a00">${pt ? "[Seu texto para este grupo entra aqui]" : "[Your text for this group goes here]"}</p>`}
<div class="reach"><img src="${esc(qrUrl())}" alt=""><div>${reach}</div></div>
<div class="sign">${pt ? "Atenciosamente," : "Sincerely,"}<br><br>${sign}</div>
<div class="foot">${foot}</div>
</div></body></html>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Sending

export async function loadLetterLead(id: string) {
  return one<LetterLead>(`select ${LETTER_LEAD_COLS} from leads where id = $1`, [id]);
}

/** Why this lead can't get a letter now, or null. */
export function cannotMail(l: LetterLead, texts: LetterTexts, mode: "test" | "live", already: boolean): string | null {
  if (l.mail_optout_at) return "They asked not to receive letters";
  if (already) return mode === "live" ? "A letter was already mailed" : "A test letter was already made";
  const key = keyOfLead(l);
  if (!key) return "No letter for this kind of record";
  if (checkLetterText(texts[key] ?? "")) return `Write your text for ${LETTER_KEY_LABEL[key]} on the Letters page first`;
  const a = postalAddress(l);
  if ("error" in a) return a.error;
  return null;
}

type LobLetter = { id: string; url?: string; expected_delivery_date?: string; error?: { message?: string } };

async function lob<T>(path: string, key: string, init?: { method?: string; json?: unknown; idem?: string }): Promise<T> {
  const r = await fetch(`${LOB}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
      ...(init?.json ? { "Content-Type": "application/json" } : {}),
      ...(init?.idem ? { "Idempotency-Key": init.idem } : {}),
    },
    body: init?.json ? JSON.stringify(init.json) : undefined,
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!r.ok) {
    const m = data.error?.message || `Lob ${r.status}`;
    if (r.status === 401) throw new Error("Lob didn't accept the API key — paste it again in Settings");
    throw new Error(m);
  }
  return data;
}

export type SendOutcome = { id: string; ok: boolean; skipped?: boolean; message: string; lob_id?: string; expected?: string | null };

/** Mail one letter. `confirm` must match the key's mode, so a test click can never mail a live letter. */
export async function sendLetter(leadId: string, origin: "you" | "auto", confirm: "test" | "live"): Promise<SendOutcome> {
  const key = await secret("LOB_API_KEY");
  if (!key) return { id: leadId, ok: false, message: "Paste your Lob API key in Settings first" };
  const mode = key.startsWith("live_") ? "live" : "test";
  if (mode !== confirm) return { id: leadId, ok: false, message: `Your Lob key is a ${mode} key — reload the page and try again` };
  const setup = await letterSetup();
  const miss = setupMissing(setup);
  if (miss) return { id: leadId, ok: false, message: miss };
  const l = await loadLetterLead(leadId);
  if (!l) return { id: leadId, ok: false, message: "Lead not found" };
  const texts = await letterTexts();
  const already = Boolean(await one(`select 1 from letters where lead_id = $1 and mode = $2 and status <> 'failed'`, [leadId, mode]));
  const why = cannotMail(l, texts, mode, already);
  if (why) return { id: leadId, ok: false, skipped: true, message: why };
  const k = keyOfLead(l)!;
  const a = postalAddress(l) as PostalAddress;
  const html = letterHtml(l, k, texts[k], setup);
  try {
    const r = await lob<LobLetter>("/letters", key, {
      method: "POST",
      idem: `nexgen-letter-${mode}-${leadId}`,
      json: {
        description: `NEXGEN — ${l.company_name}`.slice(0, 255),
        to: {
          name: a.name,
          ...(a.company ? { company: a.company } : {}),
          address_line1: a.line1,
          ...(a.line2 ? { address_line2: a.line2 } : {}),
          address_city: a.city,
          address_state: a.state,
          ...(a.zip ? { address_zip: a.zip } : {}),
          address_country: a.country,
        },
        from: {
          name: setup.from_name,
          company: setup.from_company,
          address_line1: setup.from_line1,
          ...(setup.from_line2 ? { address_line2: setup.from_line2 } : {}),
          address_city: setup.from_city,
          address_state: setup.from_state,
          address_zip: setup.from_zip,
          address_country: "US",
        },
        file: html,
        color: false,
        double_sided: true,
        use_type: "marketing",
        mail_type: "usps_first_class",
        address_placement: "top_first_page",
        metadata: { lead_id: leadId },
      },
    });
    await q(
      `insert into letters (lead_id, mode, lob_id, status, pdf_url, expected_delivery, origin, template)
       values ($1, $2, $3, 'sent', $4, $5, $6, $7) on conflict do nothing`,
      [leadId, mode, r.id, r.url ?? null, r.expected_delivery_date ?? null, origin, k],
    );
    if (mode === "live") await q(`update leads set letter_sent_at = now(), updated_at = now() where id = $1`, [leadId]);
    await logRun("system", true, `${l.company_name}: ${mode === "live" ? "letter mailed" : "test letter made (not mailed)"}${r.expected_delivery_date ? `, arrives about ${r.expected_delivery_date}` : ""}`, { lead_id: leadId, lob_id: r.id });
    return { id: leadId, ok: true, message: mode === "live" ? "Mailed" : "Test letter made", lob_id: r.id, expected: r.expected_delivery_date ?? null };
  } catch (e) {
    const m = (e as Error).message;
    await q(`insert into letters (lead_id, mode, status, error, origin, template) values ($1, $2, 'failed', $3, $4, $5)`, [leadId, mode, m.slice(0, 500), origin, k]);
    await logRun("system", false, `${l.company_name}: letter not sent — ${m}`, { lead_id: leadId });
    return { id: leadId, ok: false, message: m };
  }
}

/** A fresh link to the letter's PDF (Lob's links expire after 30 days). */
export async function letterPdf(lobId: string): Promise<string | null> {
  const key = await secret("LOB_API_KEY");
  if (!key || !/^ltr_[A-Za-z0-9]+$/.test(lobId)) return null;
  const r = await lob<LobLetter>(`/letters/${lobId}`, key);
  return r.url ?? null;
}

/** SQL for leads that could get a letter (address on record, not opted out, none mailed yet in this mode). */
export function mailableSql(mode: "test" | "live" | null) {
  const m = mode ?? "test";
  return `biz_address is not null and mail_optout_at is null and not exists (select 1 from letters x where x.lead_id = leads.id and x.mode = '${m}' and x.status <> 'failed')`;
}

/** Automatic letters, from the pipeline: only with a live key, only groups you switched on, up to your daily number. */
export async function autoLetters(budgetMs: number) {
  const t0 = Date.now();
  const mode = await lobMode();
  if (mode !== "live") return { sent: 0, note: "automatic letters need a live Lob key" };
  const auto = await letterAuto();
  const groups = (Object.keys(auto) as WaGroup[]).filter((g) => auto[g]);
  if (!groups.length) return { sent: 0 };
  if (setupMissing(await letterSetup())) return { sent: 0, note: "letter setup incomplete" };
  const cap = await letterDailyCap();
  const done = Number((await one<{ n: string }>(`select count(*) as n from letters where mode = 'live' and status <> 'failed' and created_at > now() - interval '24 hours'`))?.n ?? 0);
  let room = Math.min(cap - done, 15);
  if (room <= 0) return { sent: 0, note: "daily letter limit reached" };
  const st = await getSettings();
  const rows = await q<LetterLead>(
    `select ${LETTER_LEAD_COLS} from leads where ${completeWhere(st.individual_min_amount)} and ${mailableSql("live")}
     order by (case when source in ('tax_fl','tax_de','tax_sd','tax_wy') then null else filing_date end) desc nulls last, created_at desc limit 200`,
  );
  const texts = await letterTexts();
  let sent = 0;
  for (const l of rows) {
    if (room <= 0 || Date.now() - t0 > budgetMs) break;
    if (!groups.includes(groupOfLead(l))) continue;
    if (cannotMail(l, texts, "live", false)) continue;
    const r = await sendLetter(l.id, "auto", "live");
    if (r.ok) {
      sent++;
      room--;
    } else if (!r.skipped) break; // a Lob error: stop this round
  }
  return { sent };
}

export async function saveLetterText(key: WaKey, text: string) {
  const err = checkLetterText(text);
  if (err) throw new Error(err);
  const all = await letterTexts();
  all[key] = text.trim();
  await setSetting("letter_texts", all);
}
