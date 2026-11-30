"use client";

import { fmtDate, fmtTime, money, phoneLabel, phoneTag, placeOf, prettyPhone, type Lead } from "./util";

/*
 * "What happened" for one lead, in order: where the company and its debt come from (the official record), how the
 * phone number was found and who it belongs to (the government register, the filing, the person and their position),
 * and a timeline of everything NEXGEN did.
 */

type Gov = { source: string; url: string; id: string; name: string; title: string; phone: string | null; owner: boolean } | null;
type Raw = Record<string, unknown> & {
  cnpj_fmt?: string;
  pgfn_quarter?: string;
  rfb_month?: string;
  in_court?: boolean;
  inscriptions_total?: number;
  inscriptions?: { n: string; r: string; d: string | null; s: string; a: boolean; v: number; k: string; corresponsaveis?: string[] }[];
  corresponsaveis?: string[];
  partners?: { name: string; qual: string; since: string | null }[];
  phones?: string[];
  status_since?: string | null;
  started?: string | null;
  party?: string[];
};
export type StoryLead = Lead & {
  raw?: Raw | null;
  gov_contact?: Gov;
  gov_phone_checked_at?: string | null;
  source_seen_at?: string | null;
};
export interface TimelineItem {
  at: string;
  ok: boolean;
  text: string;
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="story-row">
      <span>{k}</span>
      <b>{children}</b>
    </div>
  );
}

/** How the match between the register and this company was made, in plain words. */
function howMatched(l: StoryLead, g: Gov) {
  if (!g) return null;
  if (/Receita Federal/i.test(g.source))
    return `This is the phone the company itself registered with Brazil's federal tax authority under its CNPJ. The partner shown is taken from the same CNPJ's official partner register (QSA), with the legal qualification filed there.`;
  if (/FMCSA/i.test(g.source))
    return `The company's US DOT registration (form MCS-150, filed under penalty of law) has the same legal name in the same state, and names ${g.name} as its officer beside this number.`;
  if (/NPI/i.test(g.source))
    return `The company's CMS NPI registration has the same organisation name in the same state; ${g.name} is the authorized official who filed it, with this phone.`;
  return `The ${g.source} lists a licence for the same business name in the same state, naming ${g.name} beside this number.`;
}

export function Story({ l, timeline }: { l: StoryLead; timeline: TimelineItem[] }) {
  const g = l.gov_contact ?? null;
  const r = (l.raw ?? {}) as Raw;
  const tag = phoneTag(l);
  const line = phoneLabel(l);
  const br = l.country === "BR";
  const cur = l.currency ?? "USD";
  const events: TimelineItem[] = [
    { at: l.created_at, ok: true, text: `Lead found in ${l.figures_source ?? l.court_name ?? "the public record"}` },
    ...(l.source_seen_at ? [{ at: l.source_seen_at, ok: true, text: "Company and figures confirmed on the latest official list" }] : []),
    ...(l.gov_phone_checked_at && l.direct_mobile ? [{ at: l.gov_phone_checked_at, ok: true, text: `Number confirmed in the ${l.phone_source}` }] : []),
    ...timeline,
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <>
      <div className="card story" style={{ padding: 14 }}>
        <div className="section-t">The number — how it was found</div>
        {l.direct_mobile ? (
          <>
            <div className="story-num">
              <a href={`tel:${l.direct_mobile}`}>{prettyPhone(l.direct_mobile)}</a>
              {tag && <span className={`pill ${tag.tone}`} title={tag.title}>{tag.text}</span>}
            </div>
            <Row k="Official source">{l.phone_source}</Row>
            {g && (
              <Row k="Record">
                {g.url ? (
                  <a href={g.url} target="_blank" rel="noreferrer">
                    {g.id}
                  </a>
                ) : (
                  g.id
                )}
              </Row>
            )}
            {g && <Row k="Person on the record">{g.name}</Row>}
            {g && <Row k="Their filed position">{g.title}</Row>}
            <Row k="Owner stated by the record">{g?.owner ? "Yes — the record says this person owns the company" : "No — reach the owner through this official"}</Row>
            {line && <Row k="Line">{line.text}</Row>}
            {r.phones && r.phones.length > 1 && <Row k="Other registered numbers">{r.phones.filter((p) => p !== l.direct_mobile).map(prettyPhone).join(", ")}</Row>}
            <Row k="How it was matched">{howMatched(l, g)}</Row>
            <Row k="Confirmed">{l.gov_phone_checked_at ? fmtTime(l.gov_phone_checked_at) : "—"}</Row>
            {l.phone_note && <p className="small" style={{ margin: "8px 0 0" }}>{l.phone_note}</p>}
          </>
        ) : (
          <p className="small">{l.phone_note ?? "No number from a government record yet."}</p>
        )}
      </div>

      <div className="card story" style={{ padding: 14 }}>
        <div className="section-t">The debt — exact figures from the record</div>
        <Row k="Amount owed">{money(l.debt_amount, cur) ?? money(l.tax_debt, cur) ?? "—"}</Row>
        <Row k="Source">{l.figures_source ?? "—"}</Row>
        <Row k="What it is">{l.distress_type ?? "—"}</Row>
        {l.creditor_summary && <Row k="Creditor">{l.creditor_summary}</Row>}
        <Row k={br ? "First inscribed" : "Filed"}>{fmtDate(l.filing_date, true)}</Row>
        {br && <Row k="In court">{r.in_court ? "Yes — at least one debt is already being collected in court" : "Not yet"}</Row>}
        {br && r.inscriptions && r.inscriptions.length > 0 && (
          <div className="story-table">
            <div className="small" style={{ margin: "8px 0 4px" }}>
              Largest inscriptions ({r.inscriptions_total ?? r.inscriptions.length} in total) — PGFN {r.pgfn_quarter?.replace("_trimestre_", " Q")}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Inscription</th>
                  <th>Type</th>
                  <th>Since</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {r.inscriptions.map((x) => (
                  <tr key={x.n}>
                    <td>
                      {x.n}
                      {x.a && <span className="pill red" style={{ marginLeft: 6 }}>in court</span>}
                      {x.corresponsaveis && x.corresponsaveis.length > 0 && <div className="small">Co-liable: {x.corresponsaveis.join(", ")}</div>}
                    </td>
                    <td className="small">{x.r}</td>
                    <td className="small">{fmtDate(x.d, true)}</td>
                    <td className="num">{money(x.v, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!br && l.case_number && <Row k="Case">{l.case_number}{l.court_name ? ` — ${l.court_name}` : ""}</Row>}
        {l.cl_url && (
          <p className="small" style={{ margin: "8px 0 0" }}>
            <a href={l.cl_url} target="_blank" rel="noreferrer">
              Open the official record
            </a>
            {br && r.cnpj_fmt ? ` — search CNPJ ${r.cnpj_fmt}` : ""}
          </p>
        )}
      </div>

      <div className="card story" style={{ padding: 14 }}>
        <div className="section-t">The company</div>
        <Row k="Legal name">{l.company_name}</Row>
        {l.dba && <Row k="Trade name">{l.dba}</Row>}
        {r.cnpj_fmt && <Row k="CNPJ">{r.cnpj_fmt}</Row>}
        <Row k="Location">{placeOf(l)}</Row>
        {l.biz_address && <Row k="Registered address">{l.biz_address}</Row>}
        {r.started && <Row k="Operating since">{fmtDate(r.started, true)}</Row>}
        {r.partners && r.partners.length > 0 && (
          <Row k="Partners on the register">
            {r.partners.map((p) => `${p.name} — ${p.qual}${p.since ? ` (since ${fmtDate(p.since, true)})` : ""}`).join("; ")}
          </Row>
        )}
        {r.corresponsaveis && r.corresponsaveis.length > 0 && <Row k="Named co-liable for the debt">{r.corresponsaveis.join(", ")}</Row>}
      </div>

      <div className="card story" style={{ padding: 14 }}>
        <div className="section-t">Timeline</div>
        <ul className="timeline">
          {events.map((e, i) => (
            <li key={i} className={e.ok ? "" : "bad"}>
              <span className="small">{fmtTime(e.at)}</span> {e.text}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
