"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_OPEN, DEFAULT_OPEN_EN, enKey, fillOpening, NOTE_KEYS, openKey, PLACEHOLDERS, type NoteKey, type OpeningVars } from "@/lib/noteKeys";
import { useFeed } from "./feed";
import { api } from "./util";
import { PLACEHOLDER } from "./WaSend";

type Note = Record<string, string>;
type Resp = { note: Note; samples: Partial<Record<NoteKey, { company: string; vars: OpeningVars }>> };

const ta = { width: "100%", resize: "vertical" as const, fontFamily: "inherit" };

/**
 * Settings → WhatsApp messages. Per category: the opening template (greeting by first name and the company's exact
 * situation, filled in per lead from placeholders) and the category message that follows it. Opening a lead puts both
 * in its DM; you add your own lines there and save that lead's full DM.
 */
export function WaTemplates() {
  const { toast } = useFeed();
  const [data, setData] = useState<Resp | null>(null);

  const load = useCallback(
    () =>
      api<Resp>("/api/wa-note?templates=1")
        .then(setData)
        .catch((e) => toast((e as Error).message, true)),
    [toast],
  );
  useEffect(() => {
    load();
  }, [load]);
  // Opened from a lead or from Message on WhatsApp: bring this card into view once it has loaded.
  useEffect(() => {
    if (data && window.location.hash === "#wa-messages") document.getElementById("wa-messages")?.scrollIntoView({ block: "start" });
  }, [data]);

  if (!data) return <p className="small">Loading…</p>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <p className="sub" style={{ margin: 0 }}>
        For each category: <b>1. the opening</b> — it greets the owner by first name and lays out the company&apos;s exact situation, filled in for every lead — and{" "}
        <b>2. your message</b> that follows it. Opening a lead puts both in its DM; you add your own lines there and save that lead&apos;s DM. Brazilian companies get
        it in Portuguese — you can write those in English and NEXGEN saves them in Portuguese. No signature is added.
      </p>
      {NOTE_KEYS.map((k) => (
        <Category key={k.key} k={k} note={data.note} sample={data.samples[k.key]} onSaved={(n) => setData({ ...data, note: n })} />
      ))}
    </div>
  );
}

function Category({
  k,
  note,
  sample,
  onSaved,
}: {
  k: (typeof NOTE_KEYS)[number];
  note: Note;
  sample?: { company: string; vars: OpeningVars };
  onSaved: (n: Note) => void;
}) {
  const { toast } = useFeed();
  const pt = k.lang === "pt";
  // Brazil: write in Portuguese, or in English (saved in Portuguese, your English kept to edit later).
  const [lang, setLang] = useState<"pt" | "en">(() => (pt && (note[enKey(k.key)] || note[enKey(openKey(k.key))]) ? "en" : k.lang));
  const field = (f: string) => (lang === "en" && pt ? enKey(f) : f);
  const def = lang === "en" && pt ? (DEFAULT_OPEN_EN[k.key] ?? "") : DEFAULT_OPEN[k.key];
  const savedOpen = note[field(openKey(k.key))] || def;
  const savedText = note[field(k.key)] ?? "";
  const [open, setOpen] = useState(savedOpen);
  const [text, setText] = useState(savedText);
  const [busy, setBusy] = useState(false);
  const openRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setOpen(savedOpen);
    setText(savedText);
    // Switching language or saving: show what's saved for that language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, note]);

  const dirty = open.trim() !== savedOpen.trim() || text.trim() !== savedText.trim();
  const isSet = Boolean((note[k.key] ?? "").trim() || (note[openKey(k.key)] ?? "").trim());

  const insert = (tok: string) => {
    const el = openRef.current;
    const at = el ? el.selectionStart : open.length;
    const next = `${open.slice(0, at)}{${tok}}${open.slice(at)}`;
    setOpen(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tok.length + 2, at + tok.length + 2);
    });
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ note: Note; lost: string[] }>("/api/wa-note", { method: "POST", json: {
          action: "save_category",
          key: k.key,
          lang,
          open,
          text,
          open_changed: open.trim() !== savedOpen.trim() ? "1" : "",
          text_changed: text.trim() !== savedText.trim() ? "1" : "",
        },
      });
      onSaved(r.note);
      if (r.lost?.length) toast(`Saved, but the translation dropped ${r.lost.join(", ")} — check the Portuguese below`, true);
      else toast(lang === "en" && pt ? "Saved in Portuguese" : "Saved");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  // The preview is always what the lead receives: in Portuguese for Brazil (the saved translation while you write in English).
  const previewOpen = lang === "en" && pt ? note[openKey(k.key)] || DEFAULT_OPEN[k.key] : open || DEFAULT_OPEN[k.key];
  const previewText = lang === "en" && pt ? (note[k.key] ?? "") : text;

  return (
    <div className="card" style={{ padding: 14 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div>
          <b>{k.label}</b> <span className={`pill ${isSet ? "green" : "gray"}`}>{isSet ? "Saved" : "Default opening"}</span>
        </div>
        {pt && (
          <div className="chips">
            <button className={`chip ${lang === "pt" ? "on" : ""}`} onClick={() => setLang("pt")} disabled={dirty && lang !== "pt"} title={dirty ? "Save first" : ""}>
              Português
            </button>
            <button className={`chip ${lang === "en" ? "on" : ""}`} onClick={() => setLang("en")} disabled={dirty && lang !== "en"} title={dirty ? "Save first" : "Write in English; it is saved in Portuguese"}>
              Write in English
            </button>
          </div>
        )}
      </div>
      {lang === "en" && pt && (
        <div className="small" style={{ marginTop: 4 }}>
          You write in English; saving translates it and the lead receives Portuguese. {"{situation}"}, {"{stage}"} and {"{risk}"} are always written in Portuguese
          from the record.
        </div>
      )}

      <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
        <b>1. Opening</b> — filled in for each lead
      </label>
      <textarea
        ref={openRef}
        className="input"
        rows={7}
        value={open}
        placeholder={def}
        onChange={(e) => setOpen(e.target.value)}
        style={ta}
      />
      <div className="row small" style={{ gap: 6, flexWrap: "wrap", marginTop: 4, alignItems: "center" }}>
        <span>Insert:</span>
        {PLACEHOLDERS.map((p) => (
          <button key={p.token} className="btn sm ghost" onClick={() => insert(p.token)} title={p.en}>
            {`{${p.token}}`}
          </button>
        ))}
        {def && open.trim() !== def.trim() && (
          <button className="btn sm ghost" onClick={() => setOpen(def)}>
            Back to the default
          </button>
        )}
      </div>

      <label className="small" style={{ display: "block", margin: "10px 0 4px" }}>
        <b>2. Your message</b> — after the opening, the same for every lead in this category
      </label>
      <textarea className="input" rows={4} value={text} placeholder={lang === "en" ? PLACEHOLDER.en : PLACEHOLDER[k.lang]} onChange={(e) => setText(e.target.value)} style={ta} />

      {sample && (
        <details style={{ marginTop: 8 }}>
          <summary className="small">
            What {sample.vars.first_name || "the owner"} at {sample.company} receives{lang === "en" && pt ? " (the saved Portuguese)" : ""}
          </summary>
          <div className="wa-bubble" style={{ whiteSpace: "pre-wrap", marginTop: 6, maxHeight: 320, overflow: "auto" }}>
            {[fillOpening(previewOpen, sample.vars), previewText.trim()].filter(Boolean).join("\n\n")}
          </div>
        </details>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={busy || !dirty} onClick={save}>
          {busy ? (lang === "en" && pt ? "Translating and saving…" : "Saving…") : dirty ? (lang === "en" && pt ? "Save in Portuguese" : "Save") : "Saved"}
        </button>
      </div>
    </div>
  );
}
