import "server-only";
import { GOV_PHONE_SOURCES } from "./phones";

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

export const GROUP_SQL: Record<string, string> = {
  tax: `(category = 'tax' and not ${IN_COURT})`,
  debt: `(category = 'debt' and not ${IN_COURT})`,
  suit: IN_COURT,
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
  wa_unchecked: `wa_present is null and coalesce(lower(phone_line_type), '') not in ('landline','voip','tollfree','invalid')`,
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
export const LEAD_ORDER = `(case when source in ('tax_fl','tax_de','tax_sd','tax_wy') then null else filing_date end) desc nulls last, filing_date desc nulls last, created_at desc, id`;
