"use client";
import { Skeleton } from "@/components/Skeleton";

import { useEffect, useMemo, useState } from "react";
import { useFeed } from "@/components/feed";
import { LeadList } from "@/components/LeadList";
import { TemplateBuilder } from "@/components/TemplateBuilder";
import { IDownload } from "@/components/icons";
import { SendRun } from "@/components/SendRun";
import { GROUPS, GROUP_NAME, GROUP_COLOR, GROUP_HINT, groupOf, type Group, TAX_KINDS, TAX_KIND_NAME, TAX_KIND_HINT, taxKindOf, type TaxKind } from "@/components/util";
import { api, CAT_COLOR, CAT_LABEL, CAT_NAME, CATS, contactState, isNew, usd, type Category, type Lead , money, canWhatsApp } from "@/components/util";

type Filter = "all" | "new" | "not_contacted" | "contacted" | "agreed" | "wa_sent" | "owner" | "whatsapp" | "us" | "br";
type Source = "all" | "incoming" | "backfill";

const FILTERS: { id: Filter; label: string; test: (l: Lead) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "new", label: "New", test: isNew },
  { id: "not_contacted", label: "Not contacted", test: (l) => !l.reached_at },
  { id: "contacted", label: "Contacted", test: (l) => Boolean(l.reached_at) },
  { id: "agreed", label: "Agreed to WhatsApp", test: (l) => Boolean(l.wa_optin_at) },
  { id: "wa_sent", label: "WhatsApp sent", test: (l) => Boolean(l.wa_sent_at) },
  { id: "owner", label: "Owner stated", test: (l) => l.phone_owner_match === "CONFIRMED" },
  { id: "whatsapp", label: "WhatsApp-able", test: (l) => canWhatsApp(l) },
  { id: "us", label: "United States", test: (l) => (l.country ?? "US") === "US" },
  { id: "br", label: "Brazil", test: (l) => l.country === "BR" },
];

function csv(leads: Lead[]) {
  const cols: (keyof Lead)[] = [
    "category", "company_name", "dba", "distress_type", "debt_amount", "tax_debt", "secured_debt", "unsecured_debt", "liabilities_range",
    "filing_date", "insolvency_stage", "founder_full_name", "founder_title", "direct_email", "direct_mobile", "linkedin_url", "case_number",
    "court_name", "judge", "trustee", "creditor_summary", "is_historical_backfill", "cl_url",
  ];
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = leads.map((l) => [...cols.map((c) => esc(c === "category" ? GROUP_NAME[groupOf(l)] : l[c])), esc(contactState(l).label)].join(","));
  return [[...cols, "outreach"].join(","), ...rows].join("\n");
}

function Backfill() {
  const { feed, toast, refresh } = useFeed();
  const job = feed?.backfill;
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10));
  const [cats, setCats] = useState<Category[]>([...CATS]);
  const [busy, setBusy] = useState(false);
  const running = job?.status === "running";
  const added = job ? job.added.court + job.added.tax + job.added.debt : 0;

  const start = async () => {
    setBusy(true);
    try {
      await api("/api/backfill", { method: "POST", json: { from, to, categories: cats } });
      toast("Backfill started — historical leads are saved without using BetterContact credits");
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="card-h">
        <div>
          <h2>Historical backfill</h2>
          <div className="small">Saves older filings for browsing and filtering. They are never sent to BetterContact automatically — use Enrich now on the ones you want.</div>
        </div>
      </div>
      <div className="card-b" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {job && (
          <div className={`notice ${job.status === "error" ? "err" : job.status === "running" ? "info" : "ok"}`}>
            {job.status === "running" && `Running: ${job.from} → ${job.to}. ${job.scanned} dockets scanned, ${added} saved so far (Court ${job.added.court}, Tax ${job.added.tax}, Debt ${job.added.debt}).`}
            {job.status === "done" && `Last backfill ${job.from} → ${job.to} finished: ${added} historical leads saved.`}
            {job.status === "cancelled" && `Backfill ${job.from} → ${job.to} cancelled after ${added} leads.`}
            {job.status === "error" && `Backfill stopped: ${job.error}`}
          </div>
        )}
        {running ? (
          <button className="btn danger" style={{ alignSelf: "flex-start" }} onClick={() => api("/api/backfill", { method: "DELETE" }).then(refresh)}>
            Cancel backfill
          </button>
        ) : (
          <div className="backfill-form">
            <div className="field">
              <label htmlFor="bf-from">From</label>
              <input id="bf-from" className="input" type="date" max={today} value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="bf-to">To</label>
              <input id="bf-to" className="input" type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div className="field">
              <label>Categories</label>
              <div className="chips">
                {CATS.map((c) => (
                  <button key={c} className={`chip ${cats.includes(c) ? "on" : ""}`} onClick={() => setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c])}>
                    {CAT_LABEL[c]}
                  </button>
                ))}
              </div>
            </div>
            <button className="btn primary" onClick={start} disabled={busy || !cats.length}>
              Run backfill
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function LeadsPage() {
  const [run, setRun] = useState(false);
  const { feed, search, refresh } = useFeed();
  const [cat, setCat] = useState<Group | "all">("all");
  const [filter, setFilter] = useState<Filter>("all");
  const [kind, setKind] = useState<TaxKind | "all">("all");
  const [source, setSource] = useState<Source>("all");
  const [showBuilder, setShowBuilder] = useState(true);
  const [showBackfill, setShowBackfill] = useState(false);

  useEffect(() => {
    const p = new URL(window.location.href).searchParams;
    const c = p.get("cat");
    const f = p.get("filter");
    const src = p.get("source");
    if (c && (GROUPS as string[]).includes(c)) setCat(c as Group);
    if (f && FILTERS.some((x) => x.id === f)) setFilter(f as Filter);
    if (src === "backfill" || src === "all" || src === "incoming") setSource(src);
  }, []);

  const all = feed?.leads ?? [];
  const term = search.trim().toLowerCase();
  const bySearch = useMemo(
    () =>
      term
        ? all.filter((l) =>
            [l.company_name, l.dba, l.founder_full_name, l.direct_email, l.direct_mobile, l.case_number, l.case_name, l.court_name, l.judge]
              .filter(Boolean)
              .some((v) => String(v).toLowerCase().includes(term)),
          )
        : all,
    [all, term],
  );
  const bySource = bySearch.filter((l) => (source === "all" ? true : source === "backfill" ? l.is_historical_backfill : !l.is_historical_backfill));
  const f = FILTERS.find((x) => x.id === filter)!;
  const inFilter = bySource.filter(f.test);
  const inGroup = cat === "all" ? inFilter : inFilter.filter((l) => groupOf(l) === cat);
  const shown = cat === "tax" && kind !== "all" ? inGroup.filter((l) => taxKindOf(l) === kind) : inGroup;
  const kindCount = (k: TaxKind) => inGroup.filter((l) => taxKindOf(l) === k).length;
  const catCount = (c: Group | "all") => (c === "all" ? inFilter.length : inFilter.filter((l) => groupOf(l) === c).length);
  const unseen = all.filter(isNew).length;
  const sum = (key: "debt_amount" | "tax_debt", cur = "USD") => shown.filter((l) => (l.currency ?? "USD") === cur).reduce((s, l) => s + (Number(l[key]) || 0), 0);
  const totals = ["USD", "BRL"].map((c) => money(sum("debt_amount", c) || sum("tax_debt", c), c)).filter(Boolean).join(" + ");

  const download = () => {
    const blob = new Blob([csv(shown)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `nexgen-leads-${cat}-${source}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  const toSend = shown.filter((l) => canWhatsApp(l) && !l.reached_at).length;

  if (!feed) return <Skeleton />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{cat === "all" ? "Leads" : cat === "tax" && kind !== "all" ? TAX_KIND_NAME[kind] : GROUP_NAME[cat]}</h1>
          <p>
            {`${shown.length} lead${shown.length === 1 ? "" : "s"}, each with a number from a government record${totals ? ` · ${totals} owed` : ""}`}
          </p>
        </div>
        <div className="row">
          {unseen > 0 && (
            <button className="btn" onClick={() => api("/api/leads/bulk", { method: "POST", json: { action: "seen" } }).then(refresh)}>
              Mark all seen ({unseen})
            </button>
          )}
          <button className="btn primary" onClick={() => setRun(true)} disabled={!toSend} title="Goes through every lead not yet contacted, one after another">
            Send WhatsApp ({toSend})
          </button>
          <button className="btn" onClick={download} disabled={!shown.length}>
            <IDownload />
            CSV
          </button>
        </div>
      </div>


      {run && <SendRun leads={shown} onClose={() => setRun(false)} />}

      <div className="tabs" role="tablist">
        {(["all", ...GROUPS] as const).map((c) => (
          <button key={c} role="tab" aria-selected={cat === c} className={cat === c ? "on" : ""} onClick={() => {
            setCat(c);
            setKind("all");
          }} title={c === "all" ? undefined : GROUP_HINT[c]}>
            {c !== "all" && (
              <span className="cat">
                <i style={{ background: GROUP_COLOR[c] }} />
              </span>
            )}
            {c === "all" ? "All" : GROUP_NAME[c]}
            <span className="n">{catCount(c)}</span>
          </button>
        ))}
      </div>

      {cat === "tax" && (
        <div className="chips" style={{ marginBottom: 10 }}>
          <button className={`chip ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}>
            All tax records <span className="n">{inGroup.length}</span>
          </button>
          {TAX_KINDS.filter((k) => kindCount(k) > 0).map((k) => (
            <button key={k} className={`chip ${kind === k ? "on" : ""}`} onClick={() => setKind(k)} title={TAX_KIND_HINT[k]}>
              {TAX_KIND_NAME[k]} <span className="n">{kindCount(k)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="toolbar">
        <div className="chips">
          {FILTERS.map((x) => (
            <button key={x.id} className={`chip ${filter === x.id ? "on" : ""}`} onClick={() => setFilter(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
      </div>

      <div className="card" style={{ overflow: "visible" }}>
        <LeadList
          leads={shown}
          empty={
            <>
              <b>Nothing matches</b>
              {term ? `No lead matches “${search}”.` : source === "backfill" ? "Run a backfill to load older filings." : "Try another tab or filter."}
            </>
          }
        />
      </div>
    </>
  );
}
