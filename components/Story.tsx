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
  inscriptions?: { n: string; r: string; d: string | null; s: string; a: boolean; v: number; k: string; u?: string; corresponsaveis?: string[] }[];
  ref?: string | null;
  bank?: string;
  bank_address?: string | null;
  guaranteed?: string | null;
  approved?: string | null;
  approvalDate?: string | null;
  rate?: string | null;
  rate_kind?: string | null;
  term_months?: string | null;
  first_disbursed?: string | null;
  program?: string | null;
  district_office?: string | null;
  cause?: string;
  suitNature?: string;
  attorney?: string[];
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

const noParens = (s?: string | null) => (s ?? "").replace(/\s*\(.*\)\s*$/, "").trim();
const usdText = (v?: string | number | null) => (v != null && v !== "" && Number.isFinite(Number(v)) ? money(Number(v), "USD") : null);

/** Dated lines on the docket that set something the company must do or attend — quoted as the court wrote them. */
function docketDeadlines(l: StoryLead) {
  const notes = (l as { case_notes?: { date?: string | null; no?: string | number | null; text: string }[] | null }).case_notes ?? [];
  return notes.filter((n) => /\b(due|deadline|answer|respond|response|hearing|set for|scheduled|show cause|default|judgment)\b/i.test(n.text)).slice(-6);
}

function daysAgo(d?: string | null) {
  if (!d) return "";
  const n = Math.floor((Date.now() - Date.parse(d)) / 86_400_000);
  return Number.isFinite(n) && n >= 0 ? ` · ${n} day${n === 1 ? "" : "s"} ago` : "";
}

/** Every docket entry NEXGEN has read, newest first, as the court wrote it. */
function DocketEntries({ l }: { l: StoryLead }) {
  const notes = ((l as { case_notes?: { date?: string | null; no?: string | number | null; text: string }[] | null }).case_notes ?? []).slice().reverse();
  if (!notes.length) return <Row k="Docket entries">None read yet{l.cl_url ? " — open the docket for the latest" : ""}</Row>;
  return (
    <details style={{ marginTop: 8 }}>
      <summary className="small" style={{ cursor: "pointer" }}>
        All docket entries ({notes.length}) — last on {fmtDate(notes[0].date ?? null, true)}
      </summary>
      <ul className="timeline" style={{ marginTop: 6 }}>
        {notes.map((n, i) => (
          <li key={i}>
            <span className="small">
              {n.date ? fmtDate(n.date, true) : ""}
              {n.no ? ` · #${n.no}` : ""}
            </span>{" "}
            {n.text}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Who the debt is owed to, where it is held or paid, and any deadline — only what the record itself states. Where the
 * record doesn't say, it says so instead of guessing.
 */
function DebtFacts({ l, r }: { l: StoryLead; r: Raw }) {
  const src = l.source ?? "";
  const notStated = <span className="muted">Not stated on the record</span>;
  if (src === "pgfn") {
    const fgts = r.inscriptions?.some((x) => x.k === "FGTS");
    const offices = [...new Set((r.inscriptions ?? []).map((x) => x.u).filter(Boolean))];
    return (
      <>
        <Row k="Owed to">
          União Federal — the Brazilian federal government (Dívida Ativa da União), collected by the PGFN{fgts ? "; FGTS inscriptions are owed to the workers' FGTS fund" : ""}
        </Row>
        <Row k="Where it is paid">
          PGFN — through its official Regularize portal (
          <a href="https://www.regularize.pgfn.gov.br/" target="_blank" rel="noreferrer">
            regularize.pgfn.gov.br
          </a>
          ), searching CNPJ {r.cnpj_fmt ?? ""}{r.in_court ? " — the same for inscriptions in court: the court enforces, PGFN collects" : ""}
        </Row>
        {offices.length > 0 && <Row k="PGFN office responsible">{offices.join("; ")}</Row>}
        <Row k="Deadline">
          {r.in_court
            ? "No date in the PGFN data. Inscriptions marked “in court” already have a federal enforcement suit (execução fiscal) filed."
            : "No date in the PGFN data."}
        </Row>
        {r.ref && <Row k="Reference">{r.ref}</Row>}
      </>
    );
  }
  if (src === "sba") {
    return (
      <>
        <Row k="Owed to">{r.bank ? `${r.bank} — the lender that made the SBA 7(a) loan` : noParens(l.creditor_summary) || "—"}</Row>
        {r.bank_address && <Row k="Lender's address (SBA file)">{r.bank_address}</Row>}
        <Row k="Where it is paid">{notStated}</Row>
        <Row k="The loan">
          {[
            usdText(r.approved) && `${usdText(r.approved)} approved${r.approvalDate ? ` ${fmtDate(r.approvalDate, true)}` : ""}`,
            usdText(r.guaranteed) && `${usdText(r.guaranteed)} guaranteed by the SBA`,
            r.rate && `${Number(r.rate)}%${r.rate_kind ? ` ${r.rate_kind === "F" ? "fixed" : r.rate_kind === "V" ? "variable" : r.rate_kind}` : ""}`,
            r.term_months && `${Number(r.term_months)}-month term`,
            r.program,
          ]
            .filter(Boolean)
            .join(" · ") || "—"}
        </Row>
        {r.district_office && <Row k="SBA district office">{r.district_office.toLowerCase().replace(/w/g, (c) => c.toUpperCase())}</Row>}
        <Row k="Status">
          Charged off — still owed. The bank took the loan off its books as a loss after the business stopped paying; the debt was not
          cancelled. The SBA file doesn&apos;t show whether it has been paid or settled since.
        </Row>
        <Row k="Deadline">None in the SBA file</Row>
      </>
    );
  }
  if (src === "courtlistener") {
    const dl = docketDeadlines(l);
    const tax = l.category === "tax";
    return (
      <>
        <Row k={tax ? "Owed to (plaintiff)" : "Owed to (who is suing)"}>{tax ? "United States — Internal Revenue Service" : noParens(l.creditor_summary) || "—"}</Row>
        {r.attorney && r.attorney.length > 0 && <Row k="Plaintiff's lawyers">{r.attorney.join("; ")}</Row>}
        <Row k="Court">{l.court_name ?? "—"}</Row>
        {l.case_number && <Row k="Case number">{l.case_number}</Row>}
        {l.case_name && <Row k="Case">{l.case_name}</Row>}
        <Row k="Case filed in court">
          {fmtDate(l.filing_date, true)}
          {daysAgo(l.filing_date)}
        </Row>
        {l.judge && <Row k="Judge">{l.judge}</Row>}
        {r.party && r.party.length > 0 && <Row k="Parties on the docket">{r.party.join("; ")}</Row>}
        {r.suitNature && <Row k="Nature of suit">{r.suitNature}</Row>}
        {r.cause && <Row k="Cause">{r.cause}</Row>}
        <Row k="Where it is paid">
          {tax ? "To the United States (IRS)" : `To the plaintiff, ${noParens(l.creditor_summary) || "the creditor"}`} — the court rules on the amount, it doesn&apos;t collect it. The docket gives no payment address.
        </Row>
        <Row k="Deadlines on the docket">
          {dl.length ? (
            <ul className="timeline" style={{ margin: 0 }}>
              {dl.map((n, i) => (
                <li key={i}>
                  <span className="small">{n.date ? fmtDate(n.date, true) : ""}</span> {n.text}
                </li>
              ))}
            </ul>
          ) : (
            "None on the docket yet"
          )}
        </Row>
        <DocketEntries l={l} />
      </>
    );
  }
  // State and federal tax lists, liens and warrants: the agency that published the record is who is owed.
  const agency = noParens(l.creditor_summary || l.court_name) || "—";
  const recorded = src === "apify_fl_ftl" ? "Federal tax lien recorded in Florida" : src.startsWith("apify_ny") ? "Tax warrant docketed in New York" : null;
  return (
    <>
      <Row k="Owed to">{agency}</Row>
      <Row k="Where it is paid">{agency} — the agency that published this record</Row>
      {recorded && <Row k="Record">{recorded}</Row>}
      {r.ref && <Row k="Reference on the record">{r.ref}</Row>}
      <Row k="Deadline">None on the published record</Row>
    </>
  );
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
        <Row k="Source">{l.figures_source ?? (l.court_name ? `Court docket — ${l.court_name}` : "—")}</Row>
        <Row k="What it is">{l.distress_type ?? "—"}</Row>
        <DebtFacts l={l} r={r} />
        {l.source !== "courtlistener" && (
          <Row k={br ? "First inscribed" : l.source === "sba" ? "Charged off" : "Filed"}>
            {fmtDate(l.filing_date, true)}
            {daysAgo(l.filing_date)}
          </Row>
        )}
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
                      {x.u && <div className="small">Office: {x.u}</div>}
                      {x.s && <div className="small">Status: {x.s}</div>}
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
        {!br && l.source !== "courtlistener" && l.case_number && <Row k="Case">{l.case_number}{l.court_name ? ` — ${l.court_name}` : ""}</Row>}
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
