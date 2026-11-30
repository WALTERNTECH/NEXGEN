"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useFeed } from "./feed";
import { IWhatsApp, IX } from "./icons";
import { api, canWhatsApp, money, phoneTag, placeOf, prettyPhone, waLink, waMessage, type Lead } from "./util";

/*
 * Send run: goes through every not-yet-contacted lead that can get WhatsApp, one after another. Each one opens the chat
 * with its own message typed in; you press send in WhatsApp, come back and press "Sent — next", which ticks Contacted
 * and brings up the next lead. Enter does the next step, so a run is two keystrokes per lead.
 *
 * It never sends by itself: WhatsApp only lets a business send automatically to people who agreed to receive messages,
 * and automated messages to everyone else get the sending number banned.
 */
export function SendRun({ leads, onClose }: { leads: Lead[]; onClose: () => void }) {
  const { feed, refresh, toast } = useFeed();
  const [queue] = useState(() => leads.filter((l) => canWhatsApp(l) && !l.reached_at));
  const [i, setI] = useState(0);
  const [opened, setOpened] = useState(false);
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState(false);
  const l = queue[i];
  const link = l ? waLink(l, feed?.wa?.template, feed?.wa?.my_name) : undefined;

  const next = useCallback(() => {
    setOpened(false);
    setI((n) => n + 1);
  }, []);
  const open = useCallback(() => {
    if (!link) return;
    window.open(link, "_blank", "noopener");
    setOpened(true);
  }, [link]);
  const markSent = useCallback(async () => {
    if (!l || busy) return;
    setBusy(true);
    try {
      await api(`/api/leads/${l.id}`, { method: "POST", json: { action: "reached", on: true } });
      setSent((n) => n + 1);
      next();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }, [l, busy, next, toast]);
  const close = useCallback(() => {
    if (sent) refresh();
    onClose();
  }, [sent, refresh, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Enter" || !l) return;
      e.preventDefault();
      if (opened) void markSent();
      else open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [l, opened, open, markSent, close]);

  const tag = l ? phoneTag(l) : null;
  // Rendered on <body>: the page wrapper animates, which would otherwise pin this window to the page instead of the screen.
  return createPortal(
    <>
      <div className="scrim" onClick={close} />
      <div className="sendrun card" role="dialog" aria-label="WhatsApp send run">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <b>WhatsApp send run</b>
            <div className="small">
              {l ? `Lead ${i + 1} of ${queue.length}` : "Finished"} · {sent} sent
            </div>
          </div>
          <button className="iconbtn" onClick={close} aria-label="Close">
            <IX />
          </button>
        </div>
        <div className="sendrun-bar">
          <i style={{ width: `${queue.length ? (Math.min(i, queue.length) / queue.length) * 100 : 100}%` }} />
        </div>

        {!queue.length ? (
          <p className="small">Every lead that can get WhatsApp is already ticked Contacted.</p>
        ) : !l ? (
          <p>
            Done — {sent} message{sent === 1 ? "" : "s"} sent and ticked Contacted.
          </p>
        ) : (
          <>
            <div style={{ margin: "12px 0 8px" }}>
              <div style={{ fontWeight: 650 }}>{l.dba || l.company_name}</div>
              <div className="small">
                {l.founder_full_name ?? "—"}
                {l.founder_title ? `, ${l.founder_title}` : ""} · {prettyPhone(l.direct_mobile!)} {tag && <span className={`pill ${tag.tone}`}>{tag.text}</span>}
              </div>
              <div className="small">
                {money(l.debt_amount, l.currency) ?? money(l.tax_debt, l.currency)} · {l.figures_source ?? l.distress_type} · {placeOf(l)}
              </div>
            </div>
            <div className="wa-bubble">{waMessage(l, feed?.wa?.template, feed?.wa?.my_name)}</div>
            <div className="row" style={{ marginTop: 12, flexWrap: "wrap", gap: 8 }}>
              {!opened ? (
                <a className="btn primary" href={link} target="_blank" rel="noreferrer" onClick={() => setOpened(true)}>
                  <IWhatsApp /> Open in WhatsApp
                </a>
              ) : (
                <button className="btn primary" onClick={markSent} disabled={busy}>
                  {busy ? "Saving…" : "Sent — next"}
                </button>
              )}
              {opened && (
                <a className="btn" href={link} target="_blank" rel="noreferrer">
                  Open again
                </a>
              )}
              <button className="btn ghost" onClick={next}>
                Skip
              </button>
            </div>
            <p className="small" style={{ marginTop: 10 }}>
              Press Enter to open the chat, send it in WhatsApp, then Enter again to tick Contacted and move on.
            </p>
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
