"use client";

import { useEffect, useMemo, useState } from "react";
import { useFeed } from "@/components/feed";
import { api, DEFAULT_WA, waMessage, WA_FIELDS } from "@/components/util";

/*
 * The WhatsApp message, written once like the email template used to be. Each lead's "WhatsApp" button opens a chat
 * with that lead's own message already typed (their name, company, exact debt and the record it's on) — you press send.
 */
export default function WhatsAppPage() {
  const { feed, toast, refresh } = useFeed();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ template: string | null; my_name: string }>("/api/whatsapp").then((r) => {
      setText(r.template ?? DEFAULT_WA);
      setName(r.my_name ?? "");
    });
  }, []);
  const sample = feed?.leads.find((l) => l.direct_mobile) ?? null;
  const preview = useMemo(() => (sample ? waMessage(sample, text, name) : ""), [sample, text, name]);

  const save = async () => {
    setSaving(true);
    try {
      await api("/api/whatsapp", { method: "POST", json: { template: text, my_name: name } });
      toast("WhatsApp message saved");
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>WhatsApp message</h1>
          <p>Written once, filled in for each lead. The WhatsApp button on a lead opens the chat with its own message typed in — you press send, then tick Contacted.</p>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <div className="card" style={{ padding: 16 }}>
          <div className="section-t">Your name (signs the message)</div>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Your name, NEXGEN" />
          <div className="section-t" style={{ marginTop: 14 }}>
            Message
          </div>
          <textarea className="input" rows={9} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="small" style={{ margin: "8px 0" }}>
            Placeholders:{" "}
            {WA_FIELDS.map((f) => (
              <button key={f.key} className="chip" onClick={() => setText((t) => `${t}{${f.key}}`)} title={f.help}>
                {`{${f.key}}`}
              </button>
            ))}
          </div>
          <div className="row">
            <button className="btn primary" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button className="btn ghost" onClick={() => setText(DEFAULT_WA)}>
              Reset to the default
            </button>
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div className="section-t">Preview{sample ? ` — ${sample.company_name}` : ""}</div>
          {sample ? <div className="wa-bubble">{preview}</div> : <p className="small">No lead with a number yet to preview with.</p>}
          <p className="small" style={{ marginTop: 10 }}>
            WhatsApp only allows a business to send messages automatically to people who agreed to receive them, so each message is opened for you to send yourself — that keeps your number from being blocked.
          </p>
        </div>
      </div>
    </>
  );
}
