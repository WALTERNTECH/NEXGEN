import { getSetting, setSetting } from "@/lib/config";
import { q } from "@/lib/db";
import {
  WA_INTRO,
  WA_KEYS,
  WA_KEY_LABEL,
  WA_LEAD_COLS,
  keyOfLead,
  refreshTemplates,
  saveTemplateText,
  submitTemplate,
  verifyToken,
  waAuto,
  waConfigured,
  waConnection,
  waDailyCap,
  waRender,
  waTemplates,
  waValues,
  type WaGroup,
  type WaKey,
  type WaLead,
} from "@/lib/whatsapp";
import { json, bad, body } from "../_util";

export const dynamic = "force-dynamic";

/** A real lead for each message, so the preview (and Meta's required example) shows real figures. */
async function samples() {
  const rows = await q<WaLead>(
    `select distinct on (k) * from (
       select ${WA_LEAD_COLS},
         (case when source = 'courtlistener' or coalesce((raw->>'in_court')::boolean, false) then 'suit' when category = 'tax' then 'tax' else 'debt' end)
         || '_' || (case when country = 'BR' then 'pt' else 'en' end) as k
       from leads where direct_mobile is not null and phone_owner_match in ('CONFIRMED','OFFICIAL') and category in ('tax','debt')
     ) x order by k, (debt_amount is not null) desc`,
  );
  const out: Partial<Record<WaKey, { company: string; values: string[] }>> = {};
  for (const r of rows) {
    const k = keyOfLead(r);
    if (k && !out[k]) out[k] = { company: r.company_name, values: waValues(r, k) };
  }
  return out;
}

const FALLBACK: Record<WaKey, string[]> = {
  tax_en: ["Maria", "Acme Supply LLC", "Florida Department of Revenue delinquent list", "$48,200.00", "sales and use tax", "March 3, 2026"],
  debt_en: ["James", "Bright Path Logistics Inc", "SBA 7(a) loan record", "$61,500.00", "an SBA 7(a) loan from Wells Fargo Bank", "June 12, 2026"],
  suit_en: ["Daniel", "Keystone Freight Inc", "Pearl Capital Rivis Ventures LLC", "November 21, 2026", "U.S. District Court, E.D. Pennsylvania", "2:26-cv-04431", "$212,900.00"],
  tax_pt: ["Carlos", "Transportes Rio Verde Ltda", "R$ 1.834.220,55", "tributos federais", "13 de junho de 2024"],
  suit_pt: ["Carlos", "Transportes Rio Verde Ltda", "R$ 1.834.220,55", "13 de junho de 2024"],
};

export async function GET(req: Request) {
  const u = new URL(req.url);
  if (u.searchParams.get("refresh")) await refreshTemplates(true).catch(() => null);
  const [tpls, smp, auto, configured] = await Promise.all([waTemplates(), samples(), waAuto(), waConfigured()]);
  const origin = process.env.NEXT_PUBLIC_APP_URL || u.origin;
  const counts = await q<{ optin: number; sent: number; delivered: number; read: number; failed: number; replied: number; sent_24h: number }>(
    `select (select count(*) from leads where wa_optin_at is not null) as optin,
            count(*) filter (where direction = 'out' and status in ('sent','delivered','read')) as sent,
            count(*) filter (where direction = 'out' and status in ('delivered','read')) as delivered,
            count(*) filter (where direction = 'out' and status = 'read') as read,
            count(*) filter (where direction = 'out' and status = 'failed') as failed,
            (select count(*) from leads where wa_replied_at is not null) as replied,
            count(*) filter (where direction = 'out' and status <> 'failed' and created_at > now() - interval '24 hours') as sent_24h
     from wa_messages`,
  );
  return json({
    // The manual message (opens your own WhatsApp) kept for leads you message yourself.
    template: await getSetting<string>("wa_template"),
    my_name: (await getSetting<string>("wa_my_name")) ?? "",
    configured,
    connection: configured ? await waConnection(Boolean(u.searchParams.get("refresh"))) : null,
    webhook: { url: `${origin}/api/webhooks/whatsapp`, verify_token: await verifyToken() },
    auto,
    daily_cap: await waDailyCap(),
    counts: counts[0] ?? null,
    messages: WA_KEYS.map((k) => {
      const s = smp[k];
      const values = s?.values ?? FALLBACK[k];
      const t = tpls[k];
      return {
        key: k,
        label: WA_KEY_LABEL[k],
        intro: WA_INTRO[k].text,
        sample_company: s?.company ?? null,
        values,
        text: t?.text ?? "",
        status: t?.status ?? (t?.text ? "DRAFT" : null),
        reason: t?.reason ?? null,
        name: t?.name ?? null,
        submitted_at: t?.submitted_at ?? null,
        preview: waRender(k, values, t?.text || "…your message…"),
      };
    }),
  });
}

export async function POST(req: Request) {
  const b = await body<{ action?: string; key?: WaKey; text?: string; group?: WaGroup; on?: boolean; cap?: number; template?: string; my_name?: string }>(req);
  try {
    if (b.action === "save" || b.action === "submit") {
      if (!b.key || !WA_KEYS.includes(b.key)) return bad("Unknown message");
      await saveTemplateText(b.key, String(b.text ?? ""));
      if (b.action === "submit") {
        const smp = (await samples())[b.key]?.values ?? FALLBACK[b.key];
        await submitTemplate(b.key, smp);
      }
      return json({ ok: true });
    }
    if (b.action === "auto") {
      if (!b.group || !["tax", "debt", "suit"].includes(b.group)) return bad("Unknown group");
      const cur = await waAuto();
      await setSetting("wa_auto", { ...cur, [b.group]: Boolean(b.on) });
      return json({ ok: true });
    }
    if (b.action === "cap") {
      const n = Math.round(Number(b.cap));
      if (!(n >= 1 && n <= 100_000)) return bad("Enter a number of messages a day");
      await setSetting("wa_daily_cap", n);
      return json({ ok: true });
    }
    // Manual message (opens your own WhatsApp with it typed in).
    const t = String(b.template ?? "").trim();
    if (!t) return bad("Write a message first");
    if (t.length > 1500) return bad("Keep the message under 1,500 characters");
    await setSetting("wa_template", t);
    await setSetting("wa_my_name", String(b.my_name ?? "").trim().slice(0, 80));
    return json({ ok: true });
  } catch (e) {
    return bad((e as Error).message);
  }
}
