"use client";

import { urgencyStage } from "@/lib/urgency";
import { fmtDate, money, moneyAsFiled, type Lead } from "./util";

/** The record's own amount (R$ for Brazil) beside the dollar figure. */
const both = (v: number | string | null | undefined, c?: string | null) => {
  const d = money(v, c);
  const f = (c ?? "USD").toUpperCase() !== "USD" ? moneyAsFiled(v, c) : null;
  return d && f && f !== d ? `${d} (${f})` : d;
};

/** What the stage a cleared debt had reached means now. */
export function clearedStageLine(l: Lead, next: string) {
  if (l.cleared_kind === "paid_down") return `Still owed on the rest. Next: ${next}`;
  if (l.cleared_kind === "in_plan") return `Stage it had reached before the payment plan — if the plan lapses, collection picks up from here. Next: ${next}`;
  return "Stage it had reached before it was paid off.";
}

/** When the debt was cleared: after the last list that still had it, by the first list without it. */
export function clearedWhen(l: Lead): string | null {
  const q = l.cleared_to_quarter;
  const end = q ? `${q.slice(0, 4)}-${["03-31", "06-30", "09-30", "12-31"][Number(q.slice(-2)) - 1]}` : l.cleared_at;
  if (!end) return null;
  if (!l.cleared_seen_last) return `by ${fmtDate(end, true)}`;
  return `between ${fmtDate(l.cleared_seen_last, true)} and ${fmtDate(end, true)}`;
}

/** In a lead row: "Cleared" / "Paid down", or the enforcement stage when it's close. */
export function StagePills({ l }: { l: Lead }) {
  if (l.cleared_at) {
    const after = l.cleared_kind === "paid_down" ? money(l.cleared_to, l.currency) : null;
    const when = clearedWhen(l);
    const s = urgencyStage(l.urgency);
    return (
      <div className="stage">
        <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
          <span className="pill green" title={l.cleared_note ?? "The debt left the record"}>
            {after ? `Paid down to ${after}` : l.cleared_kind === "in_plan" ? "Cleared · payment plan" : "Cleared · paid off"}
          </span>
          {s && <span className={`pill ${s.tone}`}>{s.label}</span>}
        </div>
        {s && <div className="small">{clearedStageLine(l, s.next)}</div>}
        {when && <div className="small">Cleared {when}</div>}
      </div>
    );
  }
  const s = urgencyStage(l.urgency);
  if (!s) return null;
  return (
    <div className="stage">
      <span className={`pill ${s.tone}`}>{s.label}</span>
      <div className="small">Next: {s.next}</div>
    </div>
  );
}

/** In the lead drawer: what happened to a cleared debt, or how close the next enforcement step is. */
export function StandingCard({ l }: { l: Lead }) {
  if (l.cleared_at) {
    const before = both(l.cleared_from, l.currency);
    const after = l.cleared_kind === "paid_down" ? both(l.cleared_to, l.currency) : null;
    const paid = l.cleared_kind === "paid_down" ? both(Number(l.cleared_from) - Number(l.cleared_to), l.currency) : before;
    const when = clearedWhen(l);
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
            {urgencyStage(l.urgency) && (
              <tr>
                <td className="muted">Stage reached</td>
                <td>
                  <span className={`pill ${urgencyStage(l.urgency)!.tone}`}>{urgencyStage(l.urgency)!.label}</span>
                  <div className="small" style={{ marginTop: 4 }}>{clearedStageLine(l, urgencyStage(l.urgency)!.next)}</div>
                </td>
              </tr>
            )}
            {when && (
              <tr>
                <td className="muted">When</td>
                <td>Cleared {when}</td>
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
