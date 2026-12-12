import "server-only";
import { GOV_PHONE_SOURCES } from "./phones";
import { getSettings } from "./config";
import { URGENT_MIN } from "./urgency";

/*
 * Which leads NEXGEN shows, and how the Leads page filters them — in SQL, so 20,000+ leads never have to travel to the
 * browser at once.
 */

/** A lead NEXGEN shows: tax or commercial debt, exact figures, and a number from a government record. */
export function completeWhere(individualMin: number) {
  const FIGURES = `(coalesce(debt_amount, 0) > 0 or (category = 'tax' and coalesce(tax_debt, 0) > 0) or auto_email_sent or replied_at is not null)`;
  const GOV_OWNER = `(phone_source in (${GOV_PHONE_SOURCES.map((s) => `'${s}'`).join(",")}) and phone_owner_match in ('CONFIRMED','OFFICIAL'))`;
  return `category in ('tax', 'debt') and direct_mobile is not null and ${GOV_OWNER} and ${FIGURES} and (not is_individual or coalesce(debt_amount, 0) >= ${Number(individualMin) || 5000})`;
}

/** Taken to court to be collected: a lawsuit, or Brazil's execução fiscal. */
export const IN_COURT = `(coalesce(source, '') = 'courtlistener' or coalesce((raw->>'in_court')::boolean, false))`;

/** Still owed, by kind; "cleared" holds the companies whose debt left the record (paid off, or paid down). */
export const GROUP_SQL: Record<string, string> = {
  tax: `(cleared_at is null and category = 'tax' and not ${IN_COURT})`,
  debt: `(cleared_at is null and category = 'debt' and not ${IN_COURT})`,
  suit: `(cleared_at is null and ${IN_COURT})`,
  cleared: `cleared_at is not null`,
};
export const KIND_SQL: Record<string, string> = {
  warrant: `source like 'apify_ny%'`,
  sales_lien: `source = 'cdtfa'`,
  delinquency: `source like 'tax\\_%'`,
  federal_lien: `source = 'apify_fl_ftl'`,
  brazil: `source = 'pgfn'`,
};
export const FILTER_SQL: Record<string, string> = {
  new: `seen_at is null and not is_historical_backfill`,
  not_contacted: `reached_at is null`,
  contacted: `reached_at is not null`,
  agreed: `wa_optin_at is not null`,
  wa_sent: `wa_sent_at is not null`,
  owner: `phone_owner_match = 'CONFIRMED'`,
  on_whatsapp: `wa_present is true`,
  // Mobiles not checked yet (landlines, VoIP and toll-free numbers are never sent to the checker: they'd use up credit).
  wa_unchecked: `wa_present is null and direct_mobile is not null and coalesce(lower(phone_line_type), '') not in ('landline','voip','tollfree','invalid')`,
  not_on_whatsapp: `wa_present is false`,
  // Closest to a bank freeze, seizure or sale (lib/urgency.ts); listed most urgent first.
  urgent: `cleared_at is null and coalesce(urgency, 0) >= ${URGENT_MIN}`,
  whatsapp: `coalesce(lower(phone_line_type), '') not in ('landline','voip','tollfree','invalid')`,
  us: `coalesce(country, 'US') = 'US'`,
  br: `country = 'BR'`,
};

// Postgres word boundaries are \m (start) and \M (end).
const CEO_RE = String.raw`(\mceo\M|chief executive|\mpres(ident|idente)?\M)`;
const OFFICER_RE = String.raw`(officer|diretor|director|administrador|administrator|manager|gerente|secretary|treasurer|\mcfo\M|\mcoo\M|official|principal)`;
/** The filed position of the person on the record, in four groups (owner first: the record states they own it). */
export const ROLE_SQL: Record<string, string> = {
  owner: `phone_owner_match = 'CONFIRMED'`,
  ceo: `phone_owner_match <> 'CONFIRMED' and coalesce(founder_title, '') ~* '${CEO_RE}'`,
  officer: `phone_owner_match <> 'CONFIRMED' and coalesce(founder_title, '') !~* '${CEO_RE}' and coalesce(founder_title, '') ~* '${OFFICER_RE}'`,
  other: `phone_owner_match <> 'CONFIRMED' and coalesce(founder_title, '') !~* '${CEO_RE}' and coalesce(founder_title, '') !~* '${OFFICER_RE}'`,
};

/** Newest record first; lists that publish no date per company go after dated records. */
/** The urgent view: nearest to the next enforcement step, then the most owed. */
export const URGENT_ORDER = `coalesce(urgency, 0) desc, coalesce(nullif(debt_amount, 0), tax_debt, 0) desc, id`;

export const LEAD_ORDER = `(case when source in ('tax_fl','tax_de','tax_sd','tax_wy') then null else filing_date end) desc nulls last, filing_date desc nulls last, created_at desc, id`;

/**
 * The Leads page's current view as SQL, from its query string (group, kind, role, filter chip, search): shared by the
 * list and by the runs that act on "every lead in this view" (the WhatsApp check).
 */
export async function viewWhere(u: URLSearchParams) {
  const st = await getSettings();
  const group = u.get("group") ?? "all";
  const kind = u.get("kind") ?? "all";
  const filter = u.get("filter") ?? "all";
  const role = u.get("role") ?? "all";
  const term = (u.get("q") ?? "").trim().slice(0, 100);
  const params: unknown[] = [];
  const conds = [completeWhere(st.individual_min_amount)];
  if (FILTER_SQL[filter]) conds.push(FILTER_SQL[filter]);
  if (term) {
    params.push(`%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
    const p = `$${params.length}`;
    conds.push(`(company_name ilike ${p} or dba ilike ${p} or founder_full_name ilike ${p} or direct_mobile ilike ${p} or case_number ilike ${p} or case_name ilike ${p} or court_name ilike ${p} or raw->>'cnpj_fmt' ilike ${p})`);
  }
  const filtered = conds.join(" and ");
  const inGroup = GROUP_SQL[group] ? `${filtered} and ${GROUP_SQL[group]}` : filtered;
  const inKind = group === "tax" && KIND_SQL[kind] ? `${inGroup} and ${KIND_SQL[kind]}` : inGroup;
  const shown = ROLE_SQL[role] ? `${inKind} and (${ROLE_SQL[role]})` : inKind;
  const order = filter === "urgent" || u.get("sort") === "urgency" ? URGENT_ORDER : LEAD_ORDER;
  return { params, filtered, inKind, shown, order };
}
