"use client";

import { Skeleton } from "@/components/Skeleton";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFeed } from "./feed";
import { Story, type StoryLead, type TimelineItem } from "./Story";
import { ContactedBox } from "./LeadList";
import { StandingCard } from "./Standing";
import { waCheckLink } from "./util";
import { waLink, waMessage } from "./util";
import { LeadMessage } from "./LeadMessage";
import { IX, IPhone, IWhatsApp, ILinkedIn, IExternal, IUserSearch, IReply, ITrash } from "./icons";
import { canWhatsApp, placeOf, groupOf, GROUP_NAME, GROUP_COLOR, dateLabel } from "./util";
import { money } from "./util";
import { api, CAT_COLOR, CAT_LABEL, CAT_NAME, contactState, daysSince, fmtDate, fmtTime, prettyPhone, telHref, usd, waNumber, type Lead } from "./util";

interface EmailRow {
  id: string;
  kind: "initial" | "followup" | "reply" | "correction";
  recipient_email: string;
  subject: string | null;
  body: string | null;
  status: string;
  origin: string | null;
  error: string | null;
  created_at: string;
  sent_at: string | null;
}
interface ReplyRow {
  id: string;
  from_email: string;
  from_name: string | null;
  subject: string | null;
  body: string | null;
  received_at: string;
  is_read: boolean;
}
interface Detail {
  lead: Lead;
  timeline?: TimelineItem[];
  emails: EmailRow[];
  replies: ReplyRow[];
  preview: Record<"initial" | "followup", { subject: string; body: string; saved: boolean }>;
  physical_address: string;
}

const KIND: Record<string, string> = { initial: "New-lead email", followup: "Follow-up", reply: "Your reply", correction: "“Sent in error” note" };

export function LeadDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { toast, refresh, leadFocus, feed } = useFeed();
  const [d, setD] = useState<Detail | null>(null);
  const [pkind, setPkind] = useState<"initial" | "followup">("initial");
  const editing = useRef(false);
  const scrolled = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ founder_full_name: "", founder_title: "", direct_email: "", direct_mobile: "", company_domain: "" });
  const [reply, setReply] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await api<Detail>(`/api/leads/${id}`);
      setD(r);
      if (!scrolled.current) setPkind(r.lead.auto_email_sent ? "followup" : "initial");
      if (!editing.current) setForm({
        founder_full_name: r.lead.founder_full_name ?? "",
        founder_title: r.lead.founder_title ?? "",
        direct_email: r.lead.direct_email ?? "",
        direct_mobile: r.lead.direct_mobile ?? "",
        company_domain: r.lead.company_domain ?? "",
      });
      if (r.replies.some((x) => !x.is_read)) api(`/api/leads/${id}`, { method: "POST", json: { action: "read" } }).catch(() => {});
    } catch (e) {
      toast((e as Error).message, true);
      onClose();
    }
  }, [id, toast, onClose]);

  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      clearInterval(t);
      window.removeEventListener("keydown", esc);
    };
  }, [load, onClose]);

  useEffect(() => {
    editing.current = edit;
  }, [edit]);

  useEffect(() => {
    if (!d || scrolled.current) return;
    scrolled.current = true;
    if (leadFocus) setTimeout(() => document.getElementById(leadFocus === "email" ? "sec-email" : "sec-details")?.scrollIntoView({ block: "start" }), 250);
  }, [d, leadFocus]);

  const act = async (name: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(name);
    try {
      const r = (await fn()) as Partial<Detail> | undefined;
      if (r && r.lead) setD(r as Detail);
      else await load();
      if (ok) toast(ok);
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  if (!d)
    return (
      <>
        <div className="scrim" onClick={onClose} />
        <aside className="drawer">
          <div className="drawer-b">
            <Skeleton rows={3} />
          </div>
        </aside>
      </>
    );

  const l = d.lead;
  const st = contactState(l);
  const days = daysSince(l.filing_date);
  const thread = [
    ...d.emails.map((e) => ({ t: e.sent_at ?? e.created_at, e })),
    ...d.replies.map((r) => ({ t: r.received_at, r })),
  ].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const canFind = ["enrichment_failed", "discovered", "not_enriched_backfill"].includes(l.status) && Boolean(l.founder_full_name?.includes(" "));

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={l.company_name}>
        <div className="drawer-h">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 8, marginBottom: 6 }}>
              <span className="cat">
                <i style={{ background: GROUP_COLOR[groupOf(l)] }} />
                {GROUP_NAME[groupOf(l)]}
              </span>
              {l.is_historical_backfill && <span className="pill gray">BACKFILL</span>}
              <span className={`pill ${st.tone}`}>{st.label}</span>
            </div>
            <h2>{l.company_name}</h2>
            <div className="small" style={{ marginTop: 2 }}>{placeOf(l)}</div>
            <div className="small" style={{ marginTop: 2 }}>
              {l.distress_type} · {dateLabel(l).toLowerCase()} {fmtDate(l.filing_date, true)}
              {days !== null ? ` · ${days} day${days === 1 ? "" : "s"} ago` : ""}
            </div>
          </div>
          <button
            className="iconbtn del"
            title="Delete lead"
            aria-label={`Delete ${l.company_name}`}
            onClick={async () => {
              if (!confirm(`Delete ${l.company_name}? It disappears from NEXGEN for good${l.auto_email_sent ? " and its address stays blocked from further emails" : ""}.`)) return;
              try {
                await api(`/api/leads/${l.id}`, { method: "DELETE" });
                toast(`${l.company_name} deleted`);
                refresh();
                onClose();
              } catch (e) {
                toast((e as Error).message, true);
              }
            }}
          >
            <ITrash />
          </button>
          <button className="iconbtn" onClick={onClose} aria-label="Close">
            <IX />
          </button>
        </div>

        <div className="drawer-b">
          <StandingCard l={l} />
          <div className="bigacts">
            <a className={`bigact ${l.direct_mobile ? "" : "off"}`} href={l.direct_mobile ? telHref(l.direct_mobile) : undefined}>
              <IPhone />
              Call
            </a>
          </div>

          <div className="card" style={{ padding: 14 }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div>
                <div className="section-t" style={{ margin: 0 }}>
                  Contact
                </div>
                <div className="small">{l.direct_mobile ? "Call the number from the record, then tick Contacted." : "No number yet."}</div>
              </div>
              <ContactedBox key={String(l.reached_at)} l={l} onDone={load} />
            </div>
            {l.direct_mobile && (
              <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
                <a className="btn sm" href={waCheckLink(l.direct_mobile)} target="_blank" rel="noreferrer" title="Opens this number on WhatsApp (the way you chose in the check run), with no message">
                  <IWhatsApp /> Check on WhatsApp
                </a>
                <span className="small">On WhatsApp?</span>
                <button
                  className={`btn sm ${l.wa_present === true ? "primary" : ""}`}
                  disabled={busy === "wa_present"}
                  onClick={() => act("wa_present", () => api(`/api/leads/${id}`, { method: "POST", json: { action: "wa_present", value: l.wa_present === true ? null : true } }), l.wa_present === true ? "Check cleared" : "Marked: on WhatsApp")}
                >
                  Yes
                </button>
                <button
                  className={`btn sm ${l.wa_present === false ? "primary" : ""}`}
                  disabled={busy === "wa_present"}
                  onClick={() => act("wa_present", () => api(`/api/leads/${id}`, { method: "POST", json: { action: "wa_present", value: l.wa_present === false ? null : false } }), l.wa_present === false ? "Check cleared" : "Marked: not on WhatsApp")}
                >
                  No
                </button>
                {l.wa_checked_at && <span className="small">checked {fmtTime(l.wa_checked_at)}</span>}
              </div>
            )}
          </div>

          {l.direct_mobile && <LeadMessage id={l.id} onSent={load} />}

          <Story l={l as StoryLead} timeline={d.timeline ?? []} />

          <div className="row" style={{ justifyContent: "flex-end" }}>
            {l.status !== "unsubscribed" && (
              <button
                className="btn sm danger"
                onClick={() => act("unsub", () => api(`/api/leads/${id}`, { method: "PATCH", json: { status: "unsubscribed" } }), "Marked do-not-contact")}
              >
                Do not contact
              </button>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
