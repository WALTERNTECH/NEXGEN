import { q, one } from "@/lib/db";
import { LEAD_COLS } from "@/lib/leads";
import { FILTER_SQL, GROUP_SQL, KIND_SQL, LEAD_ORDER, ROLE_SQL, viewWhere } from "@/lib/leadQuery";
import { json } from "../../_util";

export const dynamic = "force-dynamic";

/**
 * One page of leads for the Leads page, filtered on the server: group (tax / commercial debt / lawsuits), kind of tax
 * record, filter chip and search. Also returns every count the tabs and chips show, and the totals owed.
 */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const limit = Math.min(500, Math.max(1, Number(u.get("limit")) || 100));
  const offset = Math.max(0, Number(u.get("offset")) || 0);
  const ids = u.get("ids"); // for the run modals: every matching lead's id
  const { params, filtered, inKind, shown } = await viewWhere(u);

  if (ids) {
    // ids=check: mobiles not yet checked on WhatsApp (for the check run); otherwise mobiles not yet contacted.
    const which = ids === "check" ? FILTER_SQL.wa_unchecked : `reached_at is null and ${FILTER_SQL.whatsapp}`;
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
    q<{ currency: string; owed: string; n: string; to_send: string; to_check: string; to_message: string }>(
      `select coalesce(currency, 'USD') as currency, sum(coalesce(nullif(debt_amount, 0), tax_debt, 0)) as owed, count(*) as n,
              count(*) filter (where reached_at is null and ${FILTER_SQL.whatsapp}) as to_send,
              count(*) filter (where ${FILTER_SQL.wa_unchecked}) as to_check,
              count(*) filter (where wa_present is true and reached_at is null) as to_message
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
    to_message: sums.reduce((s, r) => s + Number(r.to_message), 0),
    owed: Object.fromEntries(sums.map((r) => [r.currency, Number(r.owed)])),
    counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, Number(v)])),
    roles: Object.fromEntries(Object.entries(roles ?? {}).map(([k, v]) => [k, Number(v)])),
    kinds: Object.fromEntries(Object.entries(kinds ?? {}).map(([k, v]) => [k, Number(v)])),
  });
}
