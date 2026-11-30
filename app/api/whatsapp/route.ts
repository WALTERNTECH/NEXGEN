import { getSetting, setSetting } from "@/lib/config";
import { json, bad, body } from "../_util";

export const dynamic = "force-dynamic";

/** The WhatsApp message template and the name that signs it. */
export async function GET() {
  return json({ template: await getSetting<string>("wa_template"), my_name: (await getSetting<string>("wa_my_name")) ?? "" });
}

export async function POST(req: Request) {
  const b = await body<{ template?: string; my_name?: string }>(req);
  const t = String(b.template ?? "").trim();
  if (!t) return bad("Write a message first");
  if (t.length > 1500) return bad("Keep the message under 1,500 characters");
  await setSetting("wa_template", t);
  await setSetting("wa_my_name", String(b.my_name ?? "").trim().slice(0, 80));
  return json({ ok: true });
}
