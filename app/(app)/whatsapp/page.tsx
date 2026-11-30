"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useFeed } from "@/components/feed";
import { api, DEFAULT_WA, waMessage, WA_FIELDS } from "@/components/util";

type Key = "tax_en" | "debt_en" | "suit_en" | "tax_pt" | "suit_pt";
type Group = "tax" | "debt" | "suit";
interface Msg {
  key: Key;
  label: string;
  intro: string;
  sample_company: string | null;
  values: string[];
  text: string;
  status: string | null;
  reason: string | null;
  name: string | null;
  submitted_at: string | null;
  preview: string;
}
interface WaInfo {
  template: string | null;
  my_name: string;
  configured: boolean;
  connection: { at: string; info: Record<string, string> | null; error: string | null } | null;
  webhook: { url: string; verify_token: string };
  auto: Record<Group, boolean>;
  daily_cap: number;
  counts: { optin: number; sent: number; delivered: number; read: number; failed: number; replied: number; sent_24h: number } | null;
  messages: Msg[];
}

const GROUP_LABEL: Record<Group, string> = { tax: "Tax Debt", debt: "Commercial Debt", suit: "Lawsuits" };
const STATUS: Record<string, { text: string; tone: string }> = {
  DRAFT: { text: "Saved — not sent for approval yet", tone: "gray" },
  PENDING: { text: "Waiting for WhatsApp's approval", tone: "amber" },
  APPROVED: { text: "Approved — ready to send", tone: "green" },
  REJECTED: { text: "Rejected by WhatsApp", tone: "red" },
  PAUSED: { text: "Paused by WhatsApp", tone: "red" },
  DISABLED: { text: "Disabled by WhatsApp", tone: "red" },
};

function fill(intro: string, values: string[], text: string) {
  return `${intro.replace(/\{\{(\d+)\}\}/g, (_, n) => values[Number(n) - 1] ?? "")}\n\n${text.trim() || "…your message…"}`;
}

/*
 * WhatsApp: one message per group (and in Portuguese for Brazil). It opens with the person's name and the company's
 * own facts, then your fixed text. WhatsApp approves each message once; after that NEXGEN sends it to every lead you
 * ticked "Agreed to WhatsApp" — on its own when Auto-send is on, or when you press Send on the lead.
 */
export default function WhatsAppPage() {
  const { feed, toast, refresh } = useFeed();
  const [info, setInfo] = useState<WaInfo | null>(null);
  const [key, setKey] = useState<Key>("tax_en");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (refreshStatus = false) => {
    const r = await api<WaInfo>(`/api/whatsapp${refreshStatus ? "?refresh=1" : ""}`);
    setInfo(r);
    setDraft((d) => ({ ...Object.fromEntries(r.messages.map((m) => [m.key, m.text])), ...d }));
  }, []);
  useEffect(() => {
    load().catch((e) => toast((e as Error).message, true));
  }, [load, toast]);

  const m = info?.messages.find((x) => x.key === key) ?? null;
  const text = draft[key] ?? "";
  const preview = useMemo(() => (m ? fill(m.intro, m.values, text) : ""), [m, text]);

  const act = async (what: string, json: Record<string, unknown>, done: string) => {
    setBusy(what);
    try {
      await api("/api/whatsapp", { method: "POST", json });
      toast(done);
      await load();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  // ---------- manual message (your own WhatsApp) ----------
  const [manual, setManual] = useState<string | null>(null);
  const [name, setName] = useState("");
  useEffect(() => {
    if (info && manual === null) {
      setManual(info.template ?? DEFAULT_WA);
      setName(info.my_name ?? "");
    }
  }, [info, manual]);
  const sample = feed?.leads.find((l) => l.direct_mobile) ?? null;

  if (!info) return <div className="small">Loading…</div>;
  const conn = info.connection;
  const st = m?.status ? STATUS[m.status] ?? { text: m.status, tone: "gray" } : null;
  const c = info.counts;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>WhatsApp</h1>
          <p>
            Each message opens with the person&apos;s name and their company&apos;s facts from the official record, then your text for that group. It goes to
            every lead you tick <b>Agreed to WhatsApp</b> after your call — automatically, or when you press Send on the lead.
          </p>
        </div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div className="section-t">WhatsApp Business connection</div>
        {!info.configured ? (
          <div className="small">
            Not connected yet. In <Link href="/settings" style={{ textDecoration: "underline" }}>Settings → API keys</Link> add the WhatsApp Business access token, Phone number ID and
            Account ID from Meta (developers.facebook.com → your app → WhatsApp → API Setup). Then add this webhook in the same app (WhatsApp → Configuration) so NEXGEN sees
            deliveries and replies:
          </div>
        ) : conn?.error ? (
          <div className="notice err">Meta answered: {conn.error}</div>
        ) : (
          <div className="row" style={{ gap: 14, flexWrap: "wrap" }}>
            <span>
              <b>{conn?.info?.display_phone_number ?? "—"}</b> · {conn?.info?.verified_name ?? ""}
            </span>
            {conn?.info?.quality_rating && <span className="pill gray">Quality {String(conn.info.quality_rating).toLowerCase()}</span>}
            {conn?.info?.messaging_limit_tier && <span className="pill gray">Limit {String(conn.info.messaging_limit_tier).replace("TIER_", "").toLowerCase()} people a day</span>}
            <button className="btn sm" onClick={() => load(true)}>
              Check again
            </button>
          </div>
        )}
        <div className="story-row" style={{ marginTop: 10 }}>
          <span>Webhook URL</span>
          <b style={{ overflowWrap: "anywhere" }}>{info.webhook.url}</b>
        </div>
        <div className="story-row">
          <span>Verify token</span>
          <b style={{ overflowWrap: "anywhere" }}>{info.webhook.verify_token}</b>
        </div>
        <div className="small">Subscribe the webhook to the “messages” field.</div>
      </div>

      {c && (
        <div className="kpis" style={{ marginTop: 16 }}>
          <div className="card kpi">
            <span className="label">Agreed to WhatsApp</span>
            <span className="value num">{c.optin}</span>
          </div>
          <div className="card kpi">
            <span className="label">Sent</span>
            <span className="value num">{c.sent}</span>
            <small className="foot">{c.sent_24h} in 24 h</small>
          </div>
          <div className="card kpi">
            <span className="label">Delivered · read</span>
            <span className="value num">
              {c.delivered} · {c.read}
            </span>
            {c.failed > 0 && <small className="foot">{c.failed} failed</small>}
          </div>
          <div className="card kpi">
            <span className="label">Replied</span>
            <span className="value num">{c.replied}</span>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Auto-send</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {(["tax", "debt", "suit"] as Group[]).map((g) => (
            <label key={g} className={`contacted ${info.auto[g] ? "on" : ""}`}>
              <input type="checkbox" checked={info.auto[g]} disabled={busy === `auto-${g}`} onChange={(e) => act(`auto-${g}`, { action: "auto", group: g, on: e.target.checked }, `${GROUP_LABEL[g]} auto-send ${e.target.checked ? "on" : "off"}`)} />
              {GROUP_LABEL[g]}
            </label>
          ))}
          <span className="small">
            Up to{" "}
            <input
              className="input"
              style={{ width: 80, display: "inline-block", padding: "2px 6px" }}
              type="number"
              min={1}
              defaultValue={info.daily_cap}
              onBlur={(e) => Number(e.target.value) !== info.daily_cap && act("cap", { action: "cap", cap: Number(e.target.value) }, "Daily limit saved")}
            />{" "}
            messages a day. WhatsApp starts new business numbers at 250 people a day.
          </span>
        </div>
        <p className="small" style={{ marginTop: 8 }}>
          With Auto-send on, a lead is messaged within a minute of you ticking Agreed to WhatsApp — only once, and only when its group&apos;s message is approved.
        </p>
      </div>

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Messages</div>
        <div className="chips" style={{ marginBottom: 12 }}>
          {info.messages.map((x) => (
            <button key={x.key} className={`chip ${key === x.key ? "on" : ""}`} onClick={() => setKey(x.key)}>
              {x.label}
              {x.status === "APPROVED" ? " ✓" : ""}
            </button>
          ))}
        </div>
        {m && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
            <div>
              <div className="small" style={{ marginBottom: 4 }}>
                <b>Automatic opening</b> — filled in for each lead from its official record:
              </div>
              <div className="wa-bubble" style={{ background: "#f3f5f7", borderColor: "#e1e5ea", color: "#3a4452" }}>
                {m.intro.replace(/\{\{(\d+)\}\}/g, (_, n) => `[${m.values[Number(n) - 1] ?? ""}]`)}
              </div>
              <div className="small" style={{ margin: "12px 0 4px" }}>
                <b>Your message</b> — the same for every lead in this group:
              </div>
              <textarea className="input" rows={7} value={text} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} placeholder={key.endsWith("_pt") ? "Escreva em português…" : "e.g. We help companies in this situation negotiate and settle with creditors…"} />
              <div className="small" style={{ margin: "4px 0 10px" }}>{text.length} / 700</div>
              {st && (
                <div style={{ marginBottom: 10 }}>
                  <span className={`pill ${st.tone}`}>{st.text}</span>
                  {m.reason && <span className="small"> — {m.reason}</span>}
                </div>
              )}
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn" disabled={busy !== null} onClick={() => act("save", { action: "save", key, text }, "Saved")}>
                  Save
                </button>
                <button className="btn primary" disabled={busy !== null || !info.configured} onClick={() => act("submit", { action: "submit", key, text }, "Sent to WhatsApp for approval")} title={info.configured ? "" : "Connect WhatsApp first"}>
                  {busy === "submit" ? "Sending…" : "Save and send for approval"}
                </button>
                {m.status === "PENDING" && (
                  <button className="btn ghost" onClick={() => load(true)}>
                    Check approval
                  </button>
                )}
              </div>
              <p className="small" style={{ marginTop: 8 }}>WhatsApp reviews every new or changed message, usually within minutes to a day. Changing an approved message needs a new approval.</p>
            </div>
            <div>
              <div className="small" style={{ marginBottom: 4 }}>
                <b>Preview</b>
                {m.sample_company ? ` — as ${m.sample_company} will read it` : " — example"}
              </div>
              <div className="wa-bubble">{preview}</div>
            </div>
          </div>
        )}
      </div>

      <details className="card" style={{ padding: 16, marginTop: 16 }}>
        <summary className="section-t" style={{ cursor: "pointer" }}>
          Manual message — opens your own WhatsApp
        </summary>
        <p className="small">Used by the WhatsApp button and the send run for leads you message yourself from your own phone.</p>
        <div className="section-t">Your name (signs the message)</div>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Your name, NEXGEN" />
        <div className="section-t" style={{ marginTop: 14 }}>
          Message
        </div>
        <textarea className="input" rows={7} value={manual ?? ""} onChange={(e) => setManual(e.target.value)} />
        <div className="small" style={{ margin: "8px 0" }}>
          Placeholders:{" "}
          {WA_FIELDS.map((f) => (
            <button key={f.key} className="chip" onClick={() => setManual((t) => `${t ?? ""}{${f.key}}`)} title={f.help}>
              {`{${f.key}}`}
            </button>
          ))}
        </div>
        {sample && <div className="wa-bubble" style={{ marginBottom: 10 }}>{waMessage(sample, manual, name)}</div>}
        <button className="btn" disabled={busy !== null} onClick={() => act("manual", { template: manual, my_name: name }, "Manual message saved")}>
          Save manual message
        </button>
      </details>
    </>
  );
}
