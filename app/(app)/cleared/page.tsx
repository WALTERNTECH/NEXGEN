"use client";

import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/Skeleton";
import { useFeed } from "@/components/feed";
import { LeadList } from "@/components/LeadList";
import { money, toUsd, type Lead } from "@/components/util";

type How = "all" | "urgent" | "paid_off" | "in_plan" | "paid_down";
const HOW: { id: How; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "Most urgent first" },
  { id: "urgent", label: "Most urgent", hint: "Debts that had reached a seizure, an auction, a court summons or a tax warrant" },
  { id: "paid_off", label: "Paid off", hint: "Gone from the list: nothing left owing" },
  { id: "in_plan", label: "Payment plan", hint: "Moved out of active collection into an installment plan" },
  { id: "paid_down", label: "Paid down", hint: "Still listed, for a smaller amount" },
];

type Resp = { leads: Lead[]; total: number; counts: Record<string, number>; before: Record<string, number>; now: Record<string, number> };
const PAGE = 100;

/**
 * Companies that had these debts and cleared them, laid out like the Leads list: amounts in dollars (the record's
 * own amount under each), how and when the debt was cleared on every row. Open one for the full story.
 */
export default function ClearedPage() {
  const { feed, search } = useFeed();
  const [how, setHow] = useState<How>("all");
  const [data, setData] = useState<Resp | null>(null);
  const [more, setMore] = useState(false);
  const term = search.trim();
  const query = useCallback((offset: number) => `/api/leads/list?view=cleared&filter=${how}&q=${encodeURIComponent(term)}&limit=${PAGE}&offset=${offset}`, [how, term]);
  const tickStamp = feed?.lastTick ?? null;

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
  }, [query, tickStamp]);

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
          <p>{`${data.total.toLocaleString()} compan${data.total === 1 ? "y" : "ies"} that had these debts and cleared them${before ? ` · ${before} owed before clearing` : ""}`}</p>
        </div>
      </div>

      <div className="chips" style={{ marginBottom: 10 }}>
        {HOW.map((h) => (
          <button key={h.id} className={`chip ${how === h.id ? "on" : ""}`} onClick={() => setHow(h.id)} title={h.hint || undefined}>
            {h.label} ({(data.counts[h.id] ?? 0).toLocaleString()})
          </button>
        ))}
      </div>

      <div className="card" style={{ overflow: "visible" }}>
        <LeadList
          leads={data.leads}
          cleared
          empty={
            <>
              <b>Nothing here</b>
              {term ? `No cleared company matches “${search}”.` : "No cleared debts yet."}
            </>
          }
        />
      </div>
      {data.leads.length < data.total && (
        <div className="row" style={{ justifyContent: "center", margin: "14px 0" }}>
          <button className="btn" onClick={loadMore} disabled={more}>
            {more ? "Loading…" : `Show more (${data.leads.length.toLocaleString()} of ${data.total.toLocaleString()})`}
          </button>
        </div>
      )}
    </>
  );
}
