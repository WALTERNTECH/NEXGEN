import "server-only";
import { secret } from "./config";
import { q } from "./db";
import { logRun } from "./runs";
import { baseName } from "./owners";
import { norm, namesPerson, isOwnerTitle, STATES, type GovContact } from "./proof";

/*
 * Phone numbers come ONLY from government filings the company made itself, which by law must name the people who
 * run it and how to reach them, and which the agency publishes:
 *   US DOT FMCSA register (form MCS-150) — every trucking / transport company: its officers, phone and cell phone.
 *   CMS NPI Registry (NPPES)             — every healthcare provider: its authorized official's name, title and phone.
 * A number is attached to a lead only when the filing is for the same company (same name, same state) AND names the
 * lead's own person beside it. No data broker, enrichment tool or website is ever used for a number.
 *  Twilio Lookup (carrier data) then only says whether the number is a mobile, landline or VoIP — it never supplies one.
 */

export const GOV_PHONE_SOURCES = ["US DOT FMCSA register", "CMS NPI Registry"] as const;

type Lead = {
  id: string;
  company_name: string;
  dba: string | null;
  is_individual: boolean | null;
  biz_state: string | null;
  court_id: string | null;
  founder_full_name: string | null;
  founder_first_name: string | null;
  founder_last_name: string | null;
};

const same = (a: string, b: string) => {
  const x = norm(baseName(a));
  return Boolean(x) && x === norm(baseName(b));
};
const digits = (s: string | null | undefined) => {
  const d = String(s ?? "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d.length === 10 ? d : null;
};
const title = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const stateOf = (l: Lead) => {
  const st = (l.biz_state ?? (l.court_id ? String(l.court_id).slice(0, 2) : "") ?? "").toLowerCase();
  return STATES[st] ? st.toUpperCase() : null;
};

interface Found extends GovContact {
  /** The filing names a different person than the lead's — not used, just noted. */
  other?: boolean;
}

/** US DOT FMCSA register (data.transportation.gov, refreshed daily): company officers + phone from form MCS-150. */
async function fmcsa(l: Lead, names: string[], state: string): Promise<Found[]> {
  const out: Found[] = [];
  for (const n of names) {
    const b = baseName(n).trim().replace(/'/g, "''");
    if (b.length < 3) continue;
    const u = new URL("https://data.transportation.gov/resource/az4n-8mr2.json");
    u.searchParams.set("$select", "dot_number,legal_name,dba_name,phy_state,phone,cell_phone,company_officer_1,company_officer_2,status_code,mcs150_date");
    u.searchParams.set("$where", `phy_state = '${state}' and (upper(legal_name) like '${b}%' or upper(dba_name) like '${b}%')`);
    u.searchParams.set("$limit", "20");
    const r = await fetch(u, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw new Error(`FMCSA ${r.status}`);
    const rows = (await r.json()) as Record<string, string | undefined>[];
    for (const row of rows) {
      if (!(same(row.legal_name ?? "", n) || same(row.dba_name ?? "", n))) continue;
      if (row.status_code && row.status_code !== "A") continue; // inactive registration
      const phone = digits(row.cell_phone) ?? digits(row.phone);
      const url = `https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=${row.dot_number}`;
      const officers = [row.company_officer_1, row.company_officer_2].map((x) => (x ?? "").trim()).filter(Boolean);
      officers.forEach((o, i) => {
        const mine = namesPerson(norm(o), l.founder_first_name, l.founder_last_name);
        out.push({
          source: "US DOT FMCSA register",
          url,
          id: `USDOT ${row.dot_number}`,
          name: title(o),
          // The first officer on the filing is the one who runs it; the second is only shown to work there.
          title: i === 0 ? "company officer on its DOT registration" : "second officer on its DOT registration",
          owner: i === 0,
          phone,
          other: !mine,
        });
      });
    }
    if (out.length) break;
  }
  return out;
}

/** CMS NPI Registry (NPPES API): the organisation's authorized official — name, title and phone. */
async function npi(l: Lead, names: string[], state: string): Promise<Found[]> {
  const out: Found[] = [];
  for (const n of names) {
    const b = baseName(n).trim();
    if (b.length < 3) continue;
    const u = new URL("https://npiregistry.cms.hhs.gov/api/");
    u.searchParams.set("version", "2.1");
    u.searchParams.set("enumeration_type", "NPI-2");
    u.searchParams.set("organization_name", `${b}*`);
    u.searchParams.set("state", state);
    u.searchParams.set("limit", "20");
    const r = await fetch(u, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw new Error(`NPI Registry ${r.status}`);
    const j = (await r.json()) as { results?: { number: string; basic?: Record<string, string> }[] };
    for (const row of j.results ?? []) {
      const bsc = row.basic ?? {};
      if (!same(bsc.organization_name ?? "", n) || (bsc.status && bsc.status !== "A")) continue;
      const name = [bsc.authorized_official_first_name, bsc.authorized_official_last_name].filter(Boolean).join(" ").trim();
      if (!name) continue;
      const t = bsc.authorized_official_title_or_position ?? "authorized official";
      out.push({
        source: "CMS NPI Registry",
        url: `https://npiregistry.cms.hhs.gov/provider-view/${row.number}`,
        id: `NPI ${row.number}`,
        name: title(name),
        title: title(t),
        owner: isOwnerTitle(t),
        phone: digits(bsc.authorized_official_telephone_number),
        other: !namesPerson(norm(name), l.founder_first_name, l.founder_last_name),
      });
    }
    if (out.length) break;
  }
  return out;
}

/**
 * One step: look up a few leads in the government registers. A number is attached only when the filing names the
 * lead's own person. If the lead has no person yet, the filing's officer becomes the person (it's an official record).
 */
export async function govPhones(budgetMs = 8_000): Promise<string> {
  const t0 = Date.now();
  const rows = await q<Lead>(
    `select id, company_name, dba, is_individual, biz_state, court_id, founder_full_name, founder_first_name, founder_last_name from leads
      where coalesce(source,'') <> 'test' and direct_mobile is null and status <> 'unsubscribed'
        and (gov_phone_checked_at is null or gov_phone_checked_at < now() - interval '30 days')
        and (coalesce(debt_amount, 0) > 0 or coalesce(tax_debt, 0) > 0)
      order by (direct_email is not null) desc, gov_phone_checked_at asc nulls first, created_at desc limit 12`,
  );
  let checked = 0;
  let found = 0;
  for (const l of rows) {
    if (Date.now() - t0 > budgetMs) break;
    const state = stateOf(l);
    const names = [...new Set([l.is_individual ? l.dba : l.company_name, l.dba].filter(Boolean) as string[])];
    if (!state || !names.length) {
      await q(`update leads set gov_phone_checked_at = now() where id = $1`, [l.id]);
      checked++;
      continue;
    }
    let hits: Found[];
    try {
      hits = [...(await fmcsa(l, names, state)), ...(await npi(l, names, state))];
    } catch (e) {
      await logRun("enrich", false, `Government phone lookup paused: ${(e as Error).message}`);
      break;
    }
    checked++;
    const hasPerson = Boolean(l.founder_first_name && l.founder_last_name);
    // The lead's own person, named in a filing that gives a number.
    let pick = hits.find((h) => !h.other && h.phone);
    // No person on the lead yet: the filing's officer (who runs it) is an official record of who to contact.
    if (!pick && !hasPerson) pick = hits.find((h) => h.owner && h.phone);
    if (pick) {
      const [first, ...rest] = pick.name.split(" ");
      const contact: GovContact = { source: pick.source, url: pick.url, name: pick.name, title: pick.title, phone: pick.phone, owner: pick.owner, id: pick.id };
      await q(
        `update leads set gov_contact = $2, gov_phone_checked_at = now(),
           direct_mobile = $3, phone_source = $4, phone_owner_match = 'CONFIRMED', phone_line_type = null, phone_checked_at = null,
           phone_note = $5,
           founder_full_name = coalesce(founder_full_name, $6), founder_first_name = coalesce(founder_first_name, $7),
           founder_last_name = coalesce(founder_last_name, $8), founder_title = coalesce(founder_title, $9),
           founder_source = coalesce(founder_source, $4),
           proof = null, checks_at = null, updated_at = now()
         where id = $1 and direct_mobile is null`,
        [l.id, JSON.stringify(contact), pick.phone, pick.source, `Filed by the company with the ${pick.source} (${pick.id}): ${pick.name}, ${pick.title}`,
         pick.name, first, rest.pop() ?? null, pick.source === "US DOT FMCSA register" ? (pick.owner ? "Company officer (US DOT filing)" : "Second officer (US DOT filing)") : title(pick.title)],
      );
      await logRun("enrich", true, `${l.company_name}: number from the ${pick.source} (${pick.id}) — filed for ${pick.name}`, { lead_id: l.id });
      found++;
    } else {
      const other = hits.find((h) => h.other);
      await q(`update leads set gov_phone_checked_at = now(), gov_contact = $2, phone_note = $3 where id = $1`, [
        l.id,
        hits[0] ? JSON.stringify({ ...hits[0], phone: null }) : null,
        hits.length
          ? other
            ? `The ${other.source} (${other.id}) names ${other.name}, not ${l.founder_full_name} — no number used`
            : `On the ${hits[0].source} (${hits[0].id}) but no number filed`
          : "Not in a government register that publishes numbers (DOT FMCSA, CMS NPI)",
      ]);
    }
  }
  return `${checked} checked in government registers, ${found} number${found === 1 ? "" : "s"} found`;
}

const lineWord = (t?: string | null) => (t ? t.toLowerCase().replace("nonfixedvoip", "voip").replace("fixedvoip", "voip") : null);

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
