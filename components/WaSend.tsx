"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useFeed } from "./feed";
import { IWhatsApp, IX } from "./icons";
import { api, prettyPhone, setWaOpenMode, waNumber, waOpenMode, WA_OPEN_LABEL, type WaOpen } from "./util";

type Lang = "en" | "pt";
/** One lead: the opening written from its record, and the message you saved for it (opener/body), if any. */
export type Target = { id: string; company: string; person: string | null; phone: string | null; lang: Lang; situation: string; opener: string | null; body: string | null; saved_at: string | null };
export type WaResp = { note: Record<Lang, string>; my_name: string; targets: Target[] };
type Resp = WaResp;

const LANG_NAME: Record<Lang, string> = { en: "English — US companies", pt: "Português — empresas do Brasil" };
export const PLACEHOLDER: Record<Lang, string> = {
  en: "Type your message here — e.g. who you are, how you help companies in this situation, and what you'd like them to do (reply, or a short call).",
  pt: "Escreva aqui sua mensagem — por exemplo, quem você é, como ajuda empresas nessa situação e o que gostaria que fizessem (responder ou uma ligação rápida).",
};

export const compose = (sit: string, text: string, name: string) => [sit, text.trim(), name.trim()].filter(Boolean).join("\n\n");

export function chatLink(phone: string, text: string, mode: WaOpen) {
  const d = waNumber(phone);
  const t = encodeURIComponent(text);
  if (mode === "app") return `whatsapp://send?phone=${d}&text=${t}`;
  if (mode === "web") return `https://web.whatsapp.com/send?phone=${d}&text=${t}`;
  return `https://wa.me/${d}?text=${t}`;
}

/**
 * WhatsApp message to the leads on WhatsApp: each message opens with that company's situation (filled in for each lead,
 * no sources named), then the text you type, then your name. Save it, then go through the leads one by one: NEXGEN
 * opens the chat in your WhatsApp with the message typed in, you press Send there, and NEXGEN ticks the lead Contacted.
 */
export function WaSend({ view, onClose }: { view: string; onClose: () => void }) {
  const { toast, refresh } = useFeed();
  const [data, setData] = useState<Resp | null>(null);
  const [draft, setDraft] = useState<Record<Lang, string>>({ en: "", pt: "" });
  const [name, setName] = useState("");
  const [lang, setLang] = useState<Lang>("pt");
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"write" | "send">("write");
  const [i, setI] = useState(0);
  const [opened, setOpened] = useState(false);
  const [counts, setCounts] = useState({ sent: 0, skipped: 0 });
  const [mode, setMode] = useState<WaOpen>(() => waOpenMode());

  const load = useCallback(
    () =>
      api<Resp>(`/api/wa-note?view=${encodeURIComponent(view)}`)
        .then((r) => {
          setData(r);
          setDraft(r.note);
          setName(r.my_name);
          const langs = new Set(r.targets.map((t) => t.lang));
          if (!langs.has("pt") && langs.has("en")) setLang("en");
        })
        .catch((e) => toast((e as Error).message, true)),
    [view, toast],
  );
  useEffect(() => {
    load();
  }, [load]);

  const byLang = useMemo(() => ({ en: data?.targets.filter((t) => t.lang === "en") ?? [], pt: data?.targets.filter((t) => t.lang === "pt") ?? [] }), [data]);
  const samples = byLang[lang];
  const sample = samples.length ? samples[pick % samples.length] : null;
  const dirty = Boolean(data) && (draft.en !== data!.note.en || draft.pt !== data!.note.pt || name !== data!.my_name);
  // Only leads whose language has a saved message can be sent.
  const queue = useMemo(() => (data?.targets ?? []).filter((t) => t.phone && (t.body ?? data!.note[t.lang]).trim()), [data]);
  const cur = queue[i];

  const save = async () => {
    setBusy(true);
    try {
      await api("/api/wa-note", { method: "POST", json: { action: "save", en: draft.en, pt: draft.pt, my_name: name } });
      toast("Message saved");
      await load();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const message = (t: Target) => compose(t.opener ?? t.situation, t.body ?? data!.note[t.lang], data!.my_name);
  const ownSaved = (data?.targets ?? []).filter((t) => t.saved_at).length;
  const translate = async () => {
    if (!draft.pt.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ text: string; via: string }>("/api/wa-note", { method: "POST", json: { action: "translate", text: draft.pt } });
      setDraft({ ...draft, pt: r.text });
      toast(`Translated to Portuguese (${r.via}) — read it over, then save`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const open = () => {
    if (!cur?.phone) return;
    const url = chatLink(cur.phone, message(cur), mode);
    if (mode === "app") window.location.href = url;
    else window.open(url, "nexgen-wa");
    setOpened(true);
  };
  const next = async (sent: boolean) => {
    if (!cur) return;
    if (sent) {
      setBusy(true);
      try {
        await api("/api/wa-note", { method: "POST", json: { action: "sent", id: cur.id } });
      } catch (e) {
        toast((e as Error).message, true);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    setCounts((c) => (sent ? { ...c, sent: c.sent + 1 } : { ...c, skipped: c.skipped + 1 }));
    setOpened(false);
    setI((n) => n + 1);
  };

  const close = () => {
    if (counts.sent) refresh();
    onClose();
  };

  return createPortal(
    <>
      <div className="scrim" onClick={close} />
      <div className="sendrun card" role="dialog" aria-label="Message on WhatsApp" style={{ width: "min(680px, calc(100vw - 24px))" }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <b>Message on WhatsApp</b>
          <button className="iconbtn" onClick={close} aria-label="Close">
            <IX />
          </button>
        </div>
        {!data ? (
          <p className="small">Loading…</p>
        ) : stage === "write" ? (
          <>
            <p className="small" style={{ marginTop: 8 }}>
              {data.targets.length.toLocaleString()} lead{data.targets.length === 1 ? "" : "s"} in this view are on WhatsApp and not contacted yet ({byLang.pt.length} in Brazil,{" "}
              {byLang.en.length} in the US). Each message opens with that company&apos;s own situation — filled in for every lead, without naming where it comes from — then your
              text below it, then your name. Brazilian leads get the whole message in Portuguese.
              {ownSaved ? ` ${ownSaved} lead${ownSaved === 1 ? " has" : "s have"} a message you saved for that lead alone — they get that one.` : ""} To write one lead&apos;s own message, open the lead.
            </p>
            <div className="chips" style={{ margin: "8px 0" }}>
              {(["pt", "en"] as const).map((k) => (
                <button key={k} className={`chip ${lang === k ? "on" : ""}`} onClick={() => (setLang(k), setPick(0))}>
                  {LANG_NAME[k]} ({byLang[k].length}){data.note[k].trim() ? " ✓" : ""}
                </button>
              ))}
            </div>

            <div className="small" style={{ marginBottom: 4, display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>
                <b>Filled in for each lead</b>
                {sample ? ` — showing ${sample.company}` : ""}
              </span>
              {samples.length > 1 && (
                <button className="btn sm ghost" onClick={() => setPick((p) => p + 1)}>
                  Next lead ({(pick % samples.length) + 1}/{samples.length})
                </button>
              )}
            </div>
            <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", opacity: 0.9 }}>
              {sample ? sample.opener ?? sample.situation : lang === "pt" ? "Nenhum lead em português nesta visão." : "No US leads in this view."}
            </div>

            <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
              <b>Your message</b> (goes below it, the same for every {lang === "pt" ? "Brazil" : "US"} lead)
            </label>
            <textarea
              className="input"
              rows={6}
              value={draft[lang]}
              placeholder={PLACEHOLDER[lang]}
              onChange={(e) => setDraft({ ...draft, [lang]: e.target.value })}
              style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
            />
            {lang === "pt" && (
              <button className="btn sm ghost" disabled={busy || !draft.pt.trim()} onClick={translate} style={{ marginTop: 4 }} title="Typed it in English? This puts your text into Portuguese. Only your text is sent to the translator.">
                Translate my text to Portuguese
              </button>
            )}
            <div className="row" style={{ gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
              <label className="small" htmlFor="wa-name">
                Your name
              </label>
              <input id="wa-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Signed at the end" style={{ width: 220 }} />
            </div>

            {sample && (draft[lang].trim() || name.trim()) && (
              <>
                <div className="small" style={{ margin: "12px 0 4px" }}>
                  <b>What {sample.person ? sample.person.split(" ")[0] : "they"} will receive</b>
                </div>
                <div className="wa-bubble" style={{ whiteSpace: "pre-wrap" }}>
                  {compose(sample.opener ?? sample.situation, sample.body ?? draft[lang], name)}
                </div>
              </>
            )}

            <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn" disabled={busy || !dirty} onClick={save}>
                {busy ? "Saving…" : dirty ? "Save message" : "Saved"}
              </button>
              <button
                className="btn primary"
                disabled={busy || dirty || !queue.length}
                title={dirty ? "Save the message first" : !queue.length ? "Save a message for the language of these leads first" : ""}
                onClick={() => (setStage("send"), setI(0))}
              >
                <IWhatsApp /> Start sending ({queue.length.toLocaleString()})
              </button>
            </div>
            {dirty && <p className="small" style={{ marginTop: 6 }}>Save the message to start sending.</p>}
          </>
        ) : (
          <>
            <div className="row small" style={{ gap: 8, alignItems: "center", margin: "8px 0", flexWrap: "wrap" }}>
              <span>Open chats in</span>
              <select className="input" value={mode} onChange={(e) => (setMode(e.target.value as WaOpen), setWaOpenMode(e.target.value as WaOpen))} style={{ padding: "4px 8px", width: "auto" }}>
                {(Object.keys(WA_OPEN_LABEL) as WaOpen[]).map((m) => (
                  <option key={m} value={m}>
                    {WA_OPEN_LABEL[m]}
                  </option>
                ))}
              </select>
              <span>
                · {Math.min(i + 1, queue.length)} of {queue.length} · {counts.sent} sent · {counts.skipped} skipped
              </span>
            </div>
            <div className="sendrun-bar">
              <i style={{ width: `${queue.length ? (i / queue.length) * 100 : 0}%` }} />
            </div>
            {cur ? (
              <>
                <div style={{ margin: "12px 0 6px" }}>
                  <b>{cur.company}</b>
                  <div className="small">
                    {cur.person ?? "No name on record"} · {cur.phone ? prettyPhone(cur.phone) : ""}
                  </div>
                </div>
                <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", maxHeight: 260, overflow: "auto" }}>
                  {message(cur)}
                </div>
                <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                  <button className="btn primary" onClick={open} disabled={busy}>
                    <IWhatsApp /> {opened ? "Open again" : "Open chat with this message"}
                  </button>
                  <button className="btn" onClick={() => next(true)} disabled={busy || !opened} title={opened ? "" : "Open the chat and press Send in WhatsApp first"}>
                    Sent — next
                  </button>
                  <button className="btn ghost" onClick={() => next(false)} disabled={busy}>
                    Skip
                  </button>
                </div>
                <p className="small" style={{ marginTop: 8 }}>
                  WhatsApp opens with the message typed in. Press Send there, come back, and press <b>Sent — next</b>: NEXGEN ticks the lead Contacted and brings up the next one.
                </p>
              </>
            ) : (
              <>
                <p style={{ margin: "12px 0" }}>
                  Done — {counts.sent} sent, {counts.skipped} skipped.
                </p>
                <button className="btn primary" onClick={close}>
                  Close
                </button>
              </>
            )}
            {cur && (
              <button className="btn sm ghost" style={{ marginTop: 6 }} onClick={() => setStage("write")}>
                ← Edit the message
              </button>
            )}
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
