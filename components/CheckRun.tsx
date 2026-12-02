"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useFeed } from "./feed";
import { IWhatsApp, IX } from "./icons";
import { api, money, phoneTag, placeOf, prettyPhone, setWaOpenMode, waCheckLink, waOpenMode, WA_OPEN_LABEL, type Lead, type WaOpen } from "./util";

const HOW: Record<WaOpen, string> = {
  page: "Opens WhatsApp's own page for the number (it shows the number). Click “Continue to chat”: if they're on WhatsApp the chat opens; if not, WhatsApp says the phone number is invalid.",
  app: "Opens the number straight in your WhatsApp app (WhatsApp Desktop must be installed and logged in): the chat opens, or WhatsApp says the number isn't on WhatsApp. Fastest.",
  web: "Opens the number in WhatsApp Web. Log in to WhatsApp Web in this browser first and close any other WhatsApp Web tab — otherwise it shows nothing.",
};

/*
 * Check run: steps through mobiles not yet checked on WhatsApp, one at a time, at your pace. Each number opens in
 * WhatsApp Web (no message); you see whether a chat opens or WhatsApp says the number isn't on it, and press Y or N.
 * NEXGEN records the answer and brings up the next lead. Nothing is checked without you looking.
 */
export function CheckRun({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { refresh, toast } = useFeed();
  const [i, setI] = useState(0);
  const [opened, setOpened] = useState(false);
  const [counts, setCounts] = useState({ yes: 0, no: 0, skipped: 0 });
  const [busy, setBusy] = useState(false);
  const [cache, setCache] = useState<Record<string, Lead | null>>({});
  const [tab, setTab] = useState<Window | null>(null);
  const [mode, setMode] = useState<WaOpen>(() => waOpenMode());

  // Load the current lead and the next two.
  useEffect(() => {
    for (const id of ids.slice(i, i + 3)) {
      if (id in cache) continue;
      setCache((c) => ({ ...c, [id]: null }));
      api<{ lead: Lead }>(`/api/leads/${id}`)
        .then((r) => setCache((c) => ({ ...c, [id]: r.lead })))
        .catch(() => setCache((c) => ({ ...c, [id]: null })));
    }
  }, [i, ids, cache]);
  const cur = ids[i] ? cache[ids[i]] : undefined;
  // Already checked meanwhile (e.g. in another tab): move on.
  useEffect(() => {
    if (cur && cur.wa_present != null) setI((n) => n + 1);
  }, [cur]);
  const l = cur && cur.wa_present == null && cur.direct_mobile ? cur : undefined;
  const loading = Boolean(ids[i]) && !l;

  const open = useCallback(() => {
    if (!l?.direct_mobile) return;
    const url = waCheckLink(l.direct_mobile, mode);
    if (mode === "app") {
      // whatsapp:// hands the number to the WhatsApp app; this page stays where it is.
      window.location.href = url;
      setOpened(true);
      return;
    }
    // Reuse one WhatsApp tab for the whole run.
    const w = tab && !tab.closed ? tab : null;
    if (w) {
      w.location.href = url;
      w.focus();
    } else setTab(window.open(url, "nexgen-wa-check"));
    setOpened(true);
  }, [l, tab, mode]);

  const answer = useCallback(
    async (value: boolean | null) => {
      if (!l || busy) return;
      if (value === null) {
        setCounts((c) => ({ ...c, skipped: c.skipped + 1 }));
        setOpened(false);
        setI((n) => n + 1);
        return;
      }
      setBusy(true);
      try {
        await api(`/api/leads/${l.id}`, { method: "POST", json: { action: "wa_present", value } });
        setCounts((c) => (value ? { ...c, yes: c.yes + 1 } : { ...c, no: c.no + 1 }));
        setOpened(false);
        setI((n) => n + 1);
      } catch (e) {
        toast((e as Error).message, true);
      } finally {
        setBusy(false);
      }
    },
    [l, busy, toast],
  );

  const close = useCallback(() => {
    if (counts.yes || counts.no) refresh();
    onClose();
  }, [counts, refresh, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      const k = e.key.toLowerCase();
      if (k === "escape") return close();
      if (!l) return;
      if (k === "enter" || k === "o") {
        e.preventDefault();
        open();
      } else if (k === "y") void answer(true);
      else if (k === "n") void answer(false);
      else if (k === "s") void answer(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [l, open, answer, close]);

  // Open the next number as soon as it's on screen, once the run has started.
  useEffect(() => {
    if (mode !== "app" && l && i > 0 && !opened && tab && !tab.closed) open();
  }, [l, i, opened, tab, open, mode]);

  const tag = l ? phoneTag(l) : null;
  return createPortal(
    <>
      <div className="scrim" onClick={close} />
      <div className="sendrun card" role="dialog" aria-label="WhatsApp check run">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <b>Check numbers on WhatsApp</b>
            <div className="small">
              {l || loading ? `Lead ${i + 1} of ${ids.length}` : "Finished"} · {counts.yes} on WhatsApp · {counts.no} not · {counts.skipped} skipped
            </div>
          </div>
          <button className="iconbtn" onClick={close} aria-label="Close">
            <IX />
          </button>
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="small">Open numbers in:</span>
          {(Object.keys(WA_OPEN_LABEL) as WaOpen[]).map((m) => (
            <button
              key={m}
              className={`chip ${mode === m ? "on" : ""}`}
              onClick={() => {
                setMode(m);
                setWaOpenMode(m);
                setTab(null);
                setOpened(false);
              }}
            >
              {WA_OPEN_LABEL[m]}
            </button>
          ))}
        </div>
        <div className="sendrun-bar">
          <i style={{ width: `${ids.length ? (Math.min(i, ids.length) / ids.length) * 100 : 100}%` }} />
        </div>

        {!ids.length ? (
          <p className="small">Every mobile here has already been checked.</p>
        ) : loading ? (
          <p className="small">Loading the next lead…</p>
        ) : !l ? (
          <p>Done — {counts.yes + counts.no} numbers checked.</p>
        ) : (
          <>
            <div style={{ margin: "12px 0 8px" }}>
              <div style={{ fontWeight: 650 }}>{l.dba || l.company_name}</div>
              <div className="small">
                {l.founder_full_name ?? "—"}
                {l.founder_title ? `, ${l.founder_title}` : ""}
              </div>
              <div style={{ fontSize: 18, fontWeight: 650, margin: "6px 0" }}>
                {prettyPhone(l.direct_mobile!)} {tag && <span className={`pill ${tag.tone}`}>{tag.text}</span>}
              </div>
              <div className="small">
                {money(l.debt_amount, l.currency) ?? money(l.tax_debt, l.currency)} · {placeOf(l)}
              </div>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <button className="btn" onClick={open}>
                <IWhatsApp /> {opened ? "Open again" : "Open on WhatsApp"}
              </button>
              <button className="btn primary" disabled={busy} onClick={() => answer(true)}>
                Y — On WhatsApp
              </button>
              <button className="btn" disabled={busy} onClick={() => answer(false)}>
                N — Not on WhatsApp
              </button>
              <button className="btn ghost" disabled={busy} onClick={() => answer(null)}>
                S — Skip
              </button>
            </div>
            <p className="small" style={{ marginTop: 10 }}>
              {HOW[mode]} Then press Y or N here.
            </p>
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
