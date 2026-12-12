"use client";

import { urgencyStage } from "@/lib/urgency";
import { fmtDate, money, type Lead } from "./util";

/** In a lead row: "Cleared" / "Paid down", or the enforcement stage when it's close. */
export function StagePills({ l }: { l: Lead }) {
  if (l.cleared_at) {
    const after = l.cleared_kind === "paid_down" ? money(l.cleared_to, l.currency) : null;
    return (
      <span className="pill green" title={l.cleared_note ?? "The debt left the record"}>
        {after ? `Paid down to ${after}` : l.cleared_kind === "in_plan" ? "Cleared · payment plan" : "Cleared"}
      </span>
    );
  }
  const s = urgencyStage(l.urgency);
  if (!s || s.score < 50) return null;
  return (
    <span className={`pill ${s.tone}`} title={`Next: ${s.next}`}>
      {s.label}
    </span>
  );
}

/** In the lead drawer: what happened to a cleared debt, or how close the next enforcement step is. */
export function StandingCard({ l }: { l: Lead }) {
  if (l.cleared_at) {
    const before = money(l.cleared_from, l.currency);
    const after = l.cleared_kind === "paid_down" ? money(l.cleared_to, l.currency) : null;
    const paid = l.cleared_kind === "paid_down" ? money(Number(l.cleared_from) - Number(l.cleared_to), l.currency) : before;
    return (
      <div className="card" style={{ padding: 14, borderColor: "var(--good)" }}>
        <div className="section-t" style={{ margin: 0 }}>
          What happened
        </div>
        <div style={{ marginTop: 6 }}>{l.cleared_note}</div>
        <table className="kv" style={{ marginTop: 10 }}>
          <tbody>
            {before && (
              <tr>
                <td className="muted">Owed before</td>
                <td className="num">{before}</td>
              </tr>
            )}
            <tr>
              <td className="muted">Owed now</td>
              <td className="num">{after ?? (l.cleared_kind === "in_plan" ? "In a payment plan, out of active collection" : "Nothing listed")}</td>
            </tr>
            {paid && (
              <tr>
                <td className="muted">{l.cleared_kind === "paid_down" ? "Paid" : l.cleared_kind === "in_plan" ? "Moved to a plan" : "Cleared"}</td>
                <td className="num">{paid}</td>
              </tr>
            )}
            {l.cleared_seen_last && (
              <tr>
                <td className="muted">Last seen owing</td>
                <td>{fmtDate(l.cleared_seen_last, true)}</td>
              </tr>
            )}
            <tr>
              <td className="muted">Found cleared</td>
              <td>{fmtDate(l.cleared_at, true)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }
  const s = urgencyStage(l.urgency);
  if (!s) return null;
  return (
    <div className="card" style={{ padding: 14, borderColor: s.tone === "red" ? "var(--bad)" : undefined }}>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <div className="section-t" style={{ margin: 0 }}>
          Urgency
        </div>
        <span className={`pill ${s.tone}`}>{s.label}</span>
      </div>
      <div style={{ marginTop: 6 }}>Next: {s.next}</div>
      <div className="small muted" style={{ marginTop: 6 }}>
        Ranked from the stage on the record. No record gives a date for the next step.
      </div>
    </div>
  );
}
