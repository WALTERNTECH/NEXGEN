"use client";

import { useCallback, useEffect, useState } from "react";
import { NOTE_KEYS, type NoteKey } from "@/lib/noteKeys";
import { useFeed } from "./feed";
import { api } from "./util";
import { compose, PLACEHOLDER } from "./WaSend";

type Resp = { note: Record<string, string>; my_name: string; samples: Partial<Record<NoteKey, { company: string; situation: string }>> };

/**
 * Settings → WhatsApp messages: one message per category. Opening a lead fills its WhatsApp message with the opening
 * written from that company's record, then the message saved here for its category; you add your own lines below
 * and save that lead's full message. Brazilian categories are written in Portuguese.
 */
export function WaTemplates() {
  const { toast } = useFeed();
  const [data, setData] = useState<Resp | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<Resp>("/api/wa-note?templates=1")
        .then((r) => {
          setData(r);
          setDraft(r.note);
          setName(r.my_name);
        })
        .catch((e) => toast((e as Error).message, true)),
    [toast],
  );
  useEffect(() => {
    load();
  }, [load]);
  // Opened from a lead or from Message on WhatsApp: bring this card into view once it has loaded.
  useEffect(() => {
    if (data && window.location.hash === "#wa-messages") document.getElementById("wa-messages")?.scrollIntoView({ block: "start" });
  }, [data]);

  if (!data) return <p className="small">Loading…</p>;
  const dirty = name !== data.my_name || NOTE_KEYS.some((k) => (draft[k.key] ?? "") !== (data.note[k.key] ?? ""));

  const save = async () => {
    setBusy("save");
    try {
      await api("/api/wa-note", { method: "POST", json: { action: "save", my_name: name, ...Object.fromEntries(NOTE_KEYS.map((k) => [k.key, draft[k.key] ?? ""])) } });
      toast("WhatsApp messages saved");
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const translate = async (k: NoteKey) => {
    setBusy(k);
    try {
      const r = await api<{ text: string; via: string }>("/api/wa-note", { method: "POST", json: { action: "translate", text: draft[k] } });
      setDraft({ ...draft, [k]: r.text });
      toast(`Translated to Portuguese (${r.via}) — read it over, then save`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <p className="sub" style={{ margin: 0 }}>
        One message per category. When you open a lead, its WhatsApp message starts with the opening written from that company&apos;s situation, then the message saved
        here for its category. You add your own lines below it and save that lead&apos;s full message. Brazilian companies get the whole message in Portuguese, US
        companies in English.
      </p>
      {NOTE_KEYS.map((k) => {
        const s = data.samples[k.key];
        const text = draft[k.key] ?? "";
        return (
          <div key={k.key} className="field">
            <label>
              <b>{k.label}</b>
              {(data.note[k.key] ?? "").trim() ? <span className="pill green" style={{ marginLeft: 6 }}>Saved</span> : <span className="pill gray" style={{ marginLeft: 6 }}>Not set</span>}
            </label>
            {s && (
              <details style={{ margin: "4px 0 6px" }}>
                <summary className="small">See it under a real opening ({s.company})</summary>
                <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", marginTop: 6, maxHeight: 280, overflow: "auto" }}>
                  {compose(s.situation, text, "", name)}
                </div>
              </details>
            )}
            <textarea
              className="input"
              rows={4}
              value={text}
              placeholder={PLACEHOLDER[k.lang]}
              onChange={(e) => setDraft({ ...draft, [k.key]: e.target.value })}
              style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
            />
            {k.lang === "pt" && (
              <button className="btn sm ghost" style={{ marginTop: 4, alignSelf: "flex-start" }} disabled={busy !== null || !text.trim()} onClick={() => translate(k.key)} title="Only this text is sent to the translator">
                {busy === k.key ? "Translating…" : "Translate to Portuguese"}
              </button>
            )}
          </div>
        );
      })}
      <div className="field">
        <label>Your name (signs every message)</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Signed at the end" style={{ maxWidth: 280 }} />
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy !== null || !dirty} onClick={save}>
          {busy === "save" ? "Saving…" : dirty ? "Save messages" : "Saved"}
        </button>
      </div>
    </div>
  );
}
