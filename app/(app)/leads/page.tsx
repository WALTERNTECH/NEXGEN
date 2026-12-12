"use client";
import { Skeleton } from "@/components/Skeleton";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFeed } from "@/components/feed";
import { LeadList } from "@/components/LeadList";
import { TemplateBuilder } from "@/components/TemplateBuilder";
import { IDownload } from "@/components/icons";
import { CheckRun } from "@/components/CheckRun";
import { WaScan } from "@/components/WaScan";
import { WaSend } from "@/components/WaSend";
import { URGENT_MIN } from "@/lib/urgency";
import { GROUPS, GROUP_NAME, GROUP_COLOR, GROUP_HINT, groupOf, type Group, TAX_KINDS, TAX_KIND_NAME, TAX_KIND_HINT, taxKindOf, type TaxKind } from "@/components/util";
import { api, CAT_COLOR, CAT_LABEL, CAT_NAME, CATS, contactState, isNew, usd, type Category, type Lead , money, canWhatsApp } from "@/components/util";

type Filter = "all" | "urgent" | "new" | "not_contacted" | "contacted" | "agreed" | "wa_sent" | "owner" | "on_whatsapp" | "not_on_whatsapp" | "wa_unchecked" | "whatsapp" | "us" | "br";
/** The tabs: what's still owed, by kind, then the debts that were cleared. */
type Tab = Group | "all" | "cleared";
const CLEARED_HINT = "Companies that had these debts and cleared them: gone from the list (paid off) or paid down, with the figures before and after";
type Source = "all" | "incoming" | "backfill";

const FILTERS: { id: Filter; label: string; test: (l: Lead) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "urgent", label: "Most urgent", test: (l) => !l.cleared_at && (l.urgency ?? 0) >= URGENT_MIN },
  { id: "new", label: "New", test: isNew },
  { id: "not_contacted", label: "Not contacted", test: (l) => !l.reached_at },
  { id: "contacted", label: "Contacted", test: (l) => Boolean(l.reached_at) },
  { id: "owner", label: "Owner stated", test: (l) => l.phone_owner_match === "CONFIRMED" },
  { id: "whatsapp", label: "Mobile", test: (l) => canWhatsApp(l) },
  { id: "on_whatsapp", label: "On WhatsApp", test: (l) => l.wa_present === true },
  { id: "not_on_whatsapp", label: "Not on WhatsApp", test: (l) => l.wa_present === false },
  { id: "wa_unchecked", label: "Mobile, not checked", test: (l) => l.wa_present == null && canWhatsApp(l) },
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

interface ListResult {
  leads: Lead[];
  total: number;
  to_send: number;
  to_check: number;
  to_message: number;
  owed: Record<string, number>;
  counts: Record<string, number>;
  kinds: Record<string, number>;
  roles: Record<string, number>;
}
type Role = "all" | "owner" | "ceo" | "officer" | "other";
const ROLES: { id: Exclude<Role, "all">; label: string; hint: string }[] = [
  { id: "owner", label: "Owner", hint: "The record states this person owns the company (owner, sócio, titular, partner, managing member)" },
  { id: "ceo", label: "CEO / President", hint: "Filed as CEO, President or Presidente" },
  { id: "officer", label: "Company officer / Director", hint: "Filed as company officer, director, diretor, administrador, manager or authorized official" },
  { id: "other", label: "Other", hint: "Licensees, and companies whose record names no person" },
];
const PAGE = 100;

export default function LeadsPage() {
  const [checkRun, setCheckRun] = useState<string[] | null>(null);
  const [scan, setScan] = useState(false);
  const [send, setSend] = useState(false);
  const { feed, search, refresh, toast } = useFeed();
  const [cat, setCat] = useState<Tab>("all");
  const [filter, setFilter] = useState<Filter>("all");
  const [kind, setKind] = useState<TaxKind | "all">("all");
  const [role, setRole] = useState<Role>("all");
  const [data, setData] = useState<ListResult | null>(null);
  const [reload, setReload] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const p = new URL(window.location.href).searchParams;
    const c = p.get("cat");
    const f = p.get("filter");
    if (c && ([...GROUPS, "cleared"] as string[]).includes(c)) setCat(c as Tab);
    if (f && FILTERS.some((x) => x.id === f)) setFilter(f as Filter);
  }, []);

  const term = search.trim();
  const query = useCallback(
    (limit: number, extra = "") =>
      `/api/leads/list?group=${cat}&kind=${kind}&role=${role}&filter=${filter}&q=${encodeURIComponent(term)}&limit=${limit}${extra}`,
    [cat, kind, role, filter, term],
  );

  // The view as a query string, for the WhatsApp check of "every lead in this view".
  const view = `group=${cat}&kind=${kind}&role=${role}&filter=${filter}&q=${encodeURIComponent(term)}`;

  // How many rows are loaded, kept in a ref so a refresh can re-read them without re-running on every page added.
  const loadedRef = useRef(0);
  loadedRef.current = data?.leads.length ?? 0;
  // New filters: start again from the first page.
  const lastQuery = useRef("");

  // Load the first page, and refresh what's loaded whenever the dashboard refreshes (e.g. after ticking Contacted).
  // A refresh re-reads at most the first 500 rows and keeps any loaded beyond that.
  const tickStamp = feed?.lastTick ?? null;
  useEffect(() => {
    let live = true;
    const fresh = lastQuery.current !== query(0);
    lastQuery.current = query(0);
    const n = fresh ? PAGE : Math.min(500, Math.max(PAGE, loadedRef.current));
    const t = setTimeout(() => {
      api<ListResult>(query(n))
        .then((r) => {
          if (!live) return;
          setData((prev) => {
            if (fresh || !prev) return r;
            const got = new Set(r.leads.map((x) => x.id));
            return { ...r, leads: [...r.leads, ...prev.leads.slice(n).filter((x) => !got.has(x.id))] };
          });
        })
        .catch((e) => live && toast((e as Error).message, true));
    }, term ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, tickStamp, term, toast, reload]);

  // Show more: fetch only the next 100 and add them below.
  const loadMore = async () => {
    if (!data || loadingMore) return;
    setLoadingMore(true);
    const at = data.leads.length;
    const q0 = query(0);
    try {
      const r = await api<{ leads: Lead[] }>(query(PAGE, `&offset=${at}&rows=1`));
      if (lastQuery.current !== q0) return;
      setData((prev) => {
        if (!prev) return prev;
        const have = new Set(prev.leads.map((x) => x.id));
        return { ...prev, leads: [...prev.leads, ...r.leads.filter((x) => !have.has(x.id))] };
      });
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setLoadingMore(false);
    }
  };

  const shown = data?.leads ?? [];
  const total = data?.total ?? 0;
  const counts = data?.counts ?? {};
  const kinds = data?.kinds ?? {};
  const totals = ["USD", "BRL"].map((c) => money(data?.owed?.[c] ?? 0, c)).filter(Boolean).join(" + ");

  const download = () => {
    const blob = new Blob([csv(shown)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `nexgen-leads-${cat}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  const startCheck = async () => {
    try {
      const r = await api<{ ids: string[] }>(query(1, "&ids=check"));
      if (!r.ids.length) return toast("Every mobile here has already been checked");
      setCheckRun(r.ids);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  if (!feed || !data) return <Skeleton />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{cat === "all" ? "Leads" : cat === "tax" && kind !== "all" ? TAX_KIND_NAME[kind] : cat === "cleared" ? "Cleared debts" : GROUP_NAME[cat]}</h1>
          <p>{`${total.toLocaleString()} lead${total === 1 ? "" : "s"}, each with a number from a government record${totals ? ` · ${totals} owed` : ""}${cat === "cleared" ? " before clearing" : ""}`}</p>
        </div>
        <div className="row">
          {(counts.unseen ?? 0) > 0 && (
            <button className="btn" onClick={() => api("/api/leads/bulk", { method: "POST", json: { action: "seen" } }).then(refresh)}>
              Mark all seen ({counts.unseen.toLocaleString()})
            </button>
          )}
          <button className="btn primary" onClick={() => setScan(true)} title="Have an outside checker look up every mobile number in this view on WhatsApp (landlines are skipped)">
            Check on WhatsApp ({data.to_check.toLocaleString()})
          </button>
          <button className="btn primary" onClick={() => setSend(true)} disabled={!data.to_message} title="Write your message and send it to the leads here that are on WhatsApp and not contacted yet">
            Message on WhatsApp ({(data.to_message ?? 0).toLocaleString()})
          </button>
          <button className="btn" onClick={download} disabled={!shown.length} title="The leads loaded on this page">
            <IDownload />
            CSV
          </button>
        </div>
      </div>


      {send && (
        <WaSend
          view={view}
          onClose={() => {
            setSend(false);
            setReload((r) => r + 1);
          }}
        />
      )}
      {scan && (
        <WaScan
          view={view}
          onManual={() => {
            setScan(false);
            startCheck();
          }}
          onClose={() => {
            setScan(false);
            setReload((r) => r + 1);
          }}
        />
      )}
      {checkRun && (
        <CheckRun
          ids={checkRun}
          onClose={() => {
            setCheckRun(null);
            setReload((r) => r + 1);
          }}
        />
      )}

      <div className="tabs" role="tablist">
        {(["all", ...GROUPS, "cleared"] as const).map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={cat === c}
            className={cat === c ? "on" : ""}
            onClick={() => {
              setCat(c);
              setKind("all");
            }}
            title={c === "all" ? undefined : c === "cleared" ? CLEARED_HINT : GROUP_HINT[c]}
          >
            {c !== "all" && (
              <span className="cat">
                <i style={{ background: c === "cleared" ? "var(--good)" : GROUP_COLOR[c] }} />
              </span>
            )}
            {c === "all" ? "All" : c === "cleared" ? "Cleared" : GROUP_NAME[c]}
            <span className="n">{(counts[c] ?? 0).toLocaleString()}</span>
          </button>
        ))}
      </div>

      {cat === "tax" && (
        <div className="chips" style={{ marginBottom: 10 }}>
          <button className={`chip ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}>
            All tax records <span className="n">{(counts.tax ?? 0).toLocaleString()}</span>
          </button>
          {TAX_KINDS.filter((k) => (kinds[k] ?? 0) > 0).map((k) => (
            <button key={k} className={`chip ${kind === k ? "on" : ""}`} onClick={() => setKind(k)} title={TAX_KIND_HINT[k]}>
              {TAX_KIND_NAME[k]} <span className="n">{kinds[k].toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}

      <div className="chips" style={{ marginBottom: 10 }}>
        <span className="small" style={{ marginRight: 4 }}>Position on the record:</span>
        <button className={`chip ${role === "all" ? "on" : ""}`} onClick={() => setRole("all")}>
          Everyone
        </button>
        {ROLES.map((r) => (
          <button key={r.id} className={`chip ${role === r.id ? "on" : ""}`} onClick={() => setRole(r.id)} title={r.hint}>
            {r.label} <span className="n">{(data.roles?.[r.id] ?? 0).toLocaleString()}</span>
          </button>
        ))}
      </div>

      <div className="toolbar">
        <div className="chips">
          {FILTERS.map((x) => (
            <button
              key={x.id}
              className={`chip ${filter === x.id ? "on" : ""}`}
              onClick={() => setFilter(x.id)}
              title={x.id === "urgent" ? "Closest to a bank freeze, seizure or sale: auction scheduled, seizure requested, summoned in court, NY tax warrant. Most urgent first, then the most owed." : undefined}
            >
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
              {term ? `No lead matches “${search}”.` : "Try another tab or filter."}
            </>
          }
        />
      </div>
      {shown.length < total && (
        <div className="row" style={{ justifyContent: "center", margin: "14px 0" }}>
          <button className="btn" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : `Show more (${shown.length.toLocaleString()} of ${total.toLocaleString()})`}
          </button>
        </div>
      )}
    </>
  );
}
