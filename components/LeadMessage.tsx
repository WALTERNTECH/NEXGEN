"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { NOTE_KEY_NAME } from "@/lib/noteKeys";
import { useFeed } from "./feed";
import { IWhatsApp } from "./icons";
import { api, waOpenMode } from "./util";
import { chatLink, compose, PLACEHOLDER, type Target, type WaResp } from "./WaSend";

const ta = { width: "100%", resize: "vertical" as const, fontFamily: "inherit" };

/**
 * This lead's WhatsApp DM. It fills itself in: the opening written from the company's record, then the message saved
 * in Settings for its category. You add your own lines below and save the full DM for this lead; from then on, opening
 * this lead — or sending from Message on WhatsApp — uses exactly that DM. Brazil in Portuguese, US in English.
 */
export function LeadMessage({ id, onSent }: { id: string; onSent?: () => void }) {
  const { toast } = useFeed();
  const [t, setT] = useState<Target | null>(null);
  const [name, setName] = useState("");
  const [opener, setOpener] = useState("");
  const [tpl, setTpl] = useState("");
  const [body, setBody] = useState("");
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
          // Saved for this lead: exactly that. Not yet: the record's opening and the category's message.
          setOpener(x.saved_at ? (x.opener ?? x.situation) : x.situation);
          setTpl(x.saved_at ? (x.tpl ?? "") : x.category_text);
          setBody(x.saved_at ? (x.body ?? "") : "");
        })
        .catch((e) => toast((e as Error).message, true)),
    [id, toast],
  );
  useEffect(() => {
    load();
  }, [load]);

  if (!t || !t.phone) return null;
  const pt = t.lang === "pt";
  const same = (a: string | null, b: string) => (a ?? "").trim() === b.trim();
  const dirty = !t.saved_at || !same(t.opener ?? t.situation, opener) || !same(t.tpl, tpl) || !same(t.body, body);
  const full = compose(opener, tpl, body, name);
  const recordMoved = Boolean(t.saved_at) && !same(t.opener, t.situation);

  const save = async () => {
    setBusy("save");
    try {
      await api("/api/wa-note", { method: "POST", json: { action: "save_lead", id, opener, tpl, body } });
      toast("DM saved for this lead");
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const reset = async () => {
    if (!confirm("Start this lead's DM again from the record's opening and the category message?")) return;
    setBusy("reset");
    try {
      await api("/api/wa-note", { method: "POST", json: { action: "reset_lead", id } });
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  const translate = async () => {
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
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div className="section-t" style={{ margin: 0 }}>
          WhatsApp DM for this lead
        </div>
        <span className={`pill ${t.saved_at ? "green" : "gray"}`}>{t.saved_at ? "Saved" : "Not saved yet"}</span>
      </div>
      <div className="small" style={{ marginBottom: 8 }}>
        {NOTE_KEY_NAME[t.key]} · {pt ? "in Portuguese" : "in English"}.{" "}
        {t.saved_at ? "Opening the chat sends exactly this DM." : "Filled in from the record and your category message — add your lines and save."}
      </div>

      <label className="small" style={{ display: "block", margin: "0 0 4px" }}>
        <b>1. Opening</b> — this company&apos;s situation, no sources named
      </label>
      <textarea className="input" rows={8} value={opener} onChange={(e) => setOpener(e.target.value)} style={ta} />
      {recordMoved && (
        <button className="btn sm ghost" onClick={() => setOpener(t.situation)} style={{ marginTop: 4 }} title="The record has changed since you saved this DM">
          Use the latest opening from the record
        </button>
      )}

      <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
        <b>2. Category message</b> —{" "}
        <Link href="/settings#wa-messages">from Settings</Link>
      </label>
      {tpl.trim() || t.category_text.trim() ? (
        <textarea className="input" rows={4} value={tpl} onChange={(e) => setTpl(e.target.value)} style={ta} />
      ) : (
        <div className="notice small">
          No message saved for {NOTE_KEY_NAME[t.key]} yet. <Link href="/settings#wa-messages">Save one in Settings</Link> and every lead in this category starts with it.
        </div>
      )}

      <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
        <b>3. Your message</b> — for this lead only
      </label>
      <textarea className="input" rows={4} value={body} placeholder={PLACEHOLDER[t.lang]} onChange={(e) => setBody(e.target.value)} style={ta} />
      {pt && (
        <button className="btn sm ghost" disabled={busy !== null || !body.trim()} onClick={translate} style={{ marginTop: 4 }} title="Typed it in English? Only your text is sent to the translator.">
          {busy === "tr" ? "Translating…" : "Translate my text to Portuguese"}
        </button>
      )}

      <div className="small" style={{ margin: "12px 0 4px" }}>
        <b>The full DM {t.person ? t.person.split(" ")[0] : "they"} will receive</b>
        {name ? "" : " (add your name in Settings → WhatsApp messages to sign it)"}
      </div>
      <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflow: "auto" }}>
        {full}
      </div>

      <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <button className="btn" disabled={busy !== null || !dirty} onClick={save}>
          {busy === "save" ? "Saving…" : dirty ? "Save full DM" : "Saved"}
        </button>
        <button className="btn primary" disabled={busy !== null || dirty} onClick={open} title={dirty ? "Save the DM first" : ""}>
          <IWhatsApp /> {opened ? "Open again" : "Open chat with this DM"}
        </button>
        {opened && (
          <button className="btn" disabled={busy !== null} onClick={sent}>
            Sent — tick Contacted
          </button>
        )}
        {t.saved_at && (
          <button className="btn sm ghost" disabled={busy !== null} onClick={reset}>
            Start again
          </button>
        )}
      </div>
    </div>
  );
}
