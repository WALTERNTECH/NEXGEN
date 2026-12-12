"use client";

import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/Skeleton";
import { useFeed } from "@/components/feed";
import { clearedWhen } from "@/components/Standing";
import { Phone } from "@/components/LeadList";
import { money, moneyAsFiled, placeOf, toUsd, type Lead } from "@/components/util";

type How = "all" | "paid_off" | "in_plan" | "paid_down";
const HOW: { id: How; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "" },
  { id: "paid_off", label: "Paid off", hint: "Gone from the list: nothing left owing" },
  { id: "in_plan", label: "Payment plan", hint: "Moved out of active collection into an installment plan" },
  { id: "paid_down", label: "Paid down", hint: "Still listed, for a smaller amount" },
];
const HOW_NAME: Record<string, string> = { paid_off: "Paid off", in_plan: "Payment plan", paid_down: "Paid down" };

type Resp = { leads: Lead[]; total: number; counts: Record<string, number>; before: Record<string, number>; now: Record<string, number> };
const PAGE = 100;

/** Dollars, with the record's own amount (R$) under it. */
function Amount({ v, c }: { v: number | string | null | undefined; c?: string | null }) {
  const d = money(v, c);
  if (!d) return <span className="muted">—</span>;
  const f = (c ?? "USD").toUpperCase() !== "USD" ? moneyAsFiled(v, c) : null;
  return (
    <>
      <div className="num">{d}</div>
      {f && <div className="small muted num">{f}</div>}
    </>
  );
}

/**
 * Companies that had these debts and cleared them — kept apart from the leads, who still owe. For each: what it owed,
 * what it owes now, how the debt was cleared, and when (between the last list that still had it and the first without).
 */
export default function ClearedPage() {
  const { feed, openLead, search } = useFeed();
  const [how, setHow] = useState<How>("all");
  const [data, setData] = useState<Resp | null>(null);
  const [more, setMore] = useState(false);
  const term = search.trim();
  const query = useCallback((offset: number) => `/api/leads/list?view=cleared&filter=${how}&q=${encodeURIComponent(term)}&limit=${PAGE}&offset=${offset}`, [how, term]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetch(query(0), { cache: "no-store" })
        .then((r) => r.json())
        .then((r: Resp) => live && setData(r))
        .catch(() => {});
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const loadMore = async () => {
    if (!data) return;
    setMore(true);
    try {
      const r = (await (await fetch(query(data.leads.length), { cache: "no-store" })).json()) as Resp;
      setData((p) => (p ? { ...p, leads: [...p.leads, ...r.leads.filter((x) => !p.leads.some((y) => y.id === x.id))] } : p));
    } finally {
      setMore(false);
    }
  };

  if (!feed || !data) return <Skeleton />;
  const usdSum = (m: Record<string, number>) => Object.entries(m ?? {}).reduce((s, [c, v]) => s + (toUsd(v, c) ?? 0), 0);
  const before = money(Math.round(usdSum(data.before)), "USD");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Cleared</h1>
          <p>
            {`${data.total.toLocaleString()} compan${data.total === 1 ? "y" : "ies"} that had these debts and cleared them${before ? ` · ${before} owed before clearing` : ""}. `}
            Not leads: they no longer owe. Amounts in US dollars, the record&apos;s own amount under each.
          </p>
        </div>
      </div>

      <div className="chips" style={{ marginBottom: 10 }}>
        {HOW.map((h) => (
          <button key={h.id} className={`chip ${how === h.id ? "on" : ""}`} onClick={() => setHow(h.id)} title={h.hint || undefined}>
            {h.label} ({(data.counts[h.id] ?? 0).toLocaleString()})
          </button>
        ))}
      </div>

      {!data.leads.length ? (
        <div className="card empty">No cleared debts{term ? " match the search" : " yet"}.</div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Owed before</th>
                  <th>Owed now</th>
                  <th>How</th>
                  <th>When</th>
                  <th>What happened</th>
                </tr>
              </thead>
              <tbody>
                {data.leads.map((l) => (
                  <tr key={l.id} onClick={() => openLead(l.id)}>
                    <td style={{ maxWidth: 260 }}>
                      <div className="co">{l.company_name}</div>
                      <div className="small muted">{placeOf(l)}</div>
                      {l.founder_full_name && <div className="small">{l.founder_full_name}</div>}
                      <Phone l={l} />
                    </td>
                    <td>
                      <Amount v={l.cleared_from} c={l.currency} />
                    </td>
                    <td>{l.cleared_kind === "paid_down" ? <Amount v={l.cleared_to} c={l.currency} /> : l.cleared_kind === "in_plan" ? <span className="small">In a payment plan</span> : <span className="small">Nothing listed</span>}</td>
                    <td>
                      <span className="pill green">{HOW_NAME[l.cleared_kind ?? ""] ?? "Cleared"}</span>
                    </td>
                    <td className="small">{clearedWhen(l) ?? "—"}</td>
                    <td className="small" style={{ maxWidth: 380, whiteSpace: "normal" }}>
                      {l.cleared_note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="lead-cards">
            {data.leads.map((l) => (
              <div key={l.id} className="lead-card" onClick={() => openLead(l.id)}>
                <div className="co">{l.company_name}</div>
                <div className="small muted">{placeOf(l)}</div>
                <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="pill green">{HOW_NAME[l.cleared_kind ?? ""] ?? "Cleared"}</span>
                  <span className="small">{clearedWhen(l)}</span>
                </div>
                <div className="small">
                  Owed {money(l.cleared_from, l.currency) ?? "—"}
                  {(l.currency ?? "USD").toUpperCase() !== "USD" && moneyAsFiled(l.cleared_from, l.currency) ? ` (${moneyAsFiled(l.cleared_from, l.currency)})` : ""}
                  {l.cleared_kind === "paid_down" ? ` → now ${money(l.cleared_to, l.currency)}` : ""}
                </div>
                <div className="small">{l.cleared_note}</div>
                <Phone l={l} />
              </div>
            ))}
          </div>

          {data.leads.length < data.total && (
            <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
              <button className="btn" onClick={loadMore} disabled={more}>
                {more ? "Loading…" : `Show more (${(data.total - data.leads.length).toLocaleString()} left)`}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
