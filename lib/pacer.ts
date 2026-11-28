import "server-only";
import { getSettings, pacerLogin, secret, setSetting, getSetting } from "./config";
import { q, one } from "./db";
import { logRun } from "./runs";

/*
 * Exact figures for Courts and Commercial Debt lawsuits are inside one court filing — the bankruptcy schedules'
 * summary, or the lawsuit's complaint. CourtListener only has a filing's text once someone has bought it from PACER.
 * With your PACER login saved in Settings, NEXGEN buys just that one filing through CourtListener's RECAP Fetch
 * (PACER charges $0.10 a page, never more than $3 a document, and waives bills of $30 or less a quarter),
 * then reads the exact figures from it. Only for leads whose contact already passed every check, within your monthly budget.
 */

const FETCH = "https://www.courtlistener.com/api/rest/v4/recap-fetch/";
const estCost = (pages: number | null | undefined) => (pages && pages > 0 ? Math.min(3, Math.round(pages * 10) / 100) : 3);

export async function pacerSpentThisMonth(): Promise<number> {
  const r = await one<{ s: string | null }>(`select sum(est_cost) as s from pacer_buys where status <> 'failed' and created_at >= date_trunc('month', now())`);
  return Number(r?.s ?? 0);
}

async function token() {
  return secret("COURTLISTENER_API_KEY");
}

/** Follow up on earlier purchases, then buy the next filings that hold missing figures. */
export async function buyFigures(budgetMs = 6_000): Promise<string> {
  const t0 = Date.now();
  const login = await pacerLogin();
  const tk = await token();
  if (!login || !tk) return "no PACER login";
  const out: string[] = [];

  // 1. Earlier purchases: when a filing has arrived, the lead is re-read right away.
  const open = await q<{ id: string; lead_id: string | null; request_id: string | null; created_at: string }>(
    `select id, lead_id, request_id, created_at from pacer_buys where status = 'requested' order by created_at limit 5`,
  );
  for (const b of open) {
    if (Date.now() - t0 > budgetMs) break;
    let st: number | null = null;
    let msg = "";
    if (b.request_id) {
      try {
        const r = await fetch(`${FETCH}${b.request_id}/`, { headers: { Authorization: `Token ${tk}` }, signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const j = (await r.json()) as { status?: number; message?: string };
          st = j.status ?? null;
          msg = j.message ?? "";
        }
      } catch {
        /* checked again next minute */
      }
    }
    const old = Date.now() - Date.parse(b.created_at) > 15 * 60_000;
    if (st === 2 || (st === null && old)) {
      await q(`update pacer_buys set status = 'done', done_at = now() where id = $1`, [b.id]);
      if (b.lead_id) await q(`update leads set details_checked_at = null where id = $1`, [b.lead_id]);
      out.push("1 filing arrived");
    } else if (st === 3 || st === 6 || st === 7) {
      await q(`update pacer_buys set status = 'failed', error = $2, done_at = now() where id = $1`, [b.id, msg.slice(0, 400) || `PACER fetch status ${st}`]);
      await logRun("enrich", false, `PACER purchase failed: ${msg || `status ${st}`}`);
      if (/login|password|credential/i.test(msg)) await setSetting("pacer_error", { at: new Date().toISOString(), message: msg.slice(0, 300) });
    }
  }
  // A bought filing's text can take a few minutes to be readable: re-read those leads every 10 minutes for 3 hours.
  await q(
    `update leads set details_checked_at = null where id in (
       select b.lead_id from pacer_buys b join leads l on l.id = b.lead_id
       where b.status = 'done' and b.done_at > now() - interval '3 hours' and l.debt_amount is null and l.details_checked_at < now() - interval '10 minutes')`,
  );

  // 2. New purchases, within the monthly budget.
  const s = await getSettings();
  if (s.pacer_monthly_budget <= 0) return out.join("; ") || "budget is $0";
  if (await getSetting("pacer_error")) return "PACER login needs attention (Settings → Court documents)";
  let spent = await pacerSpentThisMonth();
  const want = await q<{ id: string; company_name: string; figures_doc: { id: number; pages: number | null; title: string } }>(
    `select l.id, l.company_name, l.figures_doc from leads l
     where l.figures_doc is not null and l.debt_amount is null and l.direct_email is not null and l.source = 'courtlistener'
       and l.category in ('court','debt') and l.status <> 'unsubscribed'
       and l.checks is not null
       and not exists (select 1 from jsonb_array_elements(l.checks->'checks') c where c->>'group' = 'contact' and (c->>'ok')::boolean = false)
       and not exists (select 1 from pacer_buys b where b.recap_document = (l.figures_doc->>'id')::bigint and b.status <> 'failed')
       and (select count(*) from pacer_buys b where b.lead_id = l.id) < 3
     order by l.filing_date desc nulls last limit 3`,
  );
  for (const l of want) {
    if (Date.now() - t0 > budgetMs) break;
    const cost = estCost(l.figures_doc.pages);
    if (spent + cost > s.pacer_monthly_budget) {
      out.push(`monthly budget ($${s.pacer_monthly_budget}) reached`);
      break;
    }
    const form = new URLSearchParams({ request_type: "2", recap_document: String(l.figures_doc.id), pacer_username: login.username, pacer_password: login.password });
    let requestId: string | null = null;
    let err: string | null = null;
    try {
      const r = await fetch(FETCH, {
        method: "POST",
        headers: { Authorization: `Token ${tk}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      const j = (await r.json().catch(() => ({}))) as { id?: number | string; detail?: string; message?: string } & Record<string, unknown>;
      if (r.ok && j.id !== undefined) requestId = String(j.id);
      else err = String(j.detail ?? j.message ?? JSON.stringify(j)).slice(0, 300) || `HTTP ${r.status}`;
    } catch (e) {
      err = (e as Error).message;
    }
    await q(
      `insert into pacer_buys (lead_id, recap_document, request_id, kind, pages, est_cost, status, error, done_at)
       values ($1, $2, $3, 'figures', $4, $5, $6, $7, case when $6 = 'failed' then now() end) on conflict do nothing`,
      [l.id, l.figures_doc.id, requestId, l.figures_doc.pages, requestId ? cost : 0, requestId ? "requested" : "failed", err],
    );
    if (requestId) {
      spent += cost;
      await logRun("enrich", true, `Bought "${l.figures_doc.title}" for ${l.company_name} from PACER (about $${cost.toFixed(2)}) to read its exact figures`, { lead_id: l.id });
      out.push(`bought 1 filing`);
    } else {
      await logRun("enrich", false, `PACER purchase for ${l.company_name} refused: ${err}`);
      break;
    }
  }
  return out.join("; ") || "nothing to buy";
}
