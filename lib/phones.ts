import "server-only";
import { secret } from "./config";
import { q } from "./db";
import { logRun } from "./runs";
import { baseName } from "./owners";
import { looksLikePerson } from "./extract";
import { norm, namesPerson, STATES, type GovContact } from "./proof";

/*
 * NEXGEN's contacts: the number of the person who filed for the company with a government agency, with their filed
 * position, so you can reach the owner through them. Owners stated by the record come first.
 * (Earlier rule kept below for reference — "owner" = the record states ownership; everyone else is shown by position.)
 *   US DOT FMCSA register (form MCS-150, every trucking / transport company, published daily):
 *     - sole proprietor ("INDIVIDUAL"): the filer IS the owner — their name and phone
 *     - partnership: the officers listed are the partners, i.e. the owners
 *     - corporation / LLC: the filing only says "company officer", so that officer counts only when a state business
 *       registry lists the same person as owner / member / partner (Connecticut, Oregon publish titles)
 *   CMS NPI Registry (every healthcare provider): the authorized official, only when their filed title is Owner,
 *     Member, Partner or Proprietor. Manager, CEO, President, CFO… are not owners and are never used.
 * A number is used only when the filing is for the same company in the same state. No data broker, enrichment tool,
 * web search or website is used. Twilio (carrier data) then only says whether it's a mobile or a landline.
 */

export const GOV_PHONE_SOURCES = [
  "US DOT FMCSA register",
  "CMS NPI Registry",
  "Texas TDLR licence register",
  "Washington L&I contractor register",
  "City of Orlando business tax register",
  "New Orleans occupational licence register",
  "Missouri alcohol licence register",
  "New York State DOL contractor registry",
  "NYC Department of Buildings licence register",
  "Receita Federal CNPJ register (Brazil)",
] as const;

/** A title that states the person owns the business. */
const OWNER_STATED = /\b(owner|co owner|proprietor|sole proprietor|managing member|sole member|member|general partner|partner)\b/;
export const statesOwner = (t: string) => {
  const n = ` ${norm(t)} `;
  return OWNER_STATED.test(n) && !/\b(board|registered agent|agent|organizer|incorporator|limited partner)\b/.test(n);
};
const CORPORATE = /\b(inc|incorporated|corp|corporation|llc|l l c|ltd|limited|lp|llp|pllc|pc|co|company)\b/;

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
const cap = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\s+/g, " ").trim();
const stateOf = (l: Lead) => {
  const st = (l.biz_state ?? (l.court_id ? String(l.court_id).slice(0, 2) : "") ?? "").toLowerCase();
  return STATES[st] ? st.toUpperCase() : null;
};
const lit = (s: string) => baseName(s).trim().replace(/'/g, "''");
const split = (full: string) => {
  const p = norm(full).split(" ").filter(Boolean);
  return { first: p[0] ?? "", last: p[p.length - 1] ?? "" };
};
const isPerson = (o: Owner, name: string) => {
  const { first, last } = split(name);
  return namesPerson(norm(o.name), first, last);
};

async function soda<T>(url: string, params: Record<string, string>): Promise<T[]> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { signal: AbortSignal.timeout(25_000), cache: "no-store" });
  if (!r.ok) throw new Error(`${u.hostname} ${r.status}`);
  return (await r.json()) as T[];
}

interface Owner extends GovContact {}

/** State business registries that publish each principal's title (government data portals). */
async function registryOwners(company: string, state: string): Promise<{ name: string; title: string; source: string }[]> {
  const b = lit(company);
  if (b.length < 3) return [];
  if (state === "CT") {
    const biz = await soda<{ id?: string; accountnumber?: string; name: string }>("https://data.ct.gov/resource/n7gp-d28j.json", { $where: `upper(name) like '${b}%'`, $limit: "10" });
    const hit = biz.find((x) => same(x.name, company));
    const id = hit?.id ?? hit?.accountnumber;
    if (!id) return [];
    const ps = await soda<{ firstname?: string; lastname?: string; designation?: string }>("https://data.ct.gov/resource/ka36-64k6.json", { business_id: id, $limit: "20" });
    return ps.filter((p) => p.lastname).map((p) => ({ name: cap(`${p.firstname ?? ""} ${p.lastname}`), title: cap(p.designation || "Principal"), source: "Connecticut business registry" }));
  }
  if (state === "OR") {
    const rows = await soda<{ business_name: string; associated_name_type?: string; first_name?: string; last_name?: string }>("https://data.oregon.gov/resource/tckn-sxa6.json", { $where: `upper(business_name) like '${b}%'`, $limit: "40" });
    return rows
      .filter((x) => same(x.business_name, company) && x.last_name)
      .map((x) => ({ name: cap(`${x.first_name ?? ""} ${x.last_name}`), title: cap(x.associated_name_type ?? "Officer"), source: "Oregon business registry" }));
  }
  return [];
}

/** US DOT FMCSA register: owners it states (sole proprietor, partners) and corporate officers a state registry confirms as owners. */
async function fmcsa(l: Lead, names: string[], state: string, notes: string[]): Promise<Owner[]> {
  const out: Owner[] = [];
  const corporateLead = !l.is_individual && CORPORATE.test(norm(l.company_name));
  for (const n of names) {
    const b = lit(n);
    if (b.length < 3) continue;
    const rows = await soda<Record<string, string | undefined>>("https://data.transportation.gov/resource/az4n-8mr2.json", {
      $select: "dot_number,legal_name,dba_name,business_org_desc,phone,cell_phone,company_officer_1,company_officer_2,status_code",
      $where: `phy_state = '${state}' and (upper(legal_name) like '${b}%' or upper(dba_name) like '${b}%')`,
      $limit: "25",
    });
    for (const row of rows) {
      if (row.status_code && row.status_code !== "A") continue;
      const byLegal = same(row.legal_name ?? "", n);
      const byDba = same(row.dba_name ?? "", n);
      if (!byLegal && !byDba) continue;
      const phone = digits(row.cell_phone) ?? digits(row.phone);
      const id = `USDOT ${row.dot_number}`;
      const url = `https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=${row.dot_number}`;
      const org = String(row.business_org_desc ?? "").toUpperCase();
      const officers = [row.company_officer_1, row.company_officer_2].map((x) => cap(x ?? "")).filter(Boolean);
      const base = { source: "US DOT FMCSA register", url, id, phone };
      if (org === "INDIVIDUAL") {
        // A sole proprietorship can't be a corporation: an Inc./LLC lead matching someone's trade name is a different business.
        if (corporateLead) {
          notes.push(`${id} is a sole proprietor (${cap(row.legal_name ?? "")}) using the name — not this ${l.company_name}`);
          continue;
        }
        out.push({ ...base, name: cap(row.legal_name ?? officers[0] ?? ""), title: "Sole proprietor — owner (US DOT filing)", owner: true });
      } else if (org === "PARTNERSHIP" && byLegal) {
        for (const o of officers) out.push({ ...base, name: o, title: "Partner — owner (US DOT filing)", owner: true });
      } else if (byLegal) {
        // Corporation / LLC: the filing names its officers without a title. A state registry that publishes titles
        // (CT, OR) gives the exact position; otherwise the position is "Company officer".
        const reg = officers.length ? await registryOwners(n, state).catch(() => []) : [];
        for (const o of officers) {
          const r = reg.find((p) => namesPerson(norm(p.name), split(o).first, split(o).last));
          out.push(
            r
              ? { ...base, name: o, title: `${r.title} (${r.source}); officer on US DOT filing`, owner: statesOwner(r.title) }
              : { ...base, name: o, title: "Company officer (US DOT filing)", owner: false },
          );
        }
      }
    }
    if (out.length) break;
  }
  return out;
}

/** CMS NPI Registry: the authorized official, only when the filed title states ownership. */
async function npi(names: string[], state: string, notes: string[]): Promise<Owner[]> {
  const out: Owner[] = [];
  for (const n of names) {
    const b = baseName(n).trim();
    if (b.length < 3) continue;
    const u = new URL("https://npiregistry.cms.hhs.gov/api/");
    for (const [k, v] of Object.entries({ version: "2.1", enumeration_type: "NPI-2", organization_name: `${b}*`, state, limit: "20" })) u.searchParams.set(k, v);
    const r = await fetch(u, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw new Error(`NPI Registry ${r.status}`);
    const j = (await r.json()) as { results?: { number: string; basic?: Record<string, string> }[] };
    for (const row of j.results ?? []) {
      const bsc = row.basic ?? {};
      if (!same(bsc.organization_name ?? "", n) || (bsc.status && bsc.status !== "A")) continue;
      const name = cap([bsc.authorized_official_first_name, bsc.authorized_official_last_name].filter(Boolean).join(" "));
      const t = cap(bsc.authorized_official_title_or_position ?? "Authorized official");
      if (!name) continue;
      out.push({ source: "CMS NPI Registry", url: `https://npiregistry.cms.hhs.gov/provider-view/${row.number}`, id: `NPI ${row.number}`, name, title: `${t} (CMS NPI filing)`, owner: statesOwner(t), phone: digits(bsc.authorized_official_telephone_number) });
    }
    if (out.length) break;
  }
  return out;
}


// ---------- State and city licensing registers that publish the licence holder's name and phone ----------

type Row = Record<string, string | undefined>;
interface StateSrc {
  source: string;
  state: string;
  domain: string;
  id: string;
  /** Columns holding the business name (legal name, DBA). */
  nameFields: string[];
  where?: string;
  rowOk?: (r: Row) => boolean;
  people: (r: Row) => { name: string; title: string; owner: boolean }[];
  phone: (r: Row) => string | null;
}
/** "GUERRERO MARTINEZ, CARLOS I." → "Carlos I. Guerrero Martinez" */
const flip = (s?: string) => {
  const v = String(s ?? "").trim();
  if (!v) return "";
  const parts = v.split(",");
  return cap(parts.length > 1 ? `${parts.slice(1).join(" ")} ${parts[0]}` : v);
};
const person = (s?: string) => {
  const n = flip(s);
  return n && looksLikePerson(n) ? n : null;
};

const STATE_SOURCES: StateSrc[] = [
  {
    source: "Texas TDLR licence register",
    state: "TX",
    domain: "data.texas.gov",
    id: "7358-krk7",
    nameFields: ["business_name"],
    rowOk: (r) => !r.business_city_state_zip || / TX /.test(` ${r.business_city_state_zip} `),
    people: (r) => {
      const p = person(r.owner_name);
      return p ? [{ name: p, title: `Owner (Texas TDLR ${cap(r.license_type ?? "licence")} licence)`, owner: true }] : [];
    },
    phone: (r) => digits(r.owner_telephone) ?? digits(r.business_telephone),
  },
  {
    source: "Washington L&I contractor register",
    state: "WA",
    domain: "data.wa.gov",
    id: "m8qx-ubtq",
    nameFields: ["businessname"],
    where: "statuscode = 'A'",
    people: (r) => {
      const p = person(r.primaryprincipalname);
      const sole = /sole proprietor/i.test(r.businesstypecodedesc ?? "");
      return p ? [{ name: p, title: sole ? "Sole proprietor — owner (WA L&I contractor licence)" : `Primary principal (WA L&I contractor licence, ${r.businesstypecodedesc ?? "business"})`, owner: sole }] : [];
    },
    phone: (r) => digits(r.phonenumber),
  },
  {
    source: "City of Orlando business tax register",
    state: "FL",
    domain: "data.cityoforlando.net",
    id: "7388-4re5",
    nameFields: ["business_name"],
    people: (r) => {
      const p = person(r.business_owner_name);
      return p ? [{ name: p, title: "Business owner (City of Orlando business tax receipt)", owner: true }] : [];
    },
    phone: (r) => digits(r.phone),
  },
  {
    source: "New Orleans occupational licence register",
    state: "LA",
    domain: "data.nola.gov",
    id: "hjcd-grvu",
    nameFields: ["businessname", "ownername"],
    people: (r) => {
      const p = person(r.ownername);
      return p ? [{ name: p, title: "Owner (New Orleans occupational licence)", owner: true }] : [];
    },
    phone: (r) => digits(r.phonenumber),
  },
  ...["ezr3-ufzz", "hbmv-rqk9"].map(
    (id): StateSrc => ({
      source: "Missouri alcohol licence register",
      state: "MO",
      domain: "data.mo.gov",
      id,
      nameFields: ["licensee_name", "dba_name"],
      people: (r) => {
        const p = person(`${r.first_name ?? ""} ${r.last_name ?? ""}`);
        return p ? [{ name: p, title: "Licensee contact (Missouri alcohol licence)", owner: false }] : [];
      },
      phone: (r) => digits(r.business_phone) ?? digits(r.manager_phone),
    }),
  ),
  {
    source: "New York State DOL contractor registry",
    state: "NY",
    domain: "data.ny.gov",
    id: "i4jv-zkey",
    nameFields: ["business_name"],
    where: "business_officers is not null",
    people: (r) =>
      String(r.business_officers ?? "")
        .split(/;|,|\band\b|\//i)
        .map((x) => person(x))
        .filter(Boolean)
        .map((p) => ({ name: p!, title: "Business officer (NYS Dept. of Labor contractor registry)", owner: false })),
    phone: (r) => digits(r.phone),
  },
  {
    source: "NYC Department of Buildings licence register",
    state: "NY",
    domain: "data.cityofnewyork.us",
    id: "t8hj-ruu2",
    nameFields: ["business_name"],
    people: (r) => {
      const p = person(`${r.first_name ?? ""} ${r.last_name ?? ""}`);
      return p ? [{ name: p, title: `Licensee — ${cap(r.license_type ?? "licence")} (NYC Dept. of Buildings)`, owner: false }] : [];
    },
    phone: (r) => digits(r.business_phone_number),
  },
];

async function stateRegisters(names: string[], state: string): Promise<Owner[]> {
  const out: Owner[] = [];
  for (const src of STATE_SOURCES.filter((s) => s.state === state)) {
    for (const n of names) {
      const b = lit(n);
      if (b.length < 3) continue;
      const like = src.nameFields.map((f) => `upper(${f}) like '${b}%'`).join(" or ");
      const rows = await soda<Row>(`https://${src.domain}/resource/${src.id}.json`, {
        $where: `(${like})${src.where ? ` and ${src.where}` : ""}`,
        $limit: "25",
      }).catch(() => [] as Row[]);
      for (const r of rows) {
        if (!src.nameFields.some((f) => same(r[f] ?? "", n))) continue;
        if (src.rowOk && !src.rowOk(r)) continue;
        const phone = src.phone(r);
        for (const p of src.people(r))
          out.push({ source: src.source, url: `https://${src.domain}/d/${src.id}`, id: `${src.domain}/${src.id}`, name: p.name, title: p.title, owner: p.owner, phone });
      }
      if (out.length) break;
    }
  }
  return out;
}

async function checkOne(l: Lead): Promise<boolean> {
  const state = stateOf(l);
  const names = [...new Set([l.is_individual ? l.dba : l.company_name, l.dba].filter(Boolean) as string[])];
  if (!state || !names.length) {
    await q(`update leads set gov_phone_checked_at = now(), phone_note = 'No state on record to search the government registers' where id = $1`, [l.id]);
    return false;
  }
  const notes: string[] = [];
  const owners = [...(await fmcsa(l, names, state, notes)), ...(await npi(names, state, notes)), ...(await stateRegisters(names, state))];
  // An individual debtor: the filing must be theirs.
  const fit = l.is_individual && l.founder_full_name ? owners.filter((o) => isPerson(o, l.founder_full_name!)) : owners;
  // A stated owner first, then the first officer / authorized official who filed.
  const pick = fit.find((o) => o.phone && o.owner) ?? fit.find((o) => o.phone);
  if (!pick) {
    const note = owners.length
      ? `On a government filing (${owners[0].id}: ${owners[0].name}, ${owners[0].title}) but no phone filed`
      : notes.length
        ? [...new Set(notes)].slice(0, 2).join("; ")
        : "Not in a government register that publishes a phone (US DOT, CMS NPI, state licence registers)";
    await q(`update leads set gov_phone_checked_at = now(), gov_contact = $2, phone_note = $3 where id = $1`, [l.id, owners[0] ? JSON.stringify({ ...owners[0], phone: null }) : null, note]);
    return false;
  }
  const { first, last } = split(pick.name);
  const prev = l.founder_full_name && !isPerson(pick, l.founder_full_name) ? `previous contact ${l.founder_full_name} replaced by the person on the government filing (their email set aside)` : null;
  const contact: GovContact = { source: pick.source, url: pick.url, name: pick.name, title: pick.title, phone: pick.phone, owner: pick.owner, id: pick.id };
  await q(
    `update leads set gov_contact = $2, gov_phone_checked_at = now(),
       direct_mobile = $3, phone_source = $4, phone_owner_match = $11, phone_line_type = null, phone_checked_at = null,
       phone_note = $5,
       -- The email belonged to the previous contact: never send to it under the new person's name.
       direct_email = case when $10::text is null then direct_email else null end,
       email_status = case when $10::text is null then email_status else null end,
       founder_full_name = $6, founder_first_name = $7, founder_last_name = $8, founder_title = $9, founder_source = $4,
       owner_lookup_note = case when $10::text is null then owner_lookup_note else concat_ws(' · ', owner_lookup_note, $10::text) end,
       checks_at = null, updated_at = now()
     where id = $1`,
    [l.id, JSON.stringify(contact), pick.phone, pick.source, `Number as filed with the ${pick.source} (${pick.id}) by ${pick.name}, ${pick.title}`,
     pick.name, cap(first), cap(last), pick.title, prev, pick.owner ? "CONFIRMED" : "OFFICIAL"],
  );
  await logRun("enrich", true, `${l.company_name}: ${pick.name} (${pick.title}) and number from the ${pick.source} (${pick.id})`, { lead_id: l.id });
  return true;
}

/** One step: cross-check a batch of companies against the government registers (every scanned company, not only those with an email). */
export async function govPhones(budgetMs = 12_000, onlyId?: string): Promise<string> {
  const t0 = Date.now();
  const rows = await q<Lead>(
    `select id, company_name, dba, is_individual, biz_state, court_id, founder_full_name, founder_first_name, founder_last_name from leads
      where ${onlyId ? "id = $1" : `coalesce(source,'') not in ('test', 'courtlistener') and category in ('tax', 'debt') and direct_mobile is null and status <> 'unsubscribed'
        and (gov_phone_checked_at is null or gov_phone_checked_at < now() - interval '30 days')`}
      order by (coalesce(debt_amount, 0) > 0 or coalesce(tax_debt, 0) > 0) desc, gov_phone_checked_at asc nulls first, created_at desc limit 24`,
    onlyId ? [onlyId] : [],
  );
  let checked = 0;
  let found = 0;
  for (let i = 0; i < rows.length; i += 3) {
    if (Date.now() - t0 > budgetMs) break;
    const res = await Promise.allSettled(rows.slice(i, i + 3).map(checkOne));
    const err = res.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    checked += res.filter((r) => r.status === "fulfilled").length;
    found += res.filter((r) => r.status === "fulfilled" && r.value).length;
    if (err) {
      await logRun("enrich", false, `Government registers didn't answer: ${(err.reason as Error)?.message ?? err.reason}`);
      break;
    }
  }
  return `${checked} companies checked in government registers, ${found} number${found === 1 ? "" : "s"} found`;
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
