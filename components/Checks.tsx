"use client";

import { useEffect, useState } from "react";
import { api, fmtTime, type CheckResult } from "./util";
import { ICheck, IX } from "./icons";

const GROUPS: { id: "contact" | "case" | "figures"; title: string }[] = [
  { id: "contact", title: "Contact — right person, real address" },
  { id: "case", title: "Case — complete and this company's own" },
  { id: "figures", title: "Figures — exact and consistent" },
];

/** The lead's checklist, grouped. Every check must pass before any email can go to this lead. */
export function ChecksCard({
  checks,
  confirmed,
  busy,
  onConfirm,
  onRecheck,
}: {
  checks: CheckResult | null | undefined;
  confirmed: boolean;
  busy: boolean;
  onConfirm: (on: boolean) => void;
  onRecheck: () => void;
}) {
  if (!checks)
    return (
      <div className="card" style={{ padding: 14 }}>
        <div className="section-t" style={{ margin: 0 }}>Checks</div>
        <p className="small">Not checked yet — checks run as soon as the lead has an email address.</p>
      </div>
    );
  const confirmable = checks.checks.some((c) => !c.ok && c.confirmable);
  return (
    <div className="card chks" style={{ padding: 14 }} id="sec-checks">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <div className="section-t" style={{ margin: 0 }}>
          Checks{" "}
          <span className={`pill ${checks.ok ? "green" : "red"}`} style={{ marginLeft: 6 }}>
            {checks.ok ? "All passed — can be emailed" : `${checks.failed.length} not passed — won't be emailed`}
          </span>
        </div>
        <button className="btn sm" disabled={busy} onClick={onRecheck}>
          {busy ? "Checking…" : "Check again"}
        </button>
      </div>
      {GROUPS.map((g) => {
        const list = checks.checks.filter((c) => c.group === g.id);
        if (!list.length) return null;
        return (
          <div key={g.id} className="chk-group">
            <div className="chk-gt">{g.title}</div>
            {list.map((c) => (
              <div key={c.id} className={`chk ${c.ok ? "ok" : "no"}`}>
                <span className="chk-i">{c.ok ? <ICheck /> : <IX />}</span>
                <span className="chk-l">
                  {c.label}
                  {c.detail && (
                    <small>
                      {c.detail}
                      {c.url && (
                        <>
                          {" "}
                          <a href={c.url} target="_blank" rel="noreferrer">
                            see source
                          </a>
                        </>
                      )}
                    </small>
                  )}
                </span>
              </div>
            ))}
          </div>
        );
      })}
      {(confirmable || confirmed) && (
        <div className="notice" style={{ marginTop: 10 }}>
          {confirmed ? (
            <>
              You confirmed this contact yourself.{" "}
              <button className="btn sm" disabled={busy} onClick={() => onConfirm(false)}>
                Remove my confirmation
              </button>
            </>
          ) : (
            <>
              Only you can clear a name/address mismatch: look the person up (company website, state registry, LinkedIn) and confirm only if this address is
              theirs.{" "}
              <button className="btn sm" disabled={busy} onClick={() => onConfirm(true)}>
                I checked — this is the right person
              </button>
            </>
          )}
        </div>
      )}
      <p className="small" style={{ margin: "8px 0 0" }}>Checked {fmtTime(checks.at)} · runs again before every email.</p>
    </div>
  );
}

/** Unsend (before it goes) or "Sent to the wrong person" (after) for one email. */
export function EmailActions({
  e,
  onDone,
  toast,
}: {
  e: { id: string; status: string; kind: string; recipient_email: string };
  onDone: () => void;
  toast: (m: string, err?: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (json: unknown, ok: string) => {
    setBusy(true);
    try {
      await api(`/api/emails/${e.id}`, { method: "POST", json });
      toast(ok);
      setOpen(false);
      onDone();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  if (e.kind !== "initial" && e.kind !== "followup") return null;
  if (e.status === "queued" || e.status === "scheduled")
    return (
      <button
        className="btn sm danger"
        disabled={busy}
        onClick={() => confirm(`Unsend the email to ${e.recipient_email}? It won't go out.`) && run({ action: "unsend" }, "Unsent — it won't go out")}
      >
        Unsend
      </button>
    );
  if (e.status !== "sent") return null;
  return (
    <>
      <button className="btn sm" onClick={() => setOpen(true)}>
        Sent to the wrong person?
      </button>
      {open && (
        <>
          <div className="scrim" onClick={() => setOpen(false)} />
          <div className="review" role="dialog" aria-label="Sent to the wrong person">
            <div className="review-h">
              <b>Email to {e.recipient_email} reached the wrong person</b>
              <button className="iconbtn" onClick={() => setOpen(false)} aria-label="Close">
                <IX />
              </button>
            </div>
            <p className="small" style={{ marginTop: 0 }}>
              A delivered email can&apos;t be pulled back out of someone&apos;s inbox — no email system can do that. NEXGEN will:
            </p>
            <ol className="steps">
              <li>Block {e.recipient_email} for good — no follow-up or any other email will ever go to it.</li>
              <li>Cancel anything else queued for that address.</li>
              <li>Take the address off the lead, so the right person can be found and emailed instead.</li>
            </ol>
            <label className="row" style={{ gap: 8, alignItems: "flex-start", margin: "10px 0" }}>
              <input type="checkbox" checked={note} onChange={(x) => setNote(x.target.checked)} style={{ marginTop: 3 }} />
              <span>
                Also send them one short note, in the same thread:
                <span className="quote">
                  “My earlier email reached you by mistake — it was meant for someone else. Please disregard it, and my apologies for the trouble. You won&apos;t
                  receive further emails from me.”
                </span>
              </span>
            </label>
            <div className="row">
              <button className="btn primary" disabled={busy} onClick={() => run({ action: "wrong_recipient", correction: note }, note ? "Address blocked and note sent" : "Address blocked")}>
                {busy ? "Working…" : note ? "Block address & send the note" : "Block address"}
              </button>
              <button className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** "Sending soon": emails inside their unsend window, with a live countdown. */
export function SendingSoon({
  list,
  onDone,
  toast,
  onOpen,
}: {
  list: { id: string; recipient_email: string; company_name: string; send_at: string; sender_email: string | null; kind: string; lead_id: string }[];
  onDone: () => void;
  toast: (m: string, err?: boolean) => void;
  onOpen?: (leadId: string) => void;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!list.length) return null;
  return (
    <div className="card soon" style={{ padding: 12 }}>
      <div className="section-t" style={{ margin: "0 0 6px" }}>Sending soon — you can still unsend</div>
      {list.map((e) => {
        const left = Math.max(0, Date.parse(e.send_at) - Date.now());
        const mm = Math.floor(left / 60000);
        const ss = Math.floor((left % 60000) / 1000);
        return (
          <div key={e.id} className="soon-row">
            <span className="soon-t">{left > 0 ? `${mm}:${String(ss).padStart(2, "0")}` : "now"}</span>
            <span className="soon-w">
              <b onClick={() => onOpen?.(e.lead_id)} style={{ cursor: onOpen ? "pointer" : undefined }}>
                {e.company_name}
              </b>
              <small>
                to {e.recipient_email}
                {e.sender_email ? ` · from ${e.sender_email}` : ""}
              </small>
            </span>
            <EmailActions e={{ ...e, status: "scheduled" }} onDone={onDone} toast={toast} />
          </div>
        );
      })}
    </div>
  );
}
