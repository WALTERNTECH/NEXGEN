"use client";

import { useCallback, useEffect, useState } from "react";
import { useFeed } from "./feed";
import { IWhatsApp } from "./icons";
import { api, waOpenMode } from "./util";
import { chatLink, compose, PLACEHOLDER, type Target, type WaResp } from "./WaSend";

/**
 * This lead's own WhatsApp message: the opening written from its record (edit it if you like), your text below it, and
 * your name. Save it once and every time you open this lead's chat — here or in Message on WhatsApp — it starts with
 * exactly this message, ready to send. Brazilian leads get the whole message in Portuguese.
 */
export function LeadMessage({ id, onSent }: { id: string; onSent?: () => void }) {
  const { toast } = useFeed();
  const [t, setT] = useState<Target | null>(null);
  const [name, setName] = useState("");
  const [opener, setOpener] = useState("");
  const [body, setBody] = useState("");
  const [saved, setSaved] = useState({ opener: "", body: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);

  const load = useCallback(
    () =>
      api<WaResp>(`/api/wa-note?id=${id}`)
        .then((r) => {
          const x = r.targets[0];
          if (!x) return;
          setT(x);
          setName(r.my_name);
          const o = x.opener ?? x.situation;
          const b = x.body ?? r.note[x.lang] ?? "";
          setOpener(o);
          setBody(b);
          setSaved({ opener: x.opener ?? "", body: x.body ?? "" });
        })
        .catch((e) => toast((e as Error).message, true)),
    [id, toast],
  );
  useEffect(() => {
    load();
  }, [load]);

  if (!t || !t.phone) return null;
  const pt = t.lang === "pt";
  const dirty = opener.trim() !== (saved.opener || t.situation).trim() || body.trim() !== saved.body.trim() || !t.saved_at;
  const full = compose(opener, body, name);

  const save = async () => {
    setBusy("save");
    try {
      // The opening is kept only when you changed it; otherwise it is rewritten from the record as the record moves.
      await api("/api/wa-note", { method: "POST", json: { action: "save_lead", id, opener: opener.trim() === t.situation.trim() ? "" : opener, body } });
      toast("Message saved for this lead");
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const translate = async () => {
    if (!body.trim()) return;
    setBusy("tr");
    try {
      const r = await api<{ text: string; via: string }>("/api/wa-note", { method: "POST", json: { action: "translate", text: body } });
      setBody(r.text);
      toast(`Translated to Portuguese (${r.via}) — read it over, then save`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const open = () => {
    const mode = waOpenMode();
    const url = chatLink(t.phone!, full, mode);
    if (mode === "app") window.location.href = url;
    else window.open(url, "nexgen-wa");
    setOpened(true);
  };
  const sent = async () => {
    setBusy("sent");
    try {
      await api("/api/wa-note", { method: "POST", json: { action: "sent", id } });
      toast("Ticked Contacted");
      setOpened(false);
      onSent?.();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card" style={{ padding: 14 }}>
      <div className="section-t" style={{ margin: 0 }}>
        WhatsApp message for this lead
      </div>
      <div className="small" style={{ marginBottom: 8 }}>
        {pt ? "In Portuguese, the language they speak. " : ""}
        {t.saved_at ? "Saved — opening the chat starts with exactly this message." : "Not saved yet: edit it, then save."}
      </div>

      <label className="small" style={{ display: "block", margin: "0 0 4px" }}>
        <b>Opening</b> — written from this company&apos;s situation, no sources named
      </label>
      <textarea className="input" rows={8} value={opener} onChange={(e) => setOpener(e.target.value)} style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }} />
      {opener.trim() !== t.situation.trim() && (
        <button className="btn sm ghost" onClick={() => setOpener(t.situation)} style={{ marginTop: 4 }}>
          Back to the opening from the record
        </button>
      )}

      <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
        <b>Your message</b> — below the opening
      </label>
      <textarea
        className="input"
        rows={5}
        value={body}
        placeholder={PLACEHOLDER[t.lang]}
        onChange={(e) => setBody(e.target.value)}
        style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
      />
      {pt && (
        <button className="btn sm ghost" disabled={busy !== null || !body.trim()} onClick={translate} style={{ marginTop: 4 }} title="Typed it in English? This puts your text into Portuguese. Only your text is sent to the translator.">
          {busy === "tr" ? "Translating…" : "Translate my text to Portuguese"}
        </button>
      )}

      <div className="small" style={{ margin: "12px 0 4px" }}>
        <b>What {t.person ? t.person.split(" ")[0] : "they"} will receive</b>
        {name ? "" : " (add your name in Message on WhatsApp to sign it)"}
      </div>
      <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", maxHeight: 320, overflow: "auto" }}>
        {full}
      </div>

      <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <button className="btn" disabled={busy !== null || !dirty} onClick={save}>
          {busy === "save" ? "Saving…" : dirty ? "Save message" : "Saved"}
        </button>
        <button className="btn primary" disabled={busy !== null || dirty} onClick={open} title={dirty ? "Save the message first" : ""}>
          <IWhatsApp /> {opened ? "Open again" : "Open chat with this message"}
        </button>
        {opened && (
          <button className="btn" disabled={busy !== null} onClick={sent}>
            Sent — tick Contacted
          </button>
        )}
      </div>
    </div>
  );
}
