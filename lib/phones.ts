import "server-only";
import { secret, getSetting, setSetting } from "./config";
import { q, one } from "./db";
import { logRun } from "./runs";
import { notify } from "./push";

/*
 * Phone numbers for leads, so you can call — and WhatsApp once they've engaged.
 *  FullEnrich (waterfall over many phone providers): finds the owner's mobile from name + company website.
 *    Each number comes back with its line type (mobile / landline / VoIP) and, for US numbers, whether the number is
 *    CONFIRMED to belong to that person. Charged only when a number is found (about 10 credits a mobile).
 *  Twilio Lookup (line type intelligence, $0.008 a check): for numbers from anywhere else, says mobile / landline / VoIP.
 * Only a mobile can be on WhatsApp; a landline is call-only. Nothing is guessed: a number that FullEnrich says belongs
 * to someone else (ownership MISMATCH) is never saved.
 */

const FE = "https://app.fullenrich.com/api/v2";

async function fe<T>(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: T }> {
  const key = await secret("FULLENRICH_API_KEY");
  if (!key) throw new Error("no FullEnrich key");
  const r = await fetch(`${FE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await r.json().catch(() => ({}))) as T;
  return { ok: r.ok, status: r.status, body };
}

export async function fullEnrichCredits(): Promise<number | null> {
  try {
    const r = await fe<{ balance?: number }>("/account/credits");
    return r.ok ? Number(r.body.balance ?? 0) : null;
  } catch {
    return null;
  }
}

interface FePhone {
  number: string;
  region?: string;
  line_type?: "MOBILE" | "LANDLINE" | "VOIP" | "UNKNOWN";
  line_status?: string;
  ownership_match?: "CONFIRMED" | "MISMATCH";
}
interface FeItem {
  custom?: Record<string, string>;
  contact_info?: { most_probable_phone?: FePhone | null; phones?: FePhone[] };
}

/**
 * The owner's own number — only one FullEnrich confirms belongs to this person (ownership CONFIRMED), so it's the
 * decision maker's line, never a company switchboard or a sales desk from a website. A mobile is preferred.
 */
function bestPhone(item: FeItem): FePhone | null {
  const list = [item.contact_info?.most_probable_phone, ...(item.contact_info?.phones ?? [])].filter(Boolean) as FePhone[];
  const usable = list.filter((p) => p.ownership_match === "CONFIRMED" && p.line_status !== "INACTIVE");
  const score = (p: FePhone) => (p.line_type === "MOBILE" ? 0 : 2) + (p.ownership_match === "CONFIRMED" ? 0 : 1);
  return usable.sort((a, b) => score(a) - score(b))[0] ?? null;
}

const lineWord = (t?: string | null) => (t ? t.toLowerCase().replace("nonfixedvoip", "voip").replace("fixedvoip", "voip") : null);

/** One step of the phone search: collect finished FullEnrich jobs, then start the next small batch. */
export async function findPhones(budgetMs = 8_000): Promise<string> {
  const t0 = Date.now();
  if (!(await secret("FULLENRICH_API_KEY"))) return "no FullEnrich key";
  const out: string[] = [];

  // 1. Results (FullEnrich asks for polling no more often than every 5 minutes).
  const jobs = await q<{ phone_job: string }>(
    `select distinct phone_job from leads where phone_job is not null and phone_requested_at < now() - interval '5 minutes'
       and (phone_polled_at is null or phone_polled_at < now() - interval '5 minutes') limit 3`,
  );
  for (const j of jobs) {
    if (Date.now() - t0 > budgetMs) break;
    await q(`update leads set phone_polled_at = now() where phone_job = $1`, [j.phone_job]);
    const r = await fe<{ status?: string; data?: FeItem[]; error?: { code?: string } }>(`/contact/enrich/bulk/${j.phone_job}`).catch(() => null);
    if (!r) continue;
    if (!r.ok) {
      if (r.status === 404) await q(`update leads set phone_job = null, phone_note = 'FullEnrich lost the request' where phone_job = $1`, [j.phone_job]);
      continue; // 400 in_progress: not ready yet
    }
    const st = r.body.status;
    if (st === "CREDITS_INSUFFICIENT") {
      await setSetting("fe_paused", { at: new Date().toISOString(), reason: "FullEnrich credits ran out" });
      await q(`update leads set phone_job = null, phone_requested_at = null where phone_job = $1`, [j.phone_job]);
      await notify({ title: "Phone search paused", body: "FullEnrich credits ran out — top up and it continues by itself.", url: "/settings", tag: "fe-credits" });
      continue;
    }
    if (st !== "FINISHED" && st !== "CANCELED") continue;
    const after = await fullEnrichCredits();
    const ranOut = after !== null && after < 10;
    let found = 0;
    for (const item of r.body.data ?? []) {
      const id = item.custom?.lead_id;
      if (!id) continue;
      const p = bestPhone(item);
      if (!p && ranOut) {
        // Credits ran out during this batch, so an empty answer proves nothing: try this owner again after a top-up.
        await q(`update leads set phone_job = null, phone_requested_at = null, phone_note = 'Will be searched again when credits are topped up' where id = $1`, [id]);
        continue;
      }
      if (!p) {
        const any = (item.contact_info?.phones ?? []).length > 0 || Boolean(item.contact_info?.most_probable_phone);
        await q(`update leads set phone_job = null, phone_note = $2, phone_checked_at = now() where id = $1`, [
          id,
          any ? "FullEnrich found numbers, but none confirmed as the owner's own — not saved" : "FullEnrich found no number for this owner",
        ]);
        continue;
      }
      await q(
        `update leads set direct_mobile = $2, phone_line_type = $3, phone_owner_match = $4, phone_source = 'FullEnrich', phone_job = null,
           phone_note = null, phone_checked_at = now(), updated_at = now() where id = $1 and direct_mobile is null`,
        [id, p.number, lineWord(p.line_type), p.ownership_match ?? null],
      );
      found++;
    }
    await q(`update leads set phone_job = null where phone_job = $1`, [j.phone_job]);
    out.push(`${found} phone${found === 1 ? "" : "s"} found`);
    if (found) await logRun("enrich", true, `FullEnrich: ${found} owner phone number${found === 1 ? "" : "s"} found`);
  }

  // 2. New searches: only leads that passed every check (right company, right person, exact figures), emailed ones first.
  if (await getSetting("fe_paused")) {
    const bal = await fullEnrichCredits();
    if (bal !== null && bal >= 10) await setSetting("fe_paused", null);
    else return out.join("; ") || "paused — FullEnrich credits";
  }
  if (Date.now() - t0 > budgetMs) return out.join("; ");
  const pending = await one<{ n: number }>(`select count(*) as n from leads where phone_job is not null`);
  if (Number(pending?.n ?? 0) >= 10) return out.join("; ") || "waiting for results";
  const bal = await fullEnrichCredits();
  if (bal === null) return out.join("; ") || "FullEnrich didn't answer";
  if (bal < 10) {
    await setSetting("fe_paused", { at: new Date().toISOString(), reason: `FullEnrich has ${bal} credits left (a mobile costs about 10)` });
    return out.join("; ") || "paused — FullEnrich credits";
  }
  const running = Number(pending?.n ?? 0);
  const free = bal - running * 10;
  if (free < 10) return out.join("; ") || "waiting — credits are reserved for the searches still running";
  const take = Math.max(1, Math.min(5, Math.floor(free / 10)));
  const leads = await q<{ id: string; founder_first_name: string; founder_last_name: string; company_domain: string | null; company_name: string; linkedin_url: string | null }>(
    `select id, founder_first_name, founder_last_name, company_domain, company_name, linkedin_url from leads
     where checks_ok and coalesce((proof->'owner'->>'ok')::boolean, false) and direct_mobile is null and phone_job is null and phone_checked_at is null
       and founder_first_name is not null and founder_last_name is not null and status <> 'unsubscribed'
     order by auto_email_sent desc, contacted_at asc nulls last, updated_at desc limit $1`,
    [take],
  );
  if (!leads.length) return out.join("; ") || "no leads need a phone";
  const r = await fe<{ enrichment_id?: string; error?: { code?: string; message?: string } }>("/contact/enrich/bulk?silentFail=true", {
    method: "POST",
    body: JSON.stringify({
      name: `NEXGEN phones ${new Date().toISOString().slice(0, 16)}`,
      data: leads.map((l) => ({
        first_name: l.founder_first_name,
        last_name: l.founder_last_name,
        ...(l.company_domain ? { domain: l.company_domain } : {}),
        company_name: l.company_name,
        ...(l.linkedin_url ? { linkedin_url: l.linkedin_url } : {}),
        enrich_fields: ["contact.phones"],
        custom: { lead_id: l.id },
      })),
    }),
  });
  if (!r.ok || !r.body.enrichment_id) {
    await logRun("enrich", false, `FullEnrich refused the phone search: ${r.body.error?.message ?? r.body.error?.code ?? r.status}`);
    return out.join("; ") || "FullEnrich refused";
  }
  await q(`update leads set phone_job = $2, phone_requested_at = now(), phone_polled_at = null where id = any($1)`, [leads.map((l) => l.id), r.body.enrichment_id]);
  await logRun("enrich", true, `FullEnrich: looking up the owner's phone for ${leads.length} lead${leads.length === 1 ? "" : "s"} (${bal} credits left)`);
  out.push(`${leads.length} sent to FullEnrich`);
  return out.join("; ");
}

/** Twilio Lookup: mobile, landline or VoIP for numbers that didn't come with a line type. */
export async function checkLineTypes(max = 5): Promise<string> {
  const sid = await secret("TWILIO_ACCOUNT_SID");
  const token = await secret("TWILIO_AUTH_TOKEN");
  if (!sid || !token) return "no Twilio key";
  const rows = await q<{ id: string; direct_mobile: string }>(
    `select id, direct_mobile from leads where direct_mobile is not null and phone_line_type is null and (phone_checked_at is null or phone_checked_at < now() - interval '30 days') limit $1`,
    [max],
  );
  let n = 0;
  for (const r of rows) {
    const num = r.direct_mobile.replace(/[^\d+]/g, "");
    const e164 = num.startsWith("+") ? num : num.length === 10 ? `+1${num}` : num.length === 11 && num.startsWith("1") ? `+${num}` : `+${num}`;
    try {
      const res = await fetch(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=line_type_intelligence`, {
        headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64") },
        signal: AbortSignal.timeout(10_000),
      });
      const j = (await res.json().catch(() => ({}))) as { valid?: boolean; line_type_intelligence?: { type?: string } | null; message?: string };
      if (!res.ok) {
        await logRun("enrich", false, `Twilio Lookup refused: ${j.message ?? res.status}`);
        break;
      }
      const type = j.valid === false ? "invalid" : lineWord(j.line_type_intelligence?.type) ?? "unknown";
      await q(`update leads set phone_line_type = $2, phone_checked_at = now() where id = $1`, [r.id, type]);
      n++;
    } catch {
      break;
    }
  }
  return `${n} number${n === 1 ? "" : "s"} checked`;
}
