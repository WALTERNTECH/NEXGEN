export type Category = "court" | "tax" | "debt";

export interface Lead {
  id: string;
  category: Category;
  company_name: string;
  case_name: string;
  case_number: string | null;
  court_name: string | null;
  distress_type: string | null;
  debt_amount_text: string | null;
  debt_amount: number | null;
  creditor_summary: string | null;
  filing_date: string | null;
  insolvency_stage: string | null;
  founder_full_name: string | null;
  founder_first_name?: string | null;
  founder_last_name?: string | null;
  founder_title: string | null;
  founder_source: string | null;
  company_domain?: string | null;
  direct_email: string | null;
  email_status: string | null;
  direct_mobile: string | null;
  linkedin_url: string | null;
  status: string;
  auto_email_sent: boolean;
  contacted_at: string | null;
  last_email_at: string | null;
  followups_sent: number;
  replied_at: string | null;
  unread_replies: number;
  seen_at: string | null;
  cl_url: string | null;
  created_at: string;
  queued: string | null;
  is_historical_backfill: boolean;
  tax_debt: number | null;
  secured_debt: number | null;
  unsecured_debt: number | null;
  priority_debt: number | null;
  liabilities_range: string | null;
  figures_source: string | null;
  judge: string | null;
  trustee: string | null;
  dba: string | null;
  details_checked_at: string | null;
  owner_lookup_note?: string | null;
  source?: string | null;
  biz_city?: string | null;
  biz_state?: string | null;
  biz_address?: string | null;
  country?: string | null;
  currency?: string | null;
  reached_at?: string | null;
  /** The debt has been taken to court to be collected (a lawsuit, or Brazil's execução fiscal). */
  in_court?: boolean | null;
  wa_optin_at?: string | null;
  wa_present?: boolean | null;
  wa_checked_at?: string | null;
  wa_sent_at?: string | null;
  wa_replied_at?: string | null;
  wa_status?: string | null;
  gov_phone_checked_at?: string | null;
  source_seen_at?: string | null;
  /** The debt left the record: paid off (gone from the list) or paid down. */
  cleared_at?: string | null;
  cleared_kind?: "paid_off" | "paid_down" | "in_plan" | null;
  cleared_from?: string | number | null;
  cleared_to?: string | number | null;
  cleared_seen_last?: string | null;
  cleared_note?: string | null;
  /** Brazil: the PGFN quarter in which the debt was first seen gone (2026_trimestre_02). */
  cleared_to_quarter?: string | null;
  /** How close the record's stage is to a bank freeze, seizure or sale (lib/urgency.ts). */
  urgency?: number | null;
  owner_lookup_at?: string | null;
  case_summary?: string | null;
  case_notes?: { date: string | null; no: string | null; text: string }[] | null;
  checks_ok?: boolean;
  phone_line_type?: string | null;
  phone_owner_match?: string | null;
  phone_source?: string | null;
  phone_note?: string | null;
  phone_searching?: boolean;
  checks_at?: string | null;
  checks_failed?: string[] | null;
  contact_confirmed_at?: string | null;
  checks?: CheckResult | null;
}

export interface Check {
  id: string;
  group: "contact" | "case" | "figures";
  label: string;
  ok: boolean;
  detail?: string;
  confirmable?: boolean;
  url?: string;
}
export interface CheckResult {
  ok: boolean;
  figures: boolean;
  checks: Check[];
  failed: string[];
  at: string;
}

const FREE_MAIL = /^(gmail|yahoo|hotmail|outlook|aol|icloud|me|msn|live|comcast|att|verizon|protonmail|proton|gmx|mail|ymail|sbcglobal|bellsouth|cox|charter)\./i;
/** The company's website: the one on record, else the domain of a company email address (not Gmail etc.). */
export function websiteOf(l: Pick<Lead, "company_domain" | "direct_email">) {
  const d = (l.company_domain || l.direct_email?.split("@")[1] || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!d || FREE_MAIL.test(d)) return null;
  return { domain: d, href: `https://${d}` };
}

const COUNTRY: Record<string, string> = { US: "United States", BR: "Brazil" };
/** "Orlando, FL · United States" */
export function placeOf(l: Pick<Lead, "biz_city" | "biz_state" | "country">) {
  const c = String(l.country ?? "US").toUpperCase();
  const local = [l.biz_city, l.biz_state].filter(Boolean).join(", ");
  return [local, COUNTRY[c] ?? c].filter(Boolean).join(" · ");
}

/** Only a mobile can be on WhatsApp. Unknown line type: allowed, but labelled as unchecked. */
/** WhatsApp Web on this number, with no message: it opens the chat, or says the number isn't on WhatsApp. */
export type WaOpen = "page" | "app" | "web";
export const WA_OPEN_LABEL: Record<WaOpen, string> = {
  page: "WhatsApp's page (wa.me)",
  app: "WhatsApp app on this computer",
  web: "WhatsApp Web",
};
/** How numbers are opened for checking — remembered on this device. */
export function waOpenMode(): WaOpen {
  if (typeof window === "undefined") return "page";
  try {
    const v = window.localStorage.getItem("nx_wa_open");
    return v === "app" || v === "web" ? v : "page";
  } catch {
    return "page";
  }
}
export function setWaOpenMode(m: WaOpen) {
  try {
    window.localStorage.setItem("nx_wa_open", m);
  } catch {
    /* private mode: not remembered */
  }
}
export function waCheckLink(phone: string, mode: WaOpen = waOpenMode()) {
  const d = phone.replace(/\D/g, "");
  if (mode === "app") return `whatsapp://send?phone=${d}`;
  if (mode === "web") return `https://web.whatsapp.com/send?phone=${d}`;
  return `https://wa.me/${d}`;
}

export function canWhatsApp(l: Pick<Lead, "direct_mobile" | "phone_line_type">) {
  return Boolean(l.direct_mobile) && !["landline", "voip", "tollfree", "invalid"].includes(String(l.phone_line_type ?? "").toLowerCase());
}
/** Short tag beside a number in the list: whose number it is and what kind of line. */
export function phoneTag(l: Pick<Lead, "direct_mobile" | "phone_line_type" | "phone_owner_match" | "checks_failed" | "founder_title">) {
  if (!l.direct_mobile) return null;
  const t = String(l.phone_line_type ?? "").toLowerCase();
  const pos = String(l.founder_title ?? "").replace(/\s*\(.*$/, "").replace(/\s+—.*$/, "") || "Official";
  // Filed by the company's own official (not stated as the owner): show their position — reach the owner through them.
  if (l.phone_owner_match === "OFFICIAL")
    return { text: (t === "invalid" ? "Invalid · " : "") + pos + (t === "landline" ? " · landline" : ""), tone: t === "invalid" ? "red" : "blue", title: `Filed with the government by the company's ${l.founder_title ?? "official"} — not stated as the owner. Reach the owner through them.` };
  const own = l.phone_owner_match === "CONFIRMED";
  if (t === "invalid") return { text: "Invalid", tone: "red", title: "Not a valid number" };
  if (own && t === "mobile") return { text: "✓ Owner", tone: "green", title: "The government record states this person owns the company. Mobile — can be on WhatsApp." };
  if (own) return { text: t === "landline" ? "✓ Owner · landline" : "✓ Owner", tone: "green", title: "The government record states this person owns the company." };
  return { text: "Unconfirmed", tone: "amber", title: "This number isn't confirmed as the owner's — it may be a company or sales line." };
}

export function phoneLabel(l: Pick<Lead, "direct_mobile" | "phone_line_type" | "phone_owner_match">) {
  if (!l.direct_mobile) return null;
  const t = String(l.phone_line_type ?? "").toLowerCase();
  const own = l.phone_owner_match === "CONFIRMED" ? " · the owner's number on a government filing" : l.phone_owner_match === "OFFICIAL" ? " · filed by the company's official (position shown)" : " · not confirmed as the owner's";
  if (t === "mobile") return { text: "Mobile — can be on WhatsApp" + own, tone: "green" };
  if (t === "landline") return { text: "Landline — call only" + own, tone: "gray" };
  if (t === "voip") return { text: "VoIP line — call only" + own, tone: "gray" };
  if (t === "invalid") return { text: "Not a valid number", tone: "red" };
  return { text: "Line type not checked yet" + own, tone: "amber" };
}

export const CAT_LABEL: Record<Category, string> = { court: "Lawsuits", tax: "Tax Debt", debt: "Commercial Debt" };
export const CAT_NAME: Record<Category, string> = {
  court: "Lawsuits",
  tax: "Tax Debt",
  debt: "Commercial Debt",
};
export const CAT_COLOR: Record<Category, string> = { court: "var(--court)", tax: "var(--tax)", debt: "var(--debt)" };
export const CAT_HEX: Record<Category, string> = { court: "#2a78d6", tax: "#eb6834", debt: "#1baf7a" };
export const CATS: Category[] = ["tax", "debt"];

/**
 * How leads are grouped on screen: debts not taken to court (tax, commercial) and debts that have been taken to court to
 * be collected (lawsuits). Stored categories stay as they are; the group is worked out from the record.
 */
export type Group = "tax" | "debt" | "suit";
export const GROUPS: Group[] = ["tax", "debt", "suit"];
export const GROUP_NAME: Record<Group, string> = { tax: "Tax Debt", debt: "Commercial Debt", suit: "Lawsuits" };
export const GROUP_HINT: Record<Group, string> = {
  tax: "Tax owed to a government, not taken to court",
  debt: "Commercial debt (bank loans), not taken to court",
  suit: "Debts taken to court to be collected — case, court and filing dates",
};
export const GROUP_COLOR: Record<Group, string> = { tax: "var(--tax)", debt: "var(--debt)", suit: "var(--court)" };
/** Tax Debt split by the kind of official record it comes from. */
export type TaxKind = "warrant" | "sales_lien" | "delinquency" | "federal_lien" | "brazil";
export const TAX_KINDS: TaxKind[] = ["warrant", "sales_lien", "delinquency", "federal_lien", "brazil"];
export const TAX_KIND_NAME: Record<TaxKind, string> = {
  warrant: "State tax warrants",
  sales_lien: "State sales & use tax liens",
  delinquency: "State tax delinquency lists",
  federal_lien: "Federal tax liens (IRS)",
  brazil: "Brazil federal debt (PGFN)",
};
export const TAX_KIND_HINT: Record<TaxKind, string> = {
  warrant: "New York State tax warrants filed by the Department of Taxation and Finance",
  sales_lien: "California CDTFA sales & use tax liens (Top 500 list)",
  delinquency: "Published state delinquent-taxpayer lists: California FTB, Delaware, South Dakota, Florida, Wyoming",
  federal_lien: "IRS federal tax liens recorded in Florida",
  brazil: "Federal debt in active collection on Brazil's PGFN open data",
};
export function taxKindOf(l: Pick<Lead, "source">): TaxKind | null {
  const s = l.source ?? "";
  if (s.startsWith("apify_ny")) return "warrant";
  if (s === "cdtfa") return "sales_lien";
  if (s.startsWith("tax_")) return "delinquency";
  if (s === "apify_fl_ftl") return "federal_lien";
  if (s === "pgfn") return "brazil";
  return null;
}

/** Lists that publish no date per company — the date held is the list's own date, not when the debt began. */
export const LIST_DATED = ["tax_fl", "tax_de", "tax_sd", "tax_wy"];
/** What the lead's date means, worded per record. */
export function dateLabel(l: Pick<Lead, "source" | "country" | "in_court">): string {
  if (l.source === "sba") return "Charged off";
  if (l.country === "BR") return "First inscribed";
  if (l.source === "courtlistener") return "Case filed";
  if (LIST_DATED.includes(l.source ?? "")) return "List dated";
  if (l.source === "cdtfa" || l.source === "tax_ca_ftb" || l.source === "apify_fl_ftl") return "Lien filed";
  if ((l.source ?? "").startsWith("apify_ny")) return "Warrant filed";
  return "Filed";
}

export function groupOf(l: Pick<Lead, "category" | "in_court">): Group {
  if (l.in_court) return "suit";
  return l.category === "tax" ? "tax" : "debt";
}

export function daysSince(d: string | null) {
  if (!d) return null;
  return Math.max(0, Math.floor((Date.now() - Date.parse(d)) / 86_400_000));
}

export function fmtDate(d: string | null, withYear = false) {
  if (!d) return "—";
  const dt = new Date(d.length === 10 ? d + "T12:00:00" : d);
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
}

export function ago(d: string | null) {
  if (!d) return "never";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(d)) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function fmtTime(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Digits for wa.me: US numbers without a country code get +1. */
export function waNumber(phone: string) {
  let d = phone.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d.slice(1);
  d = d.replace(/^00/, "");
  if (d.length === 10) return "1" + d;
  return d;
}

export function telHref(phone: string) {
  const d = phone.replace(/[^\d+]/g, "");
  return `tel:${d.startsWith("+") ? d : d.length === 10 ? "+1" + d : "+" + d}`;
}

export function prettyPhone(phone: string) {
  const d = phone.replace(/\D/g, "");
  // Brazil: +55 (DDD) 9XXXX-XXXX / XXXX-XXXX
  if (phone.startsWith("+55") && (d.length === 12 || d.length === 13)) return `+55 (${d.slice(2, 4)}) ${d.slice(4, d.length - 4)}-${d.slice(-4)}`;
  if (d.length === 11 && d.startsWith("1")) return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return phone;
}

export function isNew(l: Lead) {
  return !l.seen_at && !l.is_historical_backfill;
}

/** An amount in the lead's own currency: "$1,234" or "R$ 1.234,56". */
/** US dollars per unit of each currency, from the dashboard feed (lib/fx.ts). */
let FX: Record<string, number> = {};
export function setFx(rates: Record<string, number> | null | undefined) {
  if (rates) FX = rates;
}
/** An amount in US dollars (null when the rate isn't known yet). */
export function toUsd(v: number | string | null | undefined, currency?: string | null): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const c = (currency ?? "USD").toUpperCase();
  if (c === "USD") return n;
  return FX[c] ? n * FX[c] : null;
}

/** On screen every amount is in US dollars; Brazilian ones are converted at the day's rate. */
export function money(v: number | string | null | undefined, currency?: string | null) {
  const n = typeof v === "string" ? Number(v) : v;
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return null;
  const c = (currency ?? "USD").toUpperCase();
  if (c === "USD") return usd(n);
  const d = toUsd(n, c);
  if (d != null) return usd(Math.round(d * 100) / 100);
  return moneyAsFiled(n, c);
}

/** The amount in the currency the record states it in (R$ for Brazil). */
export function moneyAsFiled(v: number | string | null | undefined, currency?: string | null) {
  const n = typeof v === "string" ? Number(v) : v;
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return null;
  const c = (currency ?? "USD").toUpperCase();
  if (c === "USD") return usd(n);
  return new Intl.NumberFormat(c === "BRL" ? "pt-BR" : "en-US", { style: "currency", currency: c, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
}

export function usd(v: number | string | null | undefined) {
  const n = typeof v === "string" ? Number(v) : v;
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return null;
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: n % 1 ? 2 : 0, minimumFractionDigits: n % 1 ? 2 : 0 });
}

export type Tone = "gray" | "green" | "amber" | "red" | "violet" | "blue";

/** Contacted or not — you tick it once you've called or messaged them. */
export function contactState(l: Lead): { label: string; tone: Tone } {
  if (l.reached_at) return { label: "Contacted", tone: "green" };
  return { label: "Not contacted", tone: "gray" };
}

/** Placeholders for the WhatsApp message. */
export const WA_FIELDS = [
  { key: "first_name", help: "The person's first name" },
  { key: "full_name", help: "The person's full name" },
  { key: "position", help: "Their position on the government record" },
  { key: "company", help: "The company's name" },
  { key: "amount", help: "The exact debt, in its own currency" },
  { key: "debt_type", help: "What the debt is (e.g. federal debt in court collection)" },
  { key: "record", help: "The official record it's on" },
  { key: "city", help: "The company's city" },
  { key: "my_name", help: "Your name" },
];
export const DEFAULT_WA =
  "Hello {first_name}, I saw that {company} has {amount} listed as {debt_type} on the {record}. We help companies in this situation negotiate and settle with creditors. Would a short call this week be useful?\n\n{my_name}";

/** The WhatsApp message for one lead, with every placeholder filled. */
export function waMessage(l: Lead, template: string | null | undefined, myName?: string | null) {
  const amount = money(l.debt_amount, l.currency) ?? money(l.tax_debt, l.currency) ?? "a debt";
  const first = (l.founder_first_name ?? l.founder_full_name?.split(" ")[0] ?? "").replace(/^\w/, (c) => c.toUpperCase());
  const vals: Record<string, string> = {
    first_name: first || "there",
    full_name: l.founder_full_name ?? "",
    position: String(l.founder_title ?? "").replace(/\s*\(.*$/, ""),
    company: l.dba || l.company_name,
    amount,
    debt_type: (l.distress_type ?? "a debt").replace(/\s*\(.*\)$/, "").replace(/\s*—\s*still owed$/i, "").toLowerCase(),
    record: (l.figures_source ?? "public record").replace(/\s*\([^()]*\)$/, ""),
    city: l.biz_city ?? "",
    my_name: myName || "",
  };
  return (template || DEFAULT_WA)
    .replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m))
    .replace(/[ \t]+([,.])/g, "$1")
    .replace(/\bI'm\s*[.,]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
/** wa.me link that opens the chat with the lead's message typed in. */
export function waLink(l: Lead, template?: string | null, myName?: string | null) {
  if (!l.direct_mobile) return undefined;
  return `https://wa.me/${waNumber(l.direct_mobile)}?text=${encodeURIComponent(waMessage(l, template, myName))}`;
}

export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const r = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    cache: "no-store",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || `Request failed (${r.status})`);
  return j as T;
}
