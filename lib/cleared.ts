import "server-only";
import { q } from "./db";
import { urgencySql } from "./urgency";

/*
 * Debts that were cleared. The state lists NEXGEN reads are re-published in full, so a company that was on the last
 * list and is gone from the new one has paid or settled. Brazil's are found by the import script (PGFN quarter against
 * quarter) and written to the same columns.
 */

const fmt = (v: number, currency = "USD") =>
  currency === "BRL"
    ? "R$ " + v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

/**
 * After a full, successful read of one list: the leads seen on the previous read and missing now.
 * `all` is every company on the new list (including those under NEXGEN's minimum), keyed like the leads.
 * Returns how many were marked.
 */
export async function markCleared(opts: {
  source: string;
  label: string;
  all: { key: string; amount: number }[];
  prevAt: string | null | undefined;
  prevRows: number | null | undefined;
  rows: number;
  startedAt: Date;
}): Promise<number> {
  const { source, label, all, prevAt, startedAt } = opts;
  if (!prevAt || !all.length) return 0;
  // A short read (a page that failed, a file cut off) would look like hundreds of payments: skip it.
  if (opts.prevRows && opts.rows < opts.prevRows * 0.7) return 0;
  const now = new Map(all.map((r) => [r.key, r.amount]));
  // Top-N lists drop a company when bigger debtors push it out; one owing more than the list's smallest entry can't be.
  const listMin = Math.min(...all.map((r) => r.amount).filter((v) => v > 0));
  const gone = await q<{ id: string; external_case_id: string; amount: string | null; source_seen_at: string; currency: string | null }>(
    `select id, external_case_id, coalesce(nullif(debt_amount, 0), tax_debt)::text as amount, source_seen_at, currency from leads
     where source = $1 and cleared_at is null and source_seen_at >= $2::timestamptz - interval '2 hours' and source_seen_at < $3`,
    [source, prevAt, startedAt.toISOString()],
  );
  // A list that shares under half its companies with the last read is a different list (a new edition, a new
  // selection), not a list of payments: mark nothing. (Companies new on this list are left out of the count.)
  if (!gone.length) return 0;
  const lastAll = await q<{ n: string; kept: string }>(
    `select count(*)::text as n, count(*) filter (where source_seen_at >= $3)::text as kept from leads
     where source = $1 and created_at < $3 and source_seen_at >= $2::timestamptz - interval '2 hours'`,
    [source, prevAt, startedAt.toISOString()],
  );
  const lastN = Number(lastAll[0]?.n ?? 0);
  if (lastN && Number(lastAll[0]?.kept ?? 0) / lastN < 0.5) return 0;
  let marked = 0;
  for (const l of gone) {
    const before = Number(l.amount ?? 0);
    if (!(before > 0)) continue;
    const after = now.get(l.external_case_id);
    let kind: "paid_off" | "paid_down", to: number, note: string;
    if (after == null) {
      if (Number.isFinite(listMin) && before < listMin) continue; // may only have been pushed off the list
      kind = "paid_off";
      to = 0;
      note = `Gone from the ${label}. Last listed on ${day(l.source_seen_at)} owing ${fmt(before, l.currency ?? "USD")}; not on the list published by ${day(startedAt)}.`;
    } else {
      if (!(after < before)) continue;
      kind = "paid_down";
      to = after;
      note = `Paid down on the ${label}: ${fmt(before, l.currency ?? "USD")} on ${day(l.source_seen_at)}, ${fmt(after, l.currency ?? "USD")} on ${day(startedAt)} (${fmt(before - after, l.currency ?? "USD")} paid).`;
    }
    await q(
      `update leads set cleared_at = now(), cleared_kind = $2, cleared_from = $3, cleared_to = $4, cleared_seen_last = $5, cleared_note = $6, urgency = 0, urgency_at = now()
       where id = $1`,
      [l.id, kind, before, to, l.source_seen_at, note],
    );
    marked++;
  }
  return marked;
}

/** Rank leads whose record changed since they were last ranked. */
export async function rankUrgency(limit = 5000): Promise<string> {
  const rows = await q<{ n: string }>(
    `with u as (select id, ${urgencySql()} as score from leads where urgency_at is null or urgency_at < updated_at limit ${Number(limit) || 5000})
     , w as (update leads l set urgency = u.score, urgency_at = now() from u where l.id = u.id returning 1)
     select count(*)::text as n from w`,
  );
  const n = Number(rows[0]?.n ?? 0);
  return n ? `${n} ranked` : "up to date";
}
