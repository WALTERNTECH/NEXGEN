import { q, one } from "@/lib/db";
import { getSettings } from "@/lib/config";
import { LEAD_COLS } from "@/lib/leads";
import { completeWhere, FILTER_SQL, GROUP_SQL, KIND_SQL, LEAD_ORDER, ROLE_SQL } from "@/lib/leadQuery";
import { json } from "../../_util";
import { lobMode, mailableSql } from "@/lib/letters";

export const dynamic = "force-dynamic";

/**
 * One page of leads for the Leads page, filtered on the server: group (tax / commercial debt / lawsuits), kind of tax
 * record, filter chip and search. Also returns every count the tabs and chips show, and the totals owed.
 */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const st = await getSettings();
  const base = completeWhere(st.individual_min_amount);
  const group = u.get("group") ?? "all";
  const kind = u.get("kind") ?? "all";
  const filter = u.get("filter") ?? "all";
  const role = u.get("role") ?? "all";
  const term = (u.get("q") ?? "").trim().slice(0, 100);
  const limit = Math.min(500, Math.max(1, Number(u.get("limit")) || 100));
  const offset = Math.max(0, Number(u.get("offset")) || 0);
  const ids = u.get("ids"); // for the send run: every matching lead's id
  const mailable = mailableSql(await lobMode());

  const params: unknown[] = [];
  const conds = [base];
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

  if (ids) {
    // ids=check: mobiles not yet checked on WhatsApp (for the check run); otherwise mobiles not yet contacted.
    const which = ids === "check" ? FILTER_SQL.wa_unchecked : ids === "letter" ? mailable : `reached_at is null and ${FILTER_SQL.whatsapp}`;
    const rows = await q<{ id: string }>(`select id from leads where ${shown} and ${which} order by ${LEAD_ORDER} limit 5000`, params);
    return json({ ids: rows.map((r) => r.id) });
  }

  // rows=1 (Show more): just the next page — the counts are already on screen.
  if (u.get("rows") === "1") {
    const leads = await q(`select ${LEAD_COLS} from leads where ${shown} order by ${LEAD_ORDER} limit ${limit} offset ${offset}`, params);
    return json({ leads, offset });
  }

  const [leads, counts, kinds, sums, roles] = await Promise.all([
    q(`select ${LEAD_COLS} from leads where ${shown} order by ${LEAD_ORDER} limit ${limit} offset ${offset}`, params),
    one<Record<string, string>>(
      `select count(*) as "all", ${Object.entries(GROUP_SQL)
        .map(([g, sql]) => `count(*) filter (where ${sql}) as ${g}`)
        .join(", ")}, count(*) filter (where seen_at is null and not is_historical_backfill) as unseen
       from leads where ${filtered}`,
      params,
    ),
    one<Record<string, string>>(
      `select ${Object.entries(KIND_SQL)
        .map(([k, sql]) => `count(*) filter (where ${sql}) as ${k}`)
        .join(", ")} from leads where ${filtered} and ${GROUP_SQL.tax}`,
      params,
    ),
    q<{ currency: string; owed: string; n: string; to_send: string; to_check: string; to_letter: string }>(
      `select coalesce(currency, 'USD') as currency, sum(coalesce(nullif(debt_amount, 0), tax_debt, 0)) as owed, count(*) as n,
              count(*) filter (where reached_at is null and ${FILTER_SQL.whatsapp}) as to_send,
              count(*) filter (where ${FILTER_SQL.wa_unchecked}) as to_check,
              count(*) filter (where ${mailable}) as to_letter
       from leads where ${shown} group by 1`,
      params,
    ),
    one<Record<string, string>>(
      `select ${Object.entries(ROLE_SQL)
        .map(([k, sql]) => `count(*) filter (where ${sql}) as ${k}`)
        .join(", ")} from leads where ${inKind}`,
      params,
    ),
  ]);
  const total = sums.reduce((s, r) => s + Number(r.n), 0);
  return json({
    leads,
    total,
    offset,
    to_send: sums.reduce((s, r) => s + Number(r.to_send), 0),
    to_check: sums.reduce((s, r) => s + Number(r.to_check), 0),
    to_letter: sums.reduce((s, r) => s + Number(r.to_letter), 0),
    owed: Object.fromEntries(sums.map((r) => [r.currency, Number(r.owed)])),
    counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, Number(v)])),
    roles: Object.fromEntries(Object.entries(roles ?? {}).map(([k, v]) => [k, Number(v)])),
    kinds: Object.fromEntries(Object.entries(kinds ?? {}).map(([k, v]) => [k, Number(v)])),
  });
}
