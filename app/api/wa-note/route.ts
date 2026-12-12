import { getSettings } from "@/lib/config";
import { one, q } from "@/lib/db";
import { completeWhere, GROUP_SQL, URGENT_ORDER, viewWhere } from "@/lib/leadQuery";
import { enKey, NOTE_KEYS, openKey, tokensIn, type NoteKey, type OpeningVars } from "@/lib/noteKeys";
import { openText, sealText } from "@/lib/privacy";
import { logRun } from "@/lib/runs";
import { toPortuguese } from "@/lib/translate";
import { categoryText, getNote, langOf, NOTE_LEAD_COLS, noteKeyOf, openingVars, saveNote, situation, type Note, type NoteLead } from "@/lib/waNote";
import { json } from "../_util";

export const dynamic = "force-dynamic";

type Row = NoteLead & { founder_full_name: string | null; wa_opener: string | null; wa_tpl: string | null; wa_body: string | null; wa_saved_at: string | null };
const COLS = `${NOTE_LEAD_COLS}, wa_opener, wa_tpl, wa_body, wa_saved_at`;

const target = (l: Row, note: Note) => ({
  id: l.id,
  company: l.dba || l.company_name,
  person: l.founder_full_name,
  phone: l.direct_mobile,
  lang: langOf(l),
  key: noteKeyOf(l),
  // Written from this lead's record now, and your saved message for the lead's category (Settings).
  situation: situation(l, note),
  category_text: categoryText(note, l),
  // What you saved for this lead (sealed at rest): the opening, the category message and your own text, exactly.
  opener: openText(l.wa_opener),
  tpl: openText(l.wa_tpl),
  body: openText(l.wa_body),
  saved_at: l.wa_saved_at,
});

/** For Settings: one lead of each category (the most urgent), to show the opening your message goes under. */
async function samples() {
  const st = await getSettings();
  const base = completeWhere(st.individual_min_amount);
  const br = `upper(coalesce(country, 'US')) = 'BR'`;
  const where: Record<NoteKey, string> = {
    tax_pt: `${br} and cleared_at is null and ${GROUP_SQL.tax}`,
    suit_pt: `${br} and cleared_at is null and ${GROUP_SQL.suit}`,
    cleared_pt: `${br} and cleared_at is not null`,
    tax_en: `not ${br} and cleared_at is null and ${GROUP_SQL.tax}`,
    debt_en: `not ${br} and cleared_at is null and ${GROUP_SQL.debt}`,
    suit_en: `not ${br} and cleared_at is null and ${GROUP_SQL.suit}`,
    cleared_en: `not ${br} and cleared_at is not null`,
  };
  const out: Partial<Record<NoteKey, { company: string; vars: OpeningVars }>> = {};
  for (const k of NOTE_KEYS) {
    const l = await one<Row>(`select ${COLS} from leads where ${base} and ${where[k.key]} and direct_mobile is not null order by ${URGENT_ORDER} limit 1`);
    if (l) out[k.key] = { company: l.dba || l.company_name, vars: openingVars(l) };
  }
  return out;
}

/**
 * The WhatsApp message. ?templates=1: your message per category, with a sample opening for each (Settings).
 * ?id=: one lead (the lead drawer). Otherwise every lead in the view that is on WhatsApp and not contacted yet.
 */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const note = await getNote();
  if (u.get("templates")) return json({ note, samples: await samples() });
  let rows: Row[];
  const id = u.get("id");
  if (id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "No lead" }, 400);
    rows = await q<Row>(`select ${COLS} from leads where id = $1`, [id]);
  } else {
    const { shown, params, order } = await viewWhere(new URLSearchParams(u.get("view") ?? ""));
    rows = await q<Row>(`select ${COLS} from leads where ${shown} and wa_present is true and reached_at is null order by ${order} limit 1000`, params);
  }
  return json({ note, targets: rows.map((l) => target(l, note)) });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as Record<string, string | undefined>;
  const t = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
  // One category: its opening template and message. Brazil written in English: kept as your draft, saved in Portuguese.
  if (b.action === "save_category") {
    const k = NOTE_KEYS.find((x) => x.key === b.key);
    if (!k) return json({ error: "Unknown category" }, 400);
    const open = t(b.open);
    const text = t(b.text);
    const n: Partial<Note> = {};
    let lost: string[] = [];
    if (k.lang === "pt" && b.lang === "en") {
      // Only what you changed is translated again; the other text keeps its Portuguese.
      try {
        if (b.open_changed) {
          const o = open ? (await toPortuguese(open)).text : "";
          lost = tokensIn(open).filter((x) => !o.includes(x));
          n[enKey(openKey(k.key))] = open;
          n[openKey(k.key)] = o;
        }
        if (b.text_changed) {
          n[enKey(k.key)] = text;
          n[k.key] = text ? (await toPortuguese(text)).text : "";
        }
      } catch (e) {
        return json({ error: `Not saved — ${(e as Error).message}` }, 502);
      }
    } else {
      n[openKey(k.key)] = open;
      n[k.key] = text;
    }
    return json({ note: await saveNote(n), lost });
  }
  const idOk = /^[0-9a-f-]{36}$/i.test(String(b.id ?? ""));
  if (b.action === "save_lead") {
    if (!idOk) return json({ error: "No lead" }, 400);
    const seal = (s: unknown) => (t(s) ? sealText(t(s)) : null);
    const r = await one<{ id: string }>(
      `update leads set wa_opener = $2, wa_tpl = $3, wa_body = $4, wa_saved_at = now() where id = $1 returning id`,
      [b.id, seal(b.opener), seal(b.tpl), seal(b.body)],
    );
    if (!r) return json({ error: "Lead not found" }, 404);
    return json({ ok: true });
  }
  if (b.action === "reset_lead") {
    if (!idOk) return json({ error: "No lead" }, 400);
    await q(`update leads set wa_opener = null, wa_tpl = null, wa_body = null, wa_saved_at = null where id = $1`, [b.id]);
    return json({ ok: true });
  }
  if (b.action === "translate") {
    try {
      return json(await toPortuguese(String(b.text ?? "")));
    } catch (e) {
      return json({ error: (e as Error).message }, 502);
    }
  }
  if (b.action === "sent") {
    if (!idOk) return json({ error: "No lead" }, 400);
    const l = await one<{ company_name: string }>(
      `update leads set reached_at = coalesce(reached_at, now()), wa_sent_at = now(), updated_at = now() where id = $1 returning company_name`,
      [b.id],
    );
    if (!l) return json({ error: "Lead not found" }, 404);
    await logRun("system", true, `WhatsApp message sent from your WhatsApp to ${l.company_name}`, { lead_id: b.id });
    return json({ ok: true });
  }
  return json({ error: "Unknown action" }, 400);
}
