import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { q, one } from "./db";
import { getSetting, setSetting, secret } from "./config";
import { sealText } from "./privacy";
import { logRun } from "./runs";

/*
 * WhatsApp through Meta's official WhatsApp Business Platform (Cloud API).
 *
 * One message per group and language (Tax Debt, Commercial Debt, Lawsuits; English, and Portuguese for Brazil). Each
 * starts with an automatic part — greeting, the person's name and that company's own facts from the official record —
 * followed by the fixed text you write for the group. Meta must approve each message before it can be sent; NEXGEN
 * submits it and watches for the answer.
 *
 * WhatsApp's rule: a business may only start a chat with people who agreed to receive its messages. You call first;
 * when the person agrees, tick "Agreed to WhatsApp" on the lead. Only those leads are ever messaged — automatically
 * (Auto-send on for the group) or when you press Send.
 */

const GRAPH = "https://graph.facebook.com/v23.0";

export type WaGroup = "tax" | "debt" | "suit";
export type WaLang = "en" | "pt";
export type WaKey = "tax_en" | "debt_en" | "suit_en" | "tax_pt" | "suit_pt";
export const WA_KEYS: WaKey[] = ["tax_en", "debt_en", "suit_en", "tax_pt", "suit_pt"];
export const WA_KEY_LABEL: Record<WaKey, string> = {
  tax_en: "Tax Debt — English",
  debt_en: "Commercial Debt — English",
  suit_en: "Lawsuits — English",
  tax_pt: "Tax Debt — Portuguese (Brazil)",
  suit_pt: "Lawsuits — Portuguese (Brazil)",
};
const LANG_CODE: Record<WaLang, string> = { en: "en_US", pt: "pt_BR" };

type Var = "first_name" | "company" | "record" | "amount" | "what" | "date" | "plaintiff" | "court" | "case_no";

/** The automatic opening of each message: greeting, name and the company's facts. {{n}} are filled per lead. */
export const WA_INTRO: Record<WaKey, { text: string; vars: Var[] }> = {
  tax_en: {
    text: "Hello {{1}}, I'm reaching out about {{2}}. The {{3}} shows {{4}} owed for {{5}}, on record since {{6}}.",
    vars: ["first_name", "company", "record", "amount", "what", "date"],
  },
  debt_en: {
    text: "Hello {{1}}, I'm reaching out about {{2}}. The {{3}} shows {{4}} still owed on {{5}}, charged off on {{6}}.",
    vars: ["first_name", "company", "record", "amount", "what", "date"],
  },
  suit_en: {
    text: "Hello {{1}}, I'm reaching out about {{2}}. {{3}} filed a case against the company on {{4}} in the {{5}}, case {{6}}, claiming {{7}}.",
    vars: ["first_name", "company", "plaintiff", "date", "court", "case_no", "amount"],
  },
  tax_pt: {
    text: "Olá {{1}}, entro em contato sobre a {{2}}. Os dados abertos da PGFN mostram {{3}} inscritos em dívida ativa da União ({{4}}), desde {{5}}.",
    vars: ["first_name", "company", "amount", "what", "date"],
  },
  suit_pt: {
    text: "Olá {{1}}, entro em contato sobre a {{2}}. Os dados abertos da PGFN mostram {{3}} inscritos em dívida ativa da União, com cobrança judicial (execução fiscal), desde {{4}}.",
    vars: ["first_name", "company", "amount", "date"],
  },
};

export interface WaTemplate {
  text: string;
  version: number;
  name?: string | null;
  status?: string | null;
  reason?: string | null;
  submitted_at?: string | null;
  checked_at?: string | null;
}
export type WaTemplates = Partial<Record<WaKey, WaTemplate>>;

export async function waTemplates(): Promise<WaTemplates> {
  return (await getSetting<WaTemplates>("wa_templates")) ?? {};
}
export async function waAuto(): Promise<Record<WaGroup, boolean>> {
  return { tax: false, debt: false, suit: false, ...((await getSetting<Record<WaGroup, boolean>>("wa_auto")) ?? {}) };
}
export async function waDailyCap(): Promise<number> {
  return Number((await getSetting<number>("wa_daily_cap")) ?? 200) || 200;
}

/** Token the webhook check in Meta's dashboard must match. Made once, shown in NEXGEN. */
export async function verifyToken(): Promise<string> {
  let t = await getSetting<string>("wa_verify_token");
  if (!t) {
    t = randomBytes(18).toString("base64url");
    await setSetting("wa_verify_token", t);
  }
  return t;
}

async function creds() {
  const [token, phoneId, wabaId] = await Promise.all([secret("WHATSAPP_ACCESS_TOKEN"), secret("WHATSAPP_PHONE_NUMBER_ID"), secret("WHATSAPP_WABA_ID")]);
  return token && phoneId && wabaId ? { token, phoneId, wabaId } : null;
}
export async function waConfigured() {
  return Boolean(await creds());
}

async function graph<T>(path: string, token: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const r = await fetch(`${GRAPH}/${path}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init?.json ? { "Content-Type": "application/json" } : {}) },
    body: init?.json ? JSON.stringify(init.json) : undefined,
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string; code?: number } };
  if (!r.ok || data.error) throw new Error(data.error?.error_user_msg || data.error?.message || `WhatsApp ${r.status}`);
  return data;
}

/** The connected business number, as Meta reports it. */
export async function waConnection(force = false) {
  const c = await creds();
  if (!c) return null;
  const cached = await getSetting<{ at: string; info: Record<string, unknown> | null; error: string | null }>("wa_connection");
  if (!force && cached && Date.now() - Date.parse(cached.at) < 10 * 60_000) return cached;
  let out: { at: string; info: Record<string, unknown> | null; error: string | null };
  try {
    const info = await graph<Record<string, unknown>>(`${c.phoneId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,name_status`, c.token);
    out = { at: new Date().toISOString(), info, error: null };
  } catch (e) {
    out = { at: new Date().toISOString(), info: null, error: (e as Error).message };
  }
  await setSetting("wa_connection", out);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-lead values

export type WaLead = {
  id: string;
  category: string;
  source: string | null;
  country: string | null;
  currency: string | null;
  company_name: string;
  dba: string | null;
  founder_full_name: string | null;
  founder_first_name: string | null;
  debt_amount: string | number | null;
  tax_debt: string | number | null;
  distress_type: string | null;
  figures_source: string | null;
  creditor_summary: string | null;
  court_name: string | null;
  case_number: string | null;
  filing_date: string | null;
  direct_mobile: string | null;
  phone_line_type: string | null;
  raw: Record<string, unknown> | null;
  wa_optin_at: string | null;
  wa_sent_at: string | null;
  status: string;
};
export const WA_LEAD_COLS = `id, category, source, country, currency, company_name, dba, founder_full_name, founder_first_name, debt_amount, tax_debt,
  distress_type, figures_source, creditor_summary, court_name, case_number, filing_date::text as filing_date, direct_mobile, phone_line_type, raw,
  wa_optin_at, wa_sent_at, status`;

export function groupOfLead(l: Pick<WaLead, "category" | "source" | "raw">): WaGroup {
  if (l.source === "courtlistener" || (l.raw as { in_court?: boolean } | null)?.in_court) return "suit";
  return l.category === "tax" ? "tax" : "debt";
}
export function keyOfLead(l: Pick<WaLead, "category" | "source" | "raw" | "country">): WaKey | null {
  const g = groupOfLead(l);
  const lang: WaLang = String(l.country ?? "US").toUpperCase() === "BR" ? "pt" : "en";
  const k = `${g}_${lang}` as WaKey;
  return WA_KEYS.includes(k) ? k : null;
}

/** A template value: one line, no runs of spaces, never empty. */
const clean = (s: string | null | undefined, fallback: string) => {
  const v = String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 180);
  return v || fallback;
};
const noParens = (s: string | null | undefined) => String(s ?? "").replace(/\s*\([^()]*\)\s*$/, "").trim();
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());

function moneyText(v: unknown, currency: string | null) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const cur = currency || "USD";
  return new Intl.NumberFormat(cur === "BRL" ? "pt-BR" : "en-US", { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(n);
}
function dateText(d: string | null, lang: WaLang) {
  if (!d) return null;
  const t = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(t.getTime())) return null;
  return t.toLocaleDateString(lang === "pt" ? "pt-BR" : "en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function waValues(l: WaLead, key: WaKey): string[] {
  const lang: WaLang = key.endsWith("_pt") ? "pt" : "en";
  const raw = (l.raw ?? {}) as { bank?: string; kinds?: string[]; inscriptions?: { k?: string }[] };
  const first = l.founder_first_name || (l.founder_full_name ?? "").split(" ")[0] || "";
  const amount = moneyText(l.debt_amount, l.currency) ?? moneyText(l.tax_debt, l.currency);
  const kinds = [...new Set((raw.inscriptions ?? []).map((x) => (x.k === "Nao_Previdenciario" ? "tributos federais" : x.k === "Previdenciario" ? "contribuições previdenciárias" : x.k === "FGTS" ? "FGTS" : "")).filter(Boolean))];
  const vals: Record<Var, string> = {
    first_name: clean(first ? titleCase(first) : "", lang === "pt" ? "tudo bem" : "there"),
    company: clean(l.dba || l.company_name, "your company"),
    record: clean(noParens(l.figures_source) || noParens(l.creditor_summary), "public record"),
    amount: clean(amount, lang === "pt" ? "um valor" : "an amount"),
    what:
      key === "debt_en"
        ? clean(raw.bank ? `an SBA 7(a) loan from ${raw.bank}` : "an SBA 7(a) loan", "a loan")
        : lang === "pt"
          ? clean(kinds.join(", "), "tributos federais")
          : clean(noParens(l.distress_type).replace(/^state tax delinquency\s*—\s*/i, "").toLowerCase() || "taxes", "taxes"),
    date: clean(dateText(l.filing_date, lang), lang === "pt" ? "data não informada" : "the date on record"),
    plaintiff: clean(noParens(l.creditor_summary), "A creditor"),
    court: clean(String(l.court_name ?? "").replace(/^District Court,\s*/i, "U.S. District Court, "), "court"),
    case_no: clean(l.case_number, "on record"),
  };
  return WA_INTRO[key].vars.map((v) => vals[v]);
}

/** The whole message as the person will read it (intro filled + your text). */
export function waRender(key: WaKey, values: string[], text: string) {
  const intro = WA_INTRO[key].text.replace(/\{\{(\d+)\}\}/g, (_, n) => values[Number(n) - 1] ?? "");
  return `${intro}\n\n${text.trim()}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Templates: save, submit to Meta, follow approval

export function checkText(text: string): string | null {
  const t = text.trim();
  if (!t) return "Write the message first";
  if (/\{\{|\}\}/.test(t)) return "Leave out {{ }} — the company's details are filled in automatically above your text";
  if (t.length > 700) return "Keep your part under 700 characters (WhatsApp allows 1,024 for the whole message)";
  return null;
}

export async function saveTemplateText(key: WaKey, text: string) {
  const err = checkText(text);
  if (err) throw new Error(err);
  const all = await waTemplates();
  const cur = all[key] ?? { text: "", version: 0 };
  const changed = cur.text.trim() !== text.trim();
  // A changed message needs approval again before it can go out.
  all[key] = { ...cur, text: text.trim(), ...(changed ? { status: "DRAFT", reason: null } : {}) };
  await setSetting("wa_templates", all);
  return all[key];
}

export async function submitTemplate(key: WaKey, example: string[]) {
  const c = await creds();
  if (!c) throw new Error("Connect WhatsApp in Settings first");
  const all = await waTemplates();
  const cur = all[key];
  if (!cur?.text) throw new Error("Save the message first");
  const version = (cur.version ?? 0) + 1;
  const name = `nexgen_${key}_v${version}`;
  const body = `${WA_INTRO[key].text}\n\n${cur.text}`;
  if (body.length > 1024) throw new Error("The whole message is over WhatsApp's 1,024 characters — shorten your part");
  const res = await graph<{ id: string; status: string; category: string }>(`${c.wabaId}/message_templates`, c.token, {
    method: "POST",
    json: { name, language: LANG_CODE[key.endsWith("_pt") ? "pt" : "en"], category: "MARKETING", components: [{ type: "BODY", text: body, example: { body_text: [example] } }] },
  });
  all[key] = { ...cur, version, name, status: res.status ?? "PENDING", reason: null, submitted_at: new Date().toISOString(), checked_at: new Date().toISOString() };
  await setSetting("wa_templates", all);
  await logRun("system", true, `WhatsApp message "${WA_KEY_LABEL[key]}" sent to Meta for approval (${name}: ${res.status ?? "PENDING"})`);
  return all[key];
}

/** Ask Meta for the approval status of every submitted message that isn't settled yet. */
export async function refreshTemplates(force = false) {
  const c = await creds();
  if (!c) return "not connected";
  const all = await waTemplates();
  let changed = 0;
  for (const key of WA_KEYS) {
    const t = all[key];
    if (!t?.name) continue;
    if (!force && t.status === "APPROVED" && t.checked_at && Date.now() - Date.parse(t.checked_at) < 6 * 3600_000) continue;
    if (!force && t.checked_at && Date.now() - Date.parse(t.checked_at) < 5 * 60_000) continue;
    try {
      const r = await graph<{ data: { name: string; status: string; rejected_reason?: string }[] }>(
        `${c.wabaId}/message_templates?name=${encodeURIComponent(t.name)}&fields=name,status,rejected_reason`,
        c.token,
      );
      const hit = r.data?.find((x) => x.name === t.name);
      if (hit && hit.status !== t.status) {
        changed++;
        await logRun("system", hit.status !== "REJECTED", `WhatsApp message "${WA_KEY_LABEL[key]}": ${hit.status}${hit.rejected_reason && hit.rejected_reason !== "NONE" ? ` (${hit.rejected_reason})` : ""}`);
      }
      all[key] = { ...t, status: hit?.status ?? t.status, reason: hit?.rejected_reason && hit.rejected_reason !== "NONE" ? hit.rejected_reason : null, checked_at: new Date().toISOString() };
    } catch (e) {
      all[key] = { ...t, checked_at: new Date().toISOString(), reason: (e as Error).message.slice(0, 200) };
    }
  }
  await setSetting("wa_templates", all);
  return `${changed} changed`;
}

// ---------------------------------------------------------------------------------------------------------------
// Sending

const digits = (p: string) => p.replace(/\D/g, "");

/** Why this lead can't be messaged right now, or null when it can. */
export function cannotSend(l: WaLead, tpl: WaTemplate | undefined): string | null {
  if (!l.direct_mobile) return "No number";
  if (l.phone_line_type === "landline") return "The number is a landline";
  if (l.status === "unsubscribed") return "Marked do-not-contact";
  if (!l.wa_optin_at) return "Tick “Agreed to WhatsApp” after they agree on the call";
  if (l.wa_sent_at) return "Already messaged";
  if (!tpl?.name || tpl.status !== "APPROVED") return "This group's WhatsApp message isn't approved by WhatsApp yet";
  return null;
}

export async function sendToLead(leadId: string, origin: "auto" | "button"): Promise<{ ok: boolean; message: string }> {
  const c = await creds();
  if (!c) return { ok: false, message: "Connect WhatsApp in Settings first" };
  const l = await one<WaLead>(`select ${WA_LEAD_COLS} from leads where id = $1`, [leadId]);
  if (!l) return { ok: false, message: "Lead not found" };
  const key = keyOfLead(l);
  if (!key) return { ok: false, message: "No WhatsApp message for this kind of lead" };
  const tpl = (await waTemplates())[key];
  const why = cannotSend(l, tpl);
  if (why) return { ok: false, message: why };

  const values = waValues(l, key);
  const text = waRender(key, values, tpl!.text);
  // Claim the send first: two clicks or a click during auto-send can never message the same person twice.
  const claim = await one<{ id: number }>(
    `insert into wa_messages (lead_id, direction, template, lang, to_number, status, origin, body)
     values ($1, 'out', $2, $3, $4, 'sending', $5, $6) on conflict do nothing returning id`,
    [l.id, tpl!.name, LANG_CODE[key.endsWith("_pt") ? "pt" : "en"], l.direct_mobile, origin, sealText(text)],
  );
  if (!claim) return { ok: false, message: "Already messaged" };
  try {
    const r = await graph<{ messages?: { id: string }[] }>(`${c.phoneId}/messages`, c.token, {
      method: "POST",
      json: {
        messaging_product: "whatsapp",
        to: digits(l.direct_mobile!),
        type: "template",
        template: { name: tpl!.name, language: { code: LANG_CODE[key.endsWith("_pt") ? "pt" : "en"] }, components: [{ type: "body", parameters: values.map((v) => ({ type: "text", text: v })) }] },
      },
    });
    const wamid = r.messages?.[0]?.id ?? null;
    await q(`update wa_messages set status = 'sent', wa_id = $2, updated_at = now() where id = $1`, [claim.id, wamid]);
    await q(`update leads set wa_sent_at = now(), reached_at = coalesce(reached_at, now()), updated_at = now() where id = $1`, [l.id]);
    await logRun("send", true, `${l.company_name}: WhatsApp message sent (${origin === "auto" ? "auto-send" : "Send button"})`, { lead_id: l.id });
    return { ok: true, message: "Sent" };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    await q(`update wa_messages set status = 'failed', error = $2, updated_at = now() where id = $1`, [claim.id, msg]);
    await logRun("send", false, `${l.company_name}: WhatsApp message failed — ${msg}`, { lead_id: l.id });
    return { ok: false, message: msg };
  }
}

/** Auto-send: every lead that agreed, in a group whose Auto-send is on, within the daily cap. A few per minute. */
export async function autoSendWhatsApp(budgetMs = 15_000): Promise<string> {
  if (!(await waConfigured())) return "not connected";
  const auto = await waAuto();
  const groups = (Object.keys(auto) as WaGroup[]).filter((g) => auto[g]);
  if (!groups.length) return "auto-send off";
  const cap = await waDailyCap();
  const sent24 = Number((await one<{ n: number }>(`select count(*) as n from wa_messages where direction = 'out' and status <> 'failed' and created_at > now() - interval '24 hours'`))?.n ?? 0);
  if (sent24 >= cap) return `daily cap reached (${cap})`;
  const rows = await q<WaLead>(
    `select ${WA_LEAD_COLS} from leads where wa_optin_at is not null and wa_sent_at is null and direct_mobile is not null and status <> 'unsubscribed'
       and not exists (select 1 from wa_messages m where m.lead_id = leads.id and m.direction = 'out' and m.status <> 'failed')
     order by wa_optin_at limit 20`,
  );
  const tpls = await waTemplates();
  const t0 = Date.now();
  let sent = 0;
  for (const l of rows) {
    if (Date.now() - t0 > budgetMs || sent24 + sent >= cap || sent >= 5) break;
    if (!groups.includes(groupOfLead(l))) continue;
    const key = keyOfLead(l);
    if (!key || cannotSend(l, tpls[key])) continue;
    const r = await sendToLead(l.id, "auto");
    if (r.ok) sent++;
  }
  return `${sent} sent`;
}

// ---------------------------------------------------------------------------------------------------------------
// Webhook: delivery receipts and replies

export async function verifySignature(rawBody: string, header: string | null) {
  const appSecret = await secret("WHATSAPP_APP_SECRET");
  if (!appSecret) return true; // optional: without the app secret, receipts are accepted unsigned
  if (!header?.startsWith("sha256=")) return false;
  const want = createHmac("sha256", appSecret).update(rawBody).digest();
  const got = Buffer.from(header.slice(7), "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

const RANK: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
const STOP = /^\s*(stop|unsubscribe|parar|pare|sair|cancelar|descadastrar)\s*[.!]?\s*$/i;

interface WaHook {
  entry?: { changes?: { value?: { statuses?: { id: string; status: string; recipient_id?: string; errors?: { title?: string; message?: string }[] }[]; messages?: { from: string; id: string; type: string; text?: { body?: string }; button?: { text?: string } }[] } }[] }[];
}

export async function handleWebhook(payload: WaHook) {
  for (const e of payload.entry ?? []) {
    for (const ch of e.changes ?? []) {
      const v = ch.value ?? {};
      for (const s of v.statuses ?? []) {
        const row = await one<{ id: number; status: string; lead_id: string }>(`select id, status, lead_id from wa_messages where wa_id = $1`, [s.id]);
        if (!row) continue;
        if ((RANK[s.status] ?? 0) <= (RANK[row.status] ?? 0) && s.status !== "failed") continue;
        const err = s.errors?.[0] ? `${s.errors[0].title ?? ""} ${s.errors[0].message ?? ""}`.trim().slice(0, 300) : null;
        await q(`update wa_messages set status = $2, error = coalesce($3, error), updated_at = now() where id = $1`, [row.id, s.status, err]);
        if (s.status === "failed") {
          await q(`update leads set wa_sent_at = null, updated_at = now() where id = $1`, [row.lead_id]);
          await logRun("send", false, `WhatsApp message not delivered${err ? ` — ${err}` : ""}`, { lead_id: row.lead_id });
        }
      }
      for (const m of v.messages ?? []) {
        const from = digits(m.from);
        const lead = await one<{ id: string; company_name: string }>(
          `select id, company_name from leads where direct_mobile is not null and regexp_replace(direct_mobile, '\\D', '', 'g') = $1 order by wa_sent_at desc nulls last limit 1`,
          [from],
        );
        const text = m.text?.body ?? m.button?.text ?? `(${m.type})`;
        await q(
          `insert into wa_messages (lead_id, direction, wa_id, to_number, status, body) values ($1, 'in', $2, $3, 'received', $4) on conflict (wa_id) do nothing`,
          [lead?.id ?? null, m.id, from, sealText(text)],
        );
        if (!lead) continue;
        const stop = STOP.test(text);
        await q(`update leads set wa_replied_at = now(), ${stop ? "status = 'unsubscribed'," : ""} updated_at = now() where id = $1`, [lead.id]);
        await logRun("inbox", true, stop ? `${lead.company_name}: asked to stop WhatsApp messages — marked do-not-contact` : `${lead.company_name}: replied on WhatsApp`, { lead_id: lead.id });
      }
    }
  }
}
