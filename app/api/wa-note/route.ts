import { getSetting } from "@/lib/config";
import { one, q } from "@/lib/db";
import { LEAD_ORDER, viewWhere } from "@/lib/leadQuery";
import { logRun } from "@/lib/runs";
import { getNote, langOf, NOTE_LEAD_COLS, saveNote, situation, type NoteLead } from "@/lib/waNote";
import { json } from "../_util";

export const dynamic = "force-dynamic";

/**
 * The WhatsApp message: your saved text, and every lead in the Leads-page view that is on WhatsApp and not contacted
 * yet, each with its own opening (the company's situation) ready to go.
 */
export async function GET(req: Request) {
  const view = new URL(req.url).searchParams.get("view") ?? "";
  const { shown, params } = await viewWhere(new URLSearchParams(view));
  const rows = await q<NoteLead & { founder_full_name: string | null }>(
    `select ${NOTE_LEAD_COLS} from leads where ${shown} and wa_present is true and reached_at is null order by ${LEAD_ORDER} limit 1000`,
    params,
  );
  return json({
    note: await getNote(),
    my_name: (await getSetting<string>("wa_my_name")) ?? "",
    targets: rows.map((l) => ({
      id: l.id,
      company: l.dba || l.company_name,
      person: l.founder_full_name,
      phone: l.direct_mobile,
      lang: langOf(l),
      situation: situation(l),
    })),
  });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { action?: string; en?: string; pt?: string; my_name?: string; id?: string };
  if (b.action === "save") return json({ note: await saveNote({ en: b.en, pt: b.pt }, b.my_name) });
  if (b.action === "sent") {
    if (!/^[0-9a-f-]{36}$/i.test(String(b.id ?? ""))) return json({ error: "No lead" }, 400);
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
