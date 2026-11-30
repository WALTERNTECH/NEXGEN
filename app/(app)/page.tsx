"use client";

import { Skeleton } from "@/components/Skeleton";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFeed } from "@/components/feed";
import { AreaChart, StackedBars, Donut } from "@/components/charts";
import { LeadList } from "@/components/LeadList";
import { ago, CAT_LABEL, CATS } from "@/components/util";

function Kpi({ label, value, delta, foot }: { label: string; value: number | string; delta?: string | null; foot?: string }) {
  return (
    <div className="card kpi">
      <span className="label">{label}</span>
      <span className="value num">
        {value}
        {delta !== undefined && <span className={`delta ${delta ? "" : "flat"}`}>{delta ?? "0 this week"}</span>}
      </span>
      {foot && <span className="foot">{foot}</span>}
    </div>
  );
}

export default function Overview() {
  const { feed, error } = useFeed();
  const router = useRouter();
  if (!feed) return error ? <div className="notice">{error}</div> : <Skeleton />;
  const s = feed.stats;
  const h = feed.health;
  const setupMissing = [!h.courtlistener && "CourtListener key"].filter(Boolean);
  const perDay = feed.perDay.map((d) => ({ day: d.day, v: d.court + d.tax + d.debt }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>
            Runs every minute — last check {ago(feed.lastTick)}
          </p>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Link href="/whatsapp" className="pill green" style={{ height: 28, padding: "0 10px" }}>
            WhatsApp settings
          </Link>
        </div>
      </div>

      {feed.courtlistener?.pausedUntil && (
        <div className="notice info">
          CourtListener allows this account 5 searches a minute and 50 an hour. Searching resumes at{" "}
          {new Date(feed.courtlistener.pausedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} — everything else keeps running.
        </div>
      )}


      {setupMissing.length > 0 && (
        <div className="notice">
          Still to connect: {setupMissing.join(", ")}. <Link href="/settings" style={{ textDecoration: "underline" }}>Open Settings</Link>
        </div>
      )}

      <div className="kpis">
        <Kpi label="Leads with a government number" value={s.total.toLocaleString()} delta={s.total_7d ? `+${s.total_7d} this week` : null} foot={`${s.unseen} not opened yet · ${Number(s.contacted ?? 0)} contacted`} />
        <Kpi label="Agreed to WhatsApp" value={Number(s.wa_optin ?? 0).toLocaleString()} foot="Ticked after your call" />
        <Kpi label="WhatsApp sent" value={Number(s.wa_sent ?? 0).toLocaleString()} foot={`${Number(s.wa_sent_24h ?? 0)} in 24 h · ${Number(s.wa_delivered ?? 0)} delivered · ${Number(s.wa_read ?? 0)} read${Number(s.wa_failed ?? 0) ? ` · ${s.wa_failed} failed` : ""}`} />
        <Kpi label="WhatsApp replies" value={Number(s.wa_replied ?? 0).toLocaleString()} />
      </div>

      <div className="grid-3">
        <div className="card">
          <div className="card-h">
            <h2>Leads found</h2>
            <span className="small">Last 30 days</span>
          </div>
          <div className="card-b">
            <AreaChart data={perDay} label="Leads" />
          </div>
        </div>
        <div className="card">
          <div className="card-h">
            <h2>New leads per day</h2>
            <span className="small">Last 14 days</span>
          </div>
          <div className="card-b">
            <StackedBars data={feed.perDay.slice(-14)} />
          </div>
        </div>
        <div className="card">
          <div className="card-h">
            <h2>By category</h2>
          </div>
          <div className="card-b">
            <Donut counts={{ court: s.court, tax: s.tax, debt: s.debt }} onPick={(c) => router.push(`/leads?cat=${c === "court" ? "suit" : c}`)} />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-h">
          <h2>Latest leads</h2>
          <Link href="/leads" className="btn sm">
            View all
          </Link>
        </div>
        <LeadList
          leads={feed.leads.slice(0, 8)}
          selectable={false}
          empty={
            <>
              <b>No leads yet</b>
              {h.courtlistener ? "Press Sync now to check the courts." : "Connect CourtListener in Settings to start."}
            </>
          }
        />
      </div>
    </>
  );
}
