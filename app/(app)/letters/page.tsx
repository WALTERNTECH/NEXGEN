"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useFeed } from "@/components/feed";
import { api, fmtTime } from "@/components/util";

type Key = "tax_en" | "debt_en" | "suit_en" | "tax_pt" | "suit_pt";
type Group = "tax" | "debt" | "suit";
interface Setup {
  from_name?: string;
  from_company?: string;
  from_line1?: string;
  from_line2?: string;
  from_city?: string;
  from_state?: string;
  from_zip?: string;
  signature?: string;
  title?: string;
  phone?: string;
  whatsapp?: boolean;
  email?: string;
  website?: string;
}
interface Info {
  mode: "test" | "live" | null;
  setup: Setup;
  setup_missing: string | null;
  texts: Partial<Record<Key, string>>;
  auto: Record<Group, boolean>;
  cap: number;
  keys: { key: Key; label: string; wa_text?: string | null; sample: { id: string; company: string; greet: string; intro: string; body: string } | null }[];
  counts: { tax: number; debt: number; suit: number; live: number; test: number; today: number; failed: number };
  recent: { id: number; lead_id: string; mode: string; status: string; lob_id: string | null; expected: string | null; error: string | null; origin: string; company_name: string; dba: string | null; country: string | null; created_at: string }[];
}

const GROUP_LABEL: Record<Group, string> = { tax: "Tax Debt", debt: "Commercial Debt", suit: "Lawsuits" };
const FIELDS: { k: keyof Setup; label: string; ph: string; w?: number }[] = [
  { k: "from_name", label: "Your name", ph: "Jane Doe" },
  { k: "from_company", label: "Your company", ph: "Acme Advisory LLC" },
  { k: "from_line1", label: "Return street address (US)", ph: "123 Main St" },
  { k: "from_line2", label: "Suite / unit (optional)", ph: "Suite 400" },
  { k: "from_city", label: "City", ph: "New York" },
  { k: "from_state", label: "State", ph: "NY", w: 80 },
  { k: "from_zip", label: "ZIP", ph: "10001", w: 110 },
  { k: "signature", label: "Signed by", ph: "Jane Doe" },
  { k: "title", label: "Your title (optional)", ph: "Managing Partner" },
  { k: "phone", label: "Number they call — with country code", ph: "+1 212 555 0100" },
  { k: "email", label: "Email on the letter (optional)", ph: "jane@acme.com" },
  { k: "website", label: "Website (optional)", ph: "acme.com" },
];

/*
 * Letters by post (Lob). Every lead has a street address from its government record, so a letter reaches the companies
 * that have no mobile or no WhatsApp. Each letter opens with the person's name and the company's facts, then your text
 * for that group, then how to reach you (with a QR code to your WhatsApp or phone).
 */
export default function LettersPage() {
  const { toast, refresh } = useFeed();
  const [info, setInfo] = useState<Info | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [key, setKey] = useState<Key>("tax_en");
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<Info>("/api/letters");
    setInfo(r);
    setSetup((s) => s ?? r.setup);
    setDraft((d) => ({ ...Object.fromEntries(r.keys.map((k) => [k.key, r.texts[k.key] ?? k.wa_text ?? ""])), ...d }));
  }, []);
  useEffect(() => {
    load().catch((e) => toast((e as Error).message, true));
  }, [load, toast]);

  const act = async (what: string, json: Record<string, unknown>, done: string) => {
    setBusy(what);
    try {
      await api("/api/letters", { method: "POST", json });
      toast(done);
      await load();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  if (!info || !setup) return <div className="small">Loading…</div>;
  const k = info.keys.find((x) => x.key === key) ?? null;
  const text = draft[key] ?? "";
  const saved = (info.texts[key] ?? "") === text.trim() && Boolean(text.trim());
  const c = info.counts;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Letters</h1>
          <p>
            A printed letter to the company&apos;s address on its government record — it reaches the companies with no mobile and no WhatsApp. Each letter opens with
            the person&apos;s name and the company&apos;s facts, then your text for that group, then your number with a QR code. Lob prints and mails it.
          </p>
        </div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div className="section-t">Lob connection</div>
        {!info.mode ? (
          <div className="small">
            Not connected. Make a free account at <b>lob.com</b>, then paste the secret API key in{" "}
            <Link href="/settings" style={{ textDecoration: "underline" }}>
              Settings → API keys
            </Link>
            . Start with the <b>test_</b> key: it makes the real PDF of each letter and mails nothing. Swap in the <b>live_</b> key when you&apos;re ready to mail.
          </div>
        ) : info.mode === "test" ? (
          <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span className="pill amber">Test key</span>
            <span className="small">Letters are made as PDFs so you can check them — nothing is printed, mailed or charged.</span>
          </div>
        ) : (
          <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span className="pill green">Live key</span>
            <span className="small">Every letter you send is printed, mailed and charged by Lob straight away — it can&apos;t be called back.</span>
          </div>
        )}
      </div>

      <div className="kpis" style={{ marginTop: 16 }}>
        <div className="card kpi">
          <span className="label">Mailed</span>
          <span className="value num">{c.live.toLocaleString()}</span>
          <small className="foot">{c.today} in the last 24 h</small>
        </div>
        <div className="card kpi">
          <span className="label">Test letters</span>
          <span className="value num">{c.test.toLocaleString()}</span>
          <small className="foot">PDFs only, not mailed</small>
        </div>
        <div className="card kpi">
          <span className="label">Not lettered yet</span>
          <span className="value num">{(c.tax + c.debt + c.suit).toLocaleString()}</span>
          <small className="foot">
            {GROUP_LABEL.tax} {c.tax.toLocaleString()} · {GROUP_LABEL.debt} {c.debt.toLocaleString()} · {GROUP_LABEL.suit} {c.suit.toLocaleString()}
          </small>
        </div>
        <div className="card kpi">
          <span className="label">Failed (7 days)</span>
          <span className="value num">{c.failed}</span>
        </div>
      </div>

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Your return address and contact</div>
        <p className="small" style={{ marginTop: 0 }}>
          Lob needs a US return address, even for letters to Brazil (a virtual mailbox address works). Returned letters come back here.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
          {FIELDS.map((f) => (
            <div key={f.k} className="field" style={{ margin: 0 }}>
              <label>{f.label}</label>
              <input
                className="input"
                style={f.w ? { maxWidth: f.w } : undefined}
                value={String(setup[f.k] ?? "")}
                placeholder={f.ph}
                onChange={(e) => setSetup((s) => ({ ...(s ?? {}), [f.k]: e.target.value }))}
              />
            </div>
          ))}
        </div>
        <label className={`contacted ${setup.whatsapp ? "on" : ""}`} style={{ marginTop: 12, display: "inline-flex" }}>
          <input type="checkbox" checked={Boolean(setup.whatsapp)} onChange={(e) => setSetup((s) => ({ ...(s ?? {}), whatsapp: e.target.checked }))} />
          That number is on WhatsApp (the QR code opens a WhatsApp chat with you; otherwise it calls you)
        </label>
        <div className="row" style={{ gap: 10, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn primary" disabled={busy !== null} onClick={() => act("setup", { action: "setup", setup }, "Saved")}>
            Save
          </button>
          {info.setup_missing && <span className="small">{info.setup_missing}</span>}
        </div>
      </div>

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Letters</div>
        <div className="chips" style={{ marginBottom: 12 }}>
          {info.keys.map((x) => (
            <button key={x.key} className={`chip ${key === x.key ? "on" : ""}`} onClick={() => setKey(x.key)}>
              {x.label}
              {info.texts[x.key] ? " ✓" : ""}
            </button>
          ))}
        </div>
        {k && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
            <div>
              <div className="small" style={{ marginBottom: 4 }}>
                <b>Automatic opening</b> — filled in for each lead from its official record:
              </div>
              <div className="wa-bubble" style={{ background: "#f3f5f7", borderColor: "#e1e5ea", color: "#3a4452" }}>
                {k.sample ? `${k.sample.greet}\n\n${k.sample.intro}` : "No lead of this kind yet."}
              </div>
              <div className="small" style={{ margin: "12px 0 4px" }}>
                <b>Your text</b> — the same for every lead in this group (blank line = new paragraph):
              </div>
              <textarea
                className="input"
                rows={10}
                value={text}
                onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                placeholder={key.endsWith("_pt") ? "Escreva em português: quem você é, como ajuda empresas nessa situação e o que a pessoa deve fazer…" : "Who you are, how you help companies in this situation, and what they should do next…"}
              />
              <div className="small" style={{ margin: "4px 0 10px" }}>
                {text.length} / 3,000 {!info.texts[key] && k.wa_text && text === k.wa_text ? "· filled in from your WhatsApp message — edit and save" : ""}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn primary" disabled={busy !== null || saved} onClick={() => act("text", { action: "text", key, text }, "Letter saved")}>
                  {saved ? "Saved" : "Save"}
                </button>
                {k.sample && (
                  <a className="btn" href={`/api/letters/preview?id=${k.sample.id}`} target="_blank" rel="noreferrer">
                    See the printed letter{saved ? "" : " (save first)"}
                  </a>
                )}
              </div>
            </div>
            <div>
              <div className="small" style={{ marginBottom: 4 }}>
                <b>Preview</b>
                {k.sample ? ` — as ${k.sample.company} will read it` : ""}
              </div>
              <div className="wa-bubble" style={{ background: "#fff", borderColor: "#ddd", color: "#111", fontFamily: "Georgia, serif" }}>
                {k.sample ? `${k.sample.greet}\n\n${k.sample.intro}\n\n${text.trim() || "…your text…"}` : "—"}
                {"\n\n"}
                {key.endsWith("_pt") ? `Ligue para ${setup.phone || "[seu telefone]"}${setup.whatsapp ? " ou fale pelo WhatsApp" : ""} — [código QR]` : `Call me at ${setup.phone || "[your phone]"}${setup.whatsapp ? ", or message me on WhatsApp" : ""} — [QR code]`}
                {"\n\n"}
                {key.endsWith("_pt") ? "Atenciosamente," : "Sincerely,"}
                {"\n"}
                {setup.signature || "[your name]"}
              </div>
              <p className="small" style={{ marginTop: 8 }}>
                Every letter also carries a short line saying you&apos;re a private company, not a government agency or court, and that they can call to stop letters.
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Automatic letters</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {(["tax", "debt", "suit"] as Group[]).map((g) => (
            <label key={g} className={`contacted ${info.auto[g] ? "on" : ""}`}>
              <input
                type="checkbox"
                checked={info.auto[g]}
                disabled={busy === `auto-${g}`}
                onChange={(e) => act(`auto-${g}`, { action: "auto", group: g, on: e.target.checked }, `${GROUP_LABEL[g]} automatic letters ${e.target.checked ? "on" : "off"}`)}
              />
              {GROUP_LABEL[g]}
            </label>
          ))}
          <span className="small">
            Up to{" "}
            <input
              className="input"
              style={{ width: 80, display: "inline-block", padding: "2px 6px" }}
              type="number"
              min={1}
              defaultValue={info.cap}
              onBlur={(e) => Number(e.target.value) !== info.cap && act("cap", { action: "cap", cap: Number(e.target.value) }, "Daily limit saved")}
            />{" "}
            letters a day.
          </span>
        </div>
        <p className="small" style={{ marginTop: 8 }}>
          With a group switched on, NEXGEN mails its leads newest record first, one letter per company, up to your daily number — only with the live key, and only once
          the group&apos;s letter is saved. You pay Lob per letter (more for Brazil); check their pricing before raising the number.
        </p>
      </div>

      <div className="card" style={{ padding: 16, marginTop: 16 }}>
        <div className="section-t">Latest letters</div>
        {!info.recent.length ? (
          <div className="small">None yet. Send one from a lead (Letter → Send), or several from the Leads page (Send letters).</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Made</th>
                  <th>Kind</th>
                  <th>Arrives about</th>
                  <th>PDF</th>
                </tr>
              </thead>
              <tbody>
                {info.recent.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.dba || r.company_name}
                      {r.country === "BR" ? " 🇧🇷" : ""}
                    </td>
                    <td className="small">
                      {fmtTime(r.created_at)}
                      {r.origin === "auto" ? " · automatic" : ""}
                    </td>
                    <td>
                      {r.status === "failed" ? (
                        <span className="pill red" title={r.error ?? ""}>
                          Failed{r.error ? `: ${r.error.slice(0, 60)}` : ""}
                        </span>
                      ) : r.mode === "live" ? (
                        <span className="pill green">Mailed</span>
                      ) : (
                        <span className="pill gray">Test (not mailed)</span>
                      )}
                    </td>
                    <td className="small">{r.expected ?? "—"}</td>
                    <td>
                      {r.lob_id ? (
                        <a className="small" style={{ textDecoration: "underline" }} href={`/api/letters/pdf?lob=${r.lob_id}`} target="_blank" rel="noreferrer">
                          Open
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
