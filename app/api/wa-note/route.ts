import { getSetting } from "@/lib/config";
import { one, q } from "@/lib/db";
import { viewWhere } from "@/lib/leadQuery";
import { openText, sealText } from "@/lib/privacy";
import { logRun } from "@/lib/runs";
import { toPortuguese } from "@/lib/translate";
import { getNote, langOf, NOTE_LEAD_COLS, saveNote, situation, type NoteLead } from "@/lib/waNote";
import { json } from "../_util";

export const dynamic = "force-dynamic";

type Row = NoteLead & { founder_full_name: string | null; wa_opener: string | null; wa_body: string | null; wa_saved_at: string | null };

const target = (l: Row) => ({
  id: l.id,
  company: l.dba || l.company_name,
  person: l.founder_full_name,
  phone: l.direct_mobile,
  lang: langOf(l),
  // Written from this lead's record; "opener"/"body" are what you saved for this lead (sealed at rest).
  situation: situation(l),
  opener: openText(l.wa_opener),
  body: openText(l.wa_body),
  saved_at: l.wa_saved_at,
});

/**
 * The WhatsApp message: your default text per language, and every lead in the view that is on WhatsApp and not
 * contacted yet — each with its opening written from its own record, and the message you saved for it, if any.
 * ?id= returns that one lead (the lead drawer), whatever its WhatsApp status.
 */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const cols = `${NOTE_LEAD_COLS}, wa_opener, wa_body, wa_saved_at`;
  let rows: Row[];
  const id = u.get("id");
  if (id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "No lead" }, 400);
    rows = await q<Row>(`select ${cols} from leads where id = $1`, [id]);
  } else {
    const { shown, params, order } = await viewWhere(new URLSearchParams(u.get("view") ?? ""));
    rows = await q<Row>(`select ${cols} from leads where ${shown} and wa_present is true and reached_at is null order by ${order} limit 1000`, params);
  }
  return json({ note: await getNote(), my_name: (await getSetting<string>("wa_my_name")) ?? "", targets: rows.map(target) });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { action?: string; en?: string; pt?: string; my_name?: string; id?: string; opener?: string; body?: string; text?: string };
  if (b.action === "save") return json({ note: await saveNote({ en: b.en, pt: b.pt }, b.my_name) });
  const idOk = /^[0-9a-f-]{36}$/i.test(String(b.id ?? ""));
  if (b.action === "save_lead") {
    if (!idOk) return json({ error: "No lead" }, 400);
    const t = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
    const opener = t(b.opener);
    const body = t(b.body);
    const r = await one<{ id: string }>(
      `update leads set wa_opener = $2, wa_body = $3, wa_saved_at = case when $2::text is null and $3::text is null then null else now() end where id = $1 returning id`,
      [b.id, opener ? sealText(opener) : null, body ? sealText(body) : null],
    );
    if (!r) return json({ error: "Lead not found" }, 404);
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
