"use client";

import { ago } from "./util";

export interface PlacementResult {
  sender_email: string;
  seed_email: string;
  status: string;
  folder: string | null;
  sent_at: string;
  checked_at: string | null;
  category: string | null;
  error: string | null;
}

const TONE: Record<string, string> = { inbox: "green", tab: "amber", spam: "red", missing: "red", pending: "gray", error: "gray" };
const WORD: Record<string, string> = { inbox: "Inbox", tab: "Inbox (tab)", spam: "Spam", missing: "Didn't arrive", pending: "Arriving…", error: "Couldn't send" };

/** "Inbox · Primary" / "Spam" / "Didn't arrive" for one sending mailbox → one seed inbox. */
export function PlacementChip({ r }: { r: PlacementResult }) {
  const label = r.status === "inbox" || r.status === "tab" ? (r.folder ?? WORD[r.status]) : (WORD[r.status] ?? r.status);
  return (
    <span className={`pill ${TONE[r.status] ?? "gray"}`} title={r.error ?? `tested ${ago(r.sent_at)}`}>
      {label}
    </span>
  );
}

/** One line per sending mailbox: where its last test landed at each seed inbox. */
export function PlacementLine({ results, sender }: { results: PlacementResult[]; sender: string }) {
  const mine = results.filter((r) => r.sender_email === sender.toLowerCase());
  if (!mine.length) return null;
  const at = mine.map((r) => r.sent_at).sort().pop()!;
  return (
    <div className="placement-line">
      <span className="small">Inbox or spam (test {ago(at)}):</span>
      {mine.map((r) => (
        <span key={r.seed_email} className="row" style={{ gap: 4 }}>
          <span className="small">{r.seed_email.split("@")[1]}</span>
          <PlacementChip r={r} />
        </span>
      ))}
    </div>
  );
}
