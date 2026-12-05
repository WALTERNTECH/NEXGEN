"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useFeed } from "./feed";
import { IX } from "./icons";
import { api, fmtTime } from "./util";

type Totals = { yes: number; no: number; unknown: number; runs: number; costUsd: number };
type Status = {
  checker: { name: string; page: string; price: { paid: number; free: number } };
  state: {
    runId?: string | null;
    startedAt?: string | null;
    numbers?: number;
    capUsd?: number;
    view?: string | null;
    total?: Totals;
    lastRun?: { at: string; status: string; yes: number; no: number; unknown: number; costUsd: number | null } | null;
    error?: string | null;
    auto?: boolean;
  };
  following_view: boolean;
  pending: number | null;
  plan: { plan: string; free: boolean } | null;
  plan_error: string | null;
  own_token: boolean;
};

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString()}`;

/**
 * The automatic WhatsApp check: an outside checker on Apify looks every number in this view up on WhatsApp (from its
 * own servers — your WhatsApp is never linked, nobody is messaged), batch after batch, and NEXGEN saves each answer.
 */
export function WaScan({ view, onManual, onClose }: { view: string; onManual: () => void; onClose: () => void }) {
  const { toast, refresh } = useFeed();
  const [s, setS] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");

  const load = useCallback(
    (plan = false) =>
      api<Status>(`/api/wa-scan?view=${encodeURIComponent(view)}${plan ? "&plan=1" : ""}`)
        .then((r) => setS((prev) => ({ ...r, plan: r.plan ?? prev?.plan ?? null, plan_error: r.plan_error ?? prev?.plan_error ?? null })))
        .catch((e) => toast((e as Error).message, true)),
    [view, toast],
  );
  useEffect(() => {
    load(true);
  }, [load]);
  const running = Boolean(s?.state.runId);
  const following = Boolean(s?.following_view);
  useEffect(() => {
    if (!running && !following) return;
    const t = setInterval(() => {
      load();
      refresh();
    }, 8000);
    return () => clearInterval(t);
  }, [running, following, load, refresh]);

  const act = async (action: string, extra: Record<string, unknown> = {}, done?: string) => {
    setBusy(true);
    try {
      await api("/api/wa-scan", { method: "POST", json: { action, view, ...extra } });
      if (done) toast(done);
      await load();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  // Paste a token: NEXGEN tests it, saves it and starts checking the mobiles in this view straight away.
  const saveToken = async () => {
    setBusy(true);
    try {
      const r = await api<{ plan: string; started: number; pending: number; error: string | null }>("/api/wa-scan", {
        method: "POST",
        json: { action: "token", token, view },
      });
      setToken("");
      if (r.error) toast(`Token saved, but Apify didn't start the check: ${r.error}`, true);
      else if (r.started) toast(`Token saved — checking ${r.started.toLocaleString()} mobiles now`);
      else toast(r.pending ? "Token saved — the check continues after the batch that's running" : "Token saved — every mobile here is already checked");
      await load(true);
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const per = s?.plan ? (s.plan.free ? s.checker.price.free : s.checker.price.paid) : null;
  const pending = s?.pending ?? 0;
  const t = s?.state.total;
  const done = t ? t.yes + t.no + t.unknown : 0;

  return createPortal(
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sendrun card" role="dialog" aria-label="Check on WhatsApp">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <b>Check on WhatsApp</b>
          <button className="iconbtn" onClick={onClose} aria-label="Close">
            <IX />
          </button>
        </div>
        {!s ? (
          <p className="small">Loading…</p>
        ) : (
          <>
            <p className="small" style={{ marginTop: 8 }}>
              <a href={s.checker.page} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
                {s.checker.name}
              </a>{" "}
              looks each mobile number up on WhatsApp from its own servers — landlines are skipped, so no credit goes on them. Your WhatsApp isn&apos;t linked or used, and nobody is messaged. Each lead is then marked
              On WhatsApp or Not on WhatsApp — filter on it with the chips.
            </p>

            <div className="row" style={{ gap: 8, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                disabled={busy}
                onChange={(e) => setToken(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && token.trim() && saveToken()}
                placeholder={s.own_token ? "Apify token saved — paste a new one to replace it" : "Paste your Apify API token (apify_api_…)"}
                style={{ flex: 1, minWidth: 220 }}
              />
              <button className="btn primary" disabled={busy || !token.trim()} onClick={saveToken}>
                {busy ? "Saving…" : "Save and check"}
              </button>
            </div>
            <p className="small" style={{ marginTop: 4 }}>
              console.apify.com → Settings → API &amp; Integrations → Personal API token. As soon as it&apos;s saved, NEXGEN starts checking the mobiles in this view.
            </p>

            {s.plan_error ? (
              <div className="notice err">{s.plan_error}</div>
            ) : s.plan ? (
              <p className="small">
                Price: {usd(per! * 1000)} per 1,000 numbers answered on your Apify plan ({s.plan.plan.toLowerCase()})
                {s.plan.free ? ` — ${usd(s.checker.price.paid * 1000)} per 1,000 on any paid Apify plan` : ""}. Numbers it can&apos;t answer aren&apos;t charged.
              </p>
            ) : null}

            {running || following ? (
              <div className="notice info" style={{ marginTop: 8 }}>
                {running
                  ? `Checking a batch of ${(s.state.numbers ?? 0).toLocaleString()} numbers (started ${fmtTime(s.state.startedAt ?? "")}, spending cap ${usd(s.state.capUsd ?? 0)}).`
                  : "Starting the next batch…"}{" "}
                {following ? `${pending.toLocaleString()} more in this view after it.` : ""} Answers are saved as each batch finishes; you can close this window.
              </div>
            ) : (
              <p style={{ margin: "10px 0" }}>
                <b>{pending.toLocaleString()}</b> mobile number{pending === 1 ? "" : "s"} in this view not checked yet
                {per != null && pending ? ` — about ${usd(pending * per)} in all` : ""}.
              </p>
            )}

            {t && done > 0 && (
              <div className="small" style={{ margin: "6px 0 10px" }}>
                So far: <b>{t.yes.toLocaleString()}</b> on WhatsApp · {t.no.toLocaleString()} not · {t.unknown.toLocaleString()} no answer
                {t.costUsd ? ` · about ${usd(t.costUsd)}` : ""}
              </div>
            )}
            {s.state.error && <div className="notice err">{s.state.error}</div>}

            <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              {running || following ? (
                <button className="btn" disabled={busy || !following} onClick={() => act("stop", {}, "Stops after this batch")}>
                  {following ? "Stop after this batch" : "Last batch running"}
                </button>
              ) : (
                <button className="btn primary" disabled={busy || !pending || Boolean(s.plan_error)} onClick={() => act("start", {}, "WhatsApp check started")}>
                  Check {pending.toLocaleString()} mobiles
                </button>
              )}
              {!running && t && t.unknown > 0 && (
                <button className="btn" disabled={busy} onClick={() => act("retry", {}, "Numbers with no answer will be checked again")}>
                  Try the {t.unknown.toLocaleString()} with no answer again
                </button>
              )}
              <button className="btn ghost" onClick={onManual}>
                Check by hand instead
              </button>
            </div>

            <label className={`contacted ${s.state.auto ? "on" : ""}`} style={{ marginTop: 14, display: "inline-flex" }}>
              <input type="checkbox" checked={Boolean(s.state.auto)} disabled={busy} onChange={(e) => act("auto", { on: e.target.checked }, e.target.checked ? "New leads will be checked each day" : "Automatic check off")} />
              Check new leads automatically once a day
            </label>
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
