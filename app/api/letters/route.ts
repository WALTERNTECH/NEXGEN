import { q, one } from "@/lib/db";
import { getSettings, setSetting } from "@/lib/config";
import { completeWhere, GROUP_SQL, IN_COURT } from "@/lib/leadQuery";
import {
  checkLetterText,
  cleanSetup,
  letterAuto,
  letterDailyCap,
  letterParts,
  letterSetup,
  letterTexts,
  lobMode,
  mailableSql,
  saveLetterText,
  sendLetter,
  setupMissing,
  LETTER_KEYS,
  LETTER_KEY_LABEL,
  LETTER_LEAD_COLS,
  type LetterLead,
} from "@/lib/letters";
import type { WaGroup, WaKey } from "@/lib/whatsapp";
import { logRun } from "@/lib/runs";
import { waTemplates } from "@/lib/whatsapp";
import { json, bad, body } from "../_util";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const SAMPLE_SQL: Record<WaKey, string> = {
  tax_en: `coalesce(country, 'US') = 'US' and category = 'tax' and not ${IN_COURT}`,
  debt_en: `coalesce(country, 'US') = 'US' and category = 'debt' and not ${IN_COURT}`,
  suit_en: `coalesce(country, 'US') = 'US' and ${IN_COURT}`,
  tax_pt: `country = 'BR' and not ${IN_COURT}`,
  suit_pt: `country = 'BR' and ${IN_COURT}`,
};

/** Everything the Letters page shows: setup, your texts, automatic sending, counts and the latest letters. */
export async function GET(req: Request) {
  // ?brief=1: just whether letters can go out, and in which mode (for the lead panel and the send run).
  if (new URL(req.url).searchParams.get("brief")) {
    const [mode, setup, texts] = await Promise.all([lobMode(), letterSetup(), letterTexts()]);
    return json({ mode, setup_missing: setupMissing(setup), texts_saved: Object.keys(texts) });
  }
  const st = await getSettings();
  const base = completeWhere(st.individual_min_amount);
  const mode = await lobMode();
  const [setup, texts, auto, cap, wa] = await Promise.all([letterSetup(), letterTexts(), letterAuto(), letterDailyCap(), waTemplates()]);
  const samples = await Promise.all(
    LETTER_KEYS.map((k) =>
      one<LetterLead>(`select ${LETTER_LEAD_COLS} from leads where ${base} and ${SAMPLE_SQL[k]} order by (founder_full_name is null), filing_date desc nulls last limit 1`),
    ),
  );
  const [counts, recent] = await Promise.all([
    one<Record<string, string>>(
      `select ${(Object.keys(GROUP_SQL) as WaGroup[]).map((g) => `count(*) filter (where ${GROUP_SQL[g]} and ${mailableSql(mode)}) as ${g}`).join(", ")},
              (select count(*) from letters where mode = 'live' and status <> 'failed') as live,
              (select count(*) from letters where mode = 'test' and status <> 'failed') as test,
              (select count(*) from letters where mode = 'live' and status <> 'failed' and created_at > now() - interval '24 hours') as today,
              (select count(*) from letters where status = 'failed' and created_at > now() - interval '7 days') as failed
       from leads where ${base}`,
    ),
    q(
      `select x.id, x.lead_id, x.mode, x.status, x.lob_id, x.expected_delivery::text as expected, x.error, x.origin, x.template, x.created_at,
              l.company_name, l.dba, l.country
       from letters x join leads l on l.id = x.lead_id order by x.created_at desc limit 60`,
    ),
  ]);
  return json({
    mode,
    setup,
    setup_missing: setupMissing(setup),
    texts,
    auto,
    cap,
    keys: LETTER_KEYS.map((k, i) => {
      const s = samples[i];
      return { key: k, label: LETTER_KEY_LABEL[k], wa_text: wa[k]?.text || null, sample: s ? { id: s.id, company: s.dba || s.company_name, ...letterParts(s, k, texts[k]) } : null };
    }),
    counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, Number(v)])),
    recent,
  });
}

export async function POST(req: Request) {
  const b = await body<{
    action?: string;
    setup?: Record<string, unknown>;
    key?: string;
    text?: string;
    group?: string;
    on?: boolean;
    cap?: number;
    ids?: string[];
    confirm?: string;
    id?: string;
    value?: boolean;
  }>(req);

  if (b.action === "setup") {
    const s = cleanSetup((b.setup ?? {}) as never);
    await setSetting("letter_setup", s);
    return json({ ok: true, setup: s, setup_missing: setupMissing(s) });
  }
  if (b.action === "text") {
    if (!LETTER_KEYS.includes(b.key as WaKey)) return bad("Unknown letter");
    const err = checkLetterText(String(b.text ?? ""));
    if (err) return bad(err);
    await saveLetterText(b.key as WaKey, String(b.text));
    return json({ ok: true });
  }
  if (b.action === "auto") {
    if (!["tax", "debt", "suit"].includes(String(b.group))) return bad("Unknown group");
    if (b.on && (await lobMode()) !== "live") return bad("Automatic letters start once your live Lob key is in Settings (test keys never mail anything)");
    const a = await letterAuto();
    a[b.group as WaGroup] = Boolean(b.on);
    await setSetting("letter_auto", a);
    await logRun("system", true, `Automatic letters ${b.on ? "on" : "off"} for ${b.group}`);
    return json({ ok: true, auto: a });
  }
  if (b.action === "cap") {
    const n = Math.max(1, Math.min(2000, Math.round(Number(b.cap) || 0)));
    await setSetting("letter_daily_cap", n);
    return json({ ok: true, cap: n });
  }
  if (b.action === "send") {
    const ids = (b.ids ?? []).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 10);
    if (!ids.length) return bad("No leads given");
    if (b.confirm !== "test" && b.confirm !== "live") return bad("Confirm test or live");
    const results = [];
    for (const id of ids) results.push(await sendLetter(id, "you", b.confirm));
    return json({ results });
  }
  if (b.action === "optout") {
    if (!b.id || !/^[0-9a-f-]{36}$/i.test(b.id)) return bad("No lead");
    const l = await one<{ company_name: string }>(
      `update leads set mail_optout_at = ${b.value ? "now()" : "null"}, updated_at = now() where id = $1 returning company_name`,
      [b.id],
    );
    if (!l) return bad("not found", 404);
    await logRun("system", true, `${l.company_name}: ${b.value ? "asked not to receive letters" : "letters allowed again"}`, { lead_id: b.id });
    return json({ ok: true });
  }
  return bad("Unknown action");
}

