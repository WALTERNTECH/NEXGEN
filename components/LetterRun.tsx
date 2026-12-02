"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFeed } from "./feed";
import { IX } from "./icons";
import { api } from "./util";

type Brief = { mode: "test" | "live" | null; setup_missing: string | null };
type Outcome = { id: string; ok: boolean; skipped?: boolean; message: string };

/**
 * Send letters to the leads in the current tab/filter that haven't had one: you choose how many, confirm (live letters
 * are printed, mailed and charged), and NEXGEN sends them in small batches with a running count. Stop any time.
 */
export function LetterRun({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { refresh, toast } = useFeed();
  const [brief, setBrief] = useState<Brief | null>(null);
  const [n, setN] = useState(Math.min(ids.length, 25));
  const [sure, setSure] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState({ ok: 0, skipped: 0, failed: 0, at: 0 });
  const [last, setLast] = useState<string | null>(null);
  const stop = useRef(false);

  useEffect(() => {
    api<Brief>("/api/letters?brief=1")
      .then(setBrief)
      .catch((e) => toast((e as Error).message, true));
  }, [toast]);

  const run = async () => {
    if (!brief?.mode) return;
    stop.current = false;
    setRunning(true);
    const list = ids.slice(0, n);
    let ok = 0,
      skipped = 0,
      failed = 0;
    for (let i = 0; i < list.length && !stop.current; i += 5) {
      try {
        const r = await api<{ results: Outcome[] }>("/api/letters", { method: "POST", json: { action: "send", ids: list.slice(i, i + 5), confirm: brief.mode } });
        for (const o of r.results) {
          if (o.ok) ok++;
          else if (o.skipped) skipped++;
          else {
            failed++;
            setLast(o.message);
          }
        }
      } catch (e) {
        failed += Math.min(5, list.length - i);
        setLast((e as Error).message);
      }
      setDone({ ok, skipped, failed, at: Math.min(i + 5, list.length) });
      if (failed >= 5 && ok === 0) {
        setLast((m) => `Stopped after repeated failures. ${m ?? ""}`);
        break;
      }
    }
    setRunning(false);
    refresh();
  };

  const live = brief?.mode === "live";
  return createPortal(
    <>
      <div className="scrim" onClick={() => !running && onClose()} />
      <div className="sendrun card" role="dialog" aria-label="Send letters">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <b>Send letters</b>
          <button className="iconbtn" onClick={() => (running ? (stop.current = true) : onClose())} aria-label="Close">
            <IX />
          </button>
        </div>
        {!brief ? (
          <p className="small">Loading…</p>
        ) : !brief.mode ? (
          <p className="small">
            Paste your Lob API key in{" "}
            <Link href="/settings" style={{ textDecoration: "underline" }}>
              Settings
            </Link>{" "}
            first.
          </p>
        ) : brief.setup_missing ? (
          <p className="small">
            {brief.setup_missing}:{" "}
            <Link href="/letters" style={{ textDecoration: "underline" }}>
              Letters
            </Link>
            .
          </p>
        ) : (
          <>
            <p className="small" style={{ marginTop: 8 }}>
              {ids.length.toLocaleString()} leads in this view have an address and no letter yet{live ? "" : " (test)"}. Newest record first. Leads whose group has no saved
              letter, or whose address is incomplete, are skipped.
            </p>
            <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>Send</span>
              <input
                className="input"
                type="number"
                min={1}
                max={ids.length}
                value={n}
                disabled={running}
                onChange={(e) => setN(Math.max(1, Math.min(ids.length, Number(e.target.value) || 1)))}
                style={{ width: 100, padding: "4px 8px" }}
              />
              <span>letters</span>
            </div>
            {live ? (
              <label className={`contacted ${sure ? "on" : ""}`} style={{ marginTop: 12, display: "inline-flex" }}>
                <input type="checkbox" checked={sure} disabled={running} onChange={(e) => setSure(e.target.checked)} />
                Lob prints, mails and charges each of these {n.toLocaleString()} letters now. They can&apos;t be called back.
              </label>
            ) : (
              <p className="small">
                <span className="pill amber">Test key</span> Lob makes a PDF of each letter and mails nothing — free.
              </p>
            )}
            <div className="sendrun-bar" style={{ marginTop: 12 }}>
              <i style={{ width: `${n ? (done.at / n) * 100 : 0}%` }} />
            </div>
            <div className="small" style={{ margin: "6px 0 10px" }}>
              {done.ok} {live ? "mailed" : "test letters made"} · {done.skipped} skipped · {done.failed} failed
              {last ? ` — ${last}` : ""}
            </div>
            <div className="row" style={{ gap: 8 }}>
              {running ? (
                <button className="btn" onClick={() => (stop.current = true)}>
                  Stop
                </button>
              ) : (
                done.at ? (
                  <button className="btn primary" onClick={onClose}>
                    Close
                  </button>
                ) : (
                  <button className="btn primary" disabled={(live && !sure) || !n} onClick={run}>
                    {live ? `Mail ${n.toLocaleString()} letters` : `Make ${n.toLocaleString()} test letters`}
                  </button>
                )
              )}
              <Link className="btn ghost" href="/letters">
                Letters page
              </Link>
            </div>
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
