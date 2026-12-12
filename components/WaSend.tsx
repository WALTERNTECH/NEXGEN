"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { NOTE_KEY_NAME, type NoteKey } from "@/lib/noteKeys";
import { useFeed } from "./feed";
import { IWhatsApp, IX } from "./icons";
import { api, prettyPhone, setWaOpenMode, waNumber, waOpenMode, WA_OPEN_LABEL, type WaOpen } from "./util";

type Lang = "en" | "pt";
/**
 * One lead: the opening written from its record now, your message for its category (Settings), and — once you saved
 * this lead's message — exactly what you saved (opener / tpl / body).
 */
export type Target = {
  id: string;
  company: string;
  person: string | null;
  phone: string | null;
  lang: Lang;
  key: NoteKey;
  situation: string;
  category_text: string;
  opener: string | null;
  tpl: string | null;
  body: string | null;
  saved_at: string | null;
};
export type WaResp = { note: Record<string, string>; my_name: string; targets: Target[] };

export const PLACEHOLDER: Record<Lang, string> = {
  en: "Type your message here — e.g. who you are, how you help companies in this situation, and what you'd like them to do (reply, or a short call).",
  pt: "Escreva aqui sua mensagem — por exemplo, quem você é, como ajuda empresas nessa situação e o que gostaria que fizessem (responder ou uma ligação rápida).",
};

/** The whole DM: opening, category message, your own lines, your name. */
export const compose = (opening: string, tpl: string, body: string, name: string) => [opening, tpl, body, name].map((s) => (s ?? "").trim()).filter(Boolean).join("\n\n");

/** The DM for a lead: exactly what you saved for it, or else the opening from its record + its category's message. */
export const leadMessage = (t: Target, name: string) =>
  t.saved_at ? compose(t.opener ?? t.situation, t.tpl ?? "", t.body ?? "", name) : compose(t.situation, t.category_text, "", name);

export function chatLink(phone: string, text: string, mode: WaOpen) {
  const d = waNumber(phone);
  const t = encodeURIComponent(text);
  if (mode === "app") return `whatsapp://send?phone=${d}&text=${t}`;
  if (mode === "web") return `https://web.whatsapp.com/send?phone=${d}&text=${t}`;
  return `https://wa.me/${d}?text=${t}`;
}

/**
 * Message on WhatsApp, lead by lead: each lead gets the message you saved for it, or else the opening from its record
 * followed by the message saved in Settings for its category (Portuguese for Brazil). NEXGEN opens the chat in your
 * WhatsApp with it typed in, you press Send there, and NEXGEN ticks the lead Contacted.
 */
export function WaSend({ view, onClose }: { view: string; onClose: () => void }) {
  const { toast, refresh } = useFeed();
  const [data, setData] = useState<WaResp | null>(null);
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"check" | "send">("check");
  const [i, setI] = useState(0);
  const [opened, setOpened] = useState(false);
  const [counts, setCounts] = useState({ sent: 0, skipped: 0 });
  const [mode, setMode] = useState<WaOpen>(() => waOpenMode());

  const load = useCallback(
    () =>
      api<WaResp>(`/api/wa-note?view=${encodeURIComponent(view)}`)
        .then(setData)
        .catch((e) => toast((e as Error).message, true)),
    [view, toast],
  );
  useEffect(() => {
    load();
  }, [load]);

  const all = useMemo(() => data?.targets.filter((t) => t.phone) ?? [], [data]);
  const ready = (t: Target) => Boolean(t.saved_at || t.category_text.trim());
  const queue = useMemo(() => all.filter(ready), [all]);
  const own = all.filter((t) => t.saved_at).length;
  const missing = [...new Set(all.filter((t) => !ready(t)).map((t) => t.key))];
  const sample = queue.length ? queue[pick % queue.length] : null;
  const cur = queue[i];

  const open = () => {
    if (!cur?.phone) return;
    const url = chatLink(cur.phone, leadMessage(cur, data!.my_name), mode);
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
        ) : stage === "check" ? (
          <>
            <p className="small" style={{ marginTop: 8 }}>
              {all.length.toLocaleString()} lead{all.length === 1 ? "" : "s"} in this view {all.length === 1 ? "is" : "are"} on WhatsApp and not contacted yet.{" "}
              {own ? `${own.toLocaleString()} ${own === 1 ? "has" : "have"} the message you saved for that lead; ` : ""}
              the rest get the opening from their record and the message for their category from{" "}
              <Link href="/settings#wa-messages" onClick={close}>
                Settings → WhatsApp messages
              </Link>
              . Brazil in Portuguese, US in English.
            </p>
            {missing.length > 0 && (
              <div className="notice" style={{ marginTop: 6 }}>
                No message saved yet for: {missing.map((k) => NOTE_KEY_NAME[k]).join(", ")}. Those leads are left out until you save one in Settings, or a message on the
                lead itself.
              </div>
            )}
            {sample && (
              <>
                <div className="small" style={{ margin: "12px 0 4px", display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span>
                    <b>{sample.company}</b> will receive{sample.saved_at ? " (saved for this lead)" : ""}
                  </span>
                  {queue.length > 1 && (
                    <button className="btn sm ghost" onClick={() => setPick((p) => p + 1)}>
                      Next lead ({(pick % queue.length) + 1}/{queue.length})
                    </button>
                  )}
                </div>
                <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", maxHeight: 320, overflow: "auto" }}>
                  {leadMessage(sample, data.my_name)}
                </div>
              </>
            )}
            <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <button className="btn primary" disabled={!queue.length} onClick={() => (setStage("send"), setI(0))}>
                <IWhatsApp /> Start sending ({queue.length.toLocaleString()})
              </button>
            </div>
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
                  {leadMessage(cur, data.my_name)}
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
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
