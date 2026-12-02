"use client";

import Link from "next/link";
import { useState } from "react";
import { useFeed } from "./feed";
import { IMail } from "./icons";
import { api, fmtTime, type Lead } from "./util";

type Brief = { mode: "test" | "live" | null; setup_missing: string | null; texts_saved: string[] };
type Outcome = { ok: boolean; message: string; expected?: string | null };

/** The lead panel's letter row: preview, send (test or live, with a clear confirm), status, and "don't mail them". */
export function LetterBox({ l, onDone }: { l: Lead; onDone: () => void }) {
  const { toast, refresh } = useFeed();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Brief | null>(null);
  const sent = l.letter && l.letter.status !== "failed" ? l.letter : null;
  const failed = l.letter && l.letter.status === "failed" ? l.letter : null;

  const start = async () => {
    try {
      setAsk(await api<Brief>("/api/letters?brief=1"));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const send = async (mode: "test" | "live") => {
    setBusy(true);
    try {
      const r = await api<{ results: Outcome[] }>("/api/letters", { method: "POST", json: { action: "send", ids: [l.id], confirm: mode } });
      const o = r.results[0];
      if (o?.ok) toast(mode === "live" ? `Letter mailed${o.expected ? ` — arrives about ${o.expected}` : ""}` : "Test letter made — open the PDF to check it (nothing was mailed)");
      else toast(o?.message ?? "Not sent", true);
      setAsk(null);
      onDone();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const optout = async () => {
    setBusy(true);
    try {
      await api("/api/letters", { method: "POST", json: { action: "optout", id: l.id, value: !l.mail_optout_at } });
      toast(l.mail_optout_at ? "Letters allowed again" : "Marked: don't send letters");
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 12, borderTop: "1px solid var(--line, #e6e8eb)", paddingTop: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <b style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <IMail width={16} height={16} /> Letter
        </b>
        {l.mail_optout_at ? (
          <span className="pill gray">They asked for no letters</span>
        ) : sent ? (
          sent.mode === "live" ? (
            <span className="pill green">
              Mailed {fmtTime(sent.at)}
              {sent.expected ? ` · arrives about ${sent.expected}` : ""}
            </span>
          ) : (
            <span className="pill gray">Test letter made {fmtTime(sent.at)} (not mailed)</span>
          )
        ) : failed ? (
          <span className="pill red" title={failed.error ?? ""}>
            Last try failed{failed.error ? `: ${failed.error.slice(0, 70)}` : ""}
          </span>
        ) : (
          <span className="small">Not sent</span>
        )}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        <a className="btn sm" href={`/api/letters/preview?id=${l.id}`} target="_blank" rel="noreferrer">
          Preview letter
        </a>
        {sent?.lob_id && (
          <a className="btn sm" href={`/api/letters/pdf?lob=${sent.lob_id}`} target="_blank" rel="noreferrer">
            Lob PDF
          </a>
        )}
        {!l.mail_optout_at && !(sent && sent.mode === "live") && (
          <button className="btn sm primary" disabled={busy} onClick={start}>
            Send letter…
          </button>
        )}
        <button className="btn sm ghost" disabled={busy} onClick={optout}>
          {l.mail_optout_at ? "Allow letters again" : "Don't send letters"}
        </button>
      </div>
      {ask && (
        <div className="notice" style={{ marginTop: 10 }}>
          {!ask.mode ? (
            <>
              Paste your Lob API key in{" "}
              <Link href="/settings" style={{ textDecoration: "underline" }}>
                Settings
              </Link>{" "}
              first.
            </>
          ) : ask.setup_missing ? (
            <>
              {ask.setup_missing}:{" "}
              <Link href="/letters" style={{ textDecoration: "underline" }}>
                Letters
              </Link>
              .
            </>
          ) : ask.mode === "test" ? (
            <>
              Your Lob key is a <b>test</b> key: Lob makes the PDF of this letter and mails nothing, free.{" "}
              <button className="btn sm primary" disabled={busy} onClick={() => send("test")}>
                {busy ? "Making…" : "Make test letter"}
              </button>
            </>
          ) : (
            <>
              Lob will <b>print and mail</b> this letter now and charge you for it. It can&apos;t be called back.{" "}
              <button className="btn sm primary" disabled={busy} onClick={() => send("live")}>
                {busy ? "Mailing…" : "Mail it"}
              </button>
            </>
          )}{" "}
          <button className="btn sm ghost" onClick={() => setAsk(null)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
