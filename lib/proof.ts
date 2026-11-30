import "server-only";
import { q } from "./db";
import { baseName } from "./owners";
import { serper } from "./sources";
import { docketInfo } from "./courtlistener";
import { getSetting, secret } from "./config";

/*
 * Proof, not guesses. For every lead with a contact, three things are checked against an outside source and the
 * evidence is stored with the lead so you can see it:
 *   record — the company and its figure really exist in the public record it came from (re-checked at the source)
 *   site   — the website the email is on is this company's own (its name on the page, and its city/state when known)
 *   person — the person is shown to work at this company by an official record, the company's own website, or their
 *            own LinkedIn profile — never only by a web-search snippet or an email-pattern guess
 * Each result is re-done when the name, website, email or case changes, and every 30 days.
 */

export interface ProofPart {
  ok: boolean;
  detail: string;
  url?: string;
}
export interface Proof {
  key: string;
  at: string;
  record: ProofPart;
  site: ProofPart | null; // null: no website involved (e.g. no email yet)
  person: ProofPart;
  /** The person is shown by an outside source to be the OWNER (owner, CEO, president, founder, managing member). */
  owner?: ProofPart;
  /** Something couldn't be checked yet (Google paused, CourtListener busy, list not re-read): tried again shortly. */
  retry?: boolean;
}

type L = Record<string, unknown> & {
  id: string;
  source?: string | null;
  category: string;
  company_name: string;
  dba?: string | null;
  company_domain?: string | null;
  direct_email?: string | null;
  email_status?: string | null;
  founder_full_name?: string | null;
  founder_first_name?: string | null;
  founder_last_name?: string | null;
  founder_title?: string | null;
  founder_source?: string | null;
  contact_source?: string | null;
  linkedin_url?: string | null;
  is_individual?: boolean | null;
  biz_state?: string | null;
  biz_city?: string | null;
  biz_address?: string | null;
  court_id?: string | null;
  case_number?: string | null;
  case_name?: string | null;
  cl_url?: string | null;
  raw?: Record<string, unknown> | null;
  figures_source?: string | null;
  source_seen_at?: string | Date | null;
  gov_contact?: unknown;
};

export function proofKey(l: L) {
  return [l.founder_full_name, l.company_domain, l.direct_email, l.case_number, l.source].map((x) => String(x ?? "").toLowerCase()).join("|");
}

// ---------- text helpers ----------

const STOP = new Set(["and", "the", "of", "a", "an"]);
const GENERIC = new Set([
  "inc", "llc", "ltd", "corp", "co", "company", "group", "services", "service", "solutions", "solution", "partners", "associates",
  "holdings", "enterprises", "international", "usa", "us", "america", "american", "global", "consulting", "management", "systems",
  "technologies", "technology", "industries", "pbc", "new",
]);
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/&amp;|&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** "Jones & Sons Plumbing and Air" → "jones and sons"; "Factory Os" → "factory os"; "Amplifai Solutions" → "amplifai solutions". */
export function namePhrase(company: string) {
  const toks = norm(baseName(company)).split(" ").filter(Boolean);
  const out: string[] = [];
  let real = 0;
  for (const t of toks) {
    out.push(t);
    if (!STOP.has(t)) real++;
    if (real >= 2) break;
  }
  while (out.length && STOP.has(out[out.length - 1])) out.pop();
  return out.join(" ");
}
function firstDistinctive(company: string) {
  return norm(baseName(company))
    .split(" ")
    .find((t) => t.length >= 4 && !STOP.has(t) && !GENERIC.has(t)) ?? null;
}
const has = (text: string, phrase: string) => Boolean(phrase) && ` ${text} `.includes(` ${phrase} `);

export const STATES: Record<string, string> = {
  al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut", de: "delaware",
  dc: "district of columbia", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa",
  ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland", ma: "massachusetts", mi: "michigan", mn: "minnesota",
  ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada", nh: "new hampshire", nj: "new jersey",
  nm: "new mexico", ny: "new york", nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon",
  pa: "pennsylvania", ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah",
  vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming",
};

const NICK: Record<string, string[]> = {
  anthony: ["tony"], william: ["bill", "will"], robert: ["bob", "rob"], richard: ["rick", "rich"], james: ["jim", "jimmy"],
  joseph: ["joe"], michael: ["mike"], thomas: ["tom"], christopher: ["chris"], daniel: ["dan"], matthew: ["matt"], nicholas: ["nick"],
  edward: ["ed", "ted"], charles: ["chuck", "charlie"], stephen: ["steve"], steven: ["steve"], andrew: ["andy", "drew"],
  jonathan: ["jon"], timothy: ["tim"], kenneth: ["ken"], gregory: ["greg"], benjamin: ["ben"], samuel: ["sam"], alexander: ["alex"],
  patrick: ["pat"], ronald: ["ron"], donald: ["don"], douglas: ["doug"], jeffrey: ["jeff"], katherine: ["kate", "kathy"],
  jennifer: ["jen", "jenny"], patricia: ["pat", "patty"], susan: ["sue"], kimberly: ["kim"], josh: ["joshua"], joshua: ["josh"],
  mike: ["michael"], tim: ["timothy"], jenny: ["jennifer"], patty: ["patricia"], matt: ["matthew"], ron: ["ronald"], chris: ["christopher"],
};

/** Does the text name this person? First name (or a nickname) followed closely by the last name, or "Last, First". */
export function namesPerson(text: string, first?: string | null, last?: string | null) {
  const f = norm(first ?? "").split(" ")[0];
  const l = norm(last ?? "").split(" ").pop();
  if (!f || !l || l.length < 2) return false;
  const firsts = [f, ...(NICK[f] ?? [])];
  const t = ` ${text} `;
  return firsts.some((x) => new RegExp(` ${x} (?:[a-z] )?(?:[a-z]+ )?${l} `).test(t) || t.includes(` ${l} ${x} `));
}

// ---------- fetching the company's site ----------

interface Page {
  url: string;
  host: string;
  text: string;
  links: string[];
}
async function page(url: string): Promise<Page | null> {
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(9_000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; nexgen-proof)", Accept: "text/html" },
      cache: "no-store",
    });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") ?? "")) return null;
    const html = (await r.text()).slice(0, 1_500_000);
    const host = new URL(r.url).hostname.replace(/^www\./, "").toLowerCase();
    const links = [...html.matchAll(/href=["']([^"'#]+)["']/gi)].map((m) => m[1]);
    const text = norm(
      html
        .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " "),
    );
    return { url: r.url, host, text, links };
  } catch {
    return null;
  }
}

const SUBPAGES = ["about", "about-us", "our-team", "team", "leadership", "contact", "contact-us", "our-story", "meet-the-team", "staff"];
const SUBPAGE_HINT = /(about|team|leadership|staff|founder|owner|meet|story|who-we-are|contact|management|people)/i;

async function sitePages(domain: string): Promise<Page[]> {
  const home = (await page(`https://${domain}`)) ?? (await page(`https://www.${domain}`)) ?? (await page(`http://${domain}`));
  if (!home) return [];
  const base = `https://${home.host === domain ? domain : home.host}`;
  const found = new Set<string>();
  for (const href of home.links) {
    try {
      const u = new URL(href, home.url);
      if (u.hostname.replace(/^www\./, "") !== home.host) continue;
      if (SUBPAGE_HINT.test(u.pathname)) found.add(u.origin + u.pathname);
    } catch {}
  }
  for (const s of SUBPAGES) found.add(`${base}/${s}`);
  const list = [...found].slice(0, 10);
  const pages = await Promise.all(list.map((u) => page(u)));
  return [home, ...(pages.filter(Boolean) as Page[]).filter((p) => p.host === home.host)];
}

function locationOf(l: L): { city: string | null; state: string | null } {
  const st = (l.biz_state ?? (l.court_id ? String(l.court_id).slice(0, 2) : "") ?? "").toLowerCase();
  return { city: l.biz_city ? norm(String(l.biz_city)) : null, state: STATES[st] ? st : null };
}
function mentionsPlace(text: string, city: string | null, state: string | null) {
  if (city && city.length >= 4 && has(text, city)) return true;
  if (state && (has(text, STATES[state]) || new RegExp(` ${state} \\d{5} `).test(` ${text} `))) return true;
  return false;
}

async function siteProof(l: L, pages: Page[]): Promise<ProofPart> {
  const domain = String(l.company_domain ?? "").toLowerCase();
  if (!pages.length) return { ok: false, detail: `${domain} didn't load, so it can't be shown to be this company's site` };
  const home = pages[0];
  if (home.host !== domain && !home.host.endsWith("." + domain) && !domain.endsWith("." + home.host))
    return { ok: false, detail: `${domain} sends visitors to ${home.host} — a different site`, url: home.url };
  const all = pages.map((p) => p.text).join(" ");
  const names = [l.is_individual ? l.dba : l.company_name, l.dba].filter(Boolean) as string[];
  const label = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  let named: string | null = null;
  for (const n of names) {
    const phrase = namePhrase(n);
    if (phrase.includes(" ") && has(all, phrase)) {
      named = `the page names "${phrase}"`;
      break;
    }
    const d = firstDistinctive(n);
    // A single distinctive word counts only when the site's own address starts with it (rysonroofing.com → "ryson").
    if (d && label.startsWith(d) && has(all, d)) {
      named = `the site's name and page carry "${d}"`;
      break;
    }
  }
  if (!named) return { ok: false, detail: `${domain} never names ${names[0]} — it may be another business`, url: home.url };
  const { city, state } = locationOf(l);
  if (city || state) {
    if (!mentionsPlace(all, city, state))
      return { ok: false, detail: `${domain} names the company but not its location (${[l.biz_city, state?.toUpperCase()].filter(Boolean).join(", ")}) — could be a same-name business elsewhere`, url: home.url };
    return { ok: true, detail: `${domain}: ${named}, and its location (${[l.biz_city, state?.toUpperCase()].filter(Boolean).join(", ")})`, url: home.url };
  }
  return { ok: true, detail: `${domain}: ${named}`, url: home.url };
}

// ---------- the person ----------

const OFFICIAL = /business registry|state tax list|CDTFA list|OpenCorporates|FTB|FMCSA|NPI Registry/i;

/** A government filing the company made itself that names this person (lib/phones.ts). */
export interface GovContact {
  source: string;
  url: string;
  name: string;
  title: string;
  phone: string | null;
  owner: boolean;
  id: string;
}
function govFor(l: L): GovContact | null {
  const g = (l.gov_contact ?? null) as GovContact | null;
  return g && namesPerson(norm(g.name), l.founder_first_name, l.founder_last_name) ? g : null;
}

async function linkedInProof(l: L): Promise<ProofPart | null> {
  const name = `${l.founder_first_name ?? ""} ${l.founder_last_name ?? ""}`.trim();
  const company = (l.is_individual ? l.dba : l.company_name) ?? l.company_name;
  const phrase = namePhrase(company);
  const d = firstDistinctive(company);
  if (!name || !phrase) return null;
  const r = await serper(`"${name}" "${phrase}" site:linkedin.com/in`);
  for (const o of r?.organic ?? []) {
    if (!/linkedin\.com\/in\//i.test(o.link)) continue;
    const title = norm(o.title.replace(/\|\s*linkedin.*$/i, ""));
    const snip = norm(o.snippet ?? "");
    if (!namesPerson(title, l.founder_first_name, l.founder_last_name)) continue;
    // Their own profile headline (or "Experience: …") has to carry the company's name.
    if (has(title, phrase) || (d && has(title, d) && phrase.split(" ").every((w) => has(`${title} ${snip}`, w))) || new RegExp(`experience ${phrase}`).test(snip))
      return { ok: true, detail: `their own LinkedIn profile: ${o.title.replace(/\s*\|\s*LinkedIn.*$/i, "")}`, url: o.link };
  }
  return null;
}

async function personProof(l: L, site: ProofPart | null, pages: Page[]): Promise<ProofPart & { retry?: boolean }> {
  const name = (l.founder_full_name ?? "").trim();
  if (!name || !l.founder_last_name) return { ok: false, detail: "no person on record" };
  const title = String(l.founder_title ?? "");
  const src = String(l.founder_source ?? "");
  const agent = /registered (agent|contact)/i.test(title);
  if (l.is_individual) return { ok: true, detail: `the record itself names ${name} as the debtor` };
  const gov = govFor(l);
  if (gov) return { ok: true, detail: `the company's own filing with the ${gov.source} names ${gov.name} (${gov.title})`, url: gov.url };
  // An official record ties the person to this exact company.
  if (OFFICIAL.test(src) && !agent) return { ok: true, detail: `named as ${title.replace(/\s*\(.*\)/, "") || "officer"} in the ${src}` };
  // A lawsuit that names them as a party (usually the personal guarantor).
  const parties = Array.isArray(l.raw?.party) ? (l.raw!.party as string[]) : [];
  if (parties.some((p) => namesPerson(norm(p), l.founder_first_name, l.founder_last_name)))
    return { ok: true, detail: `named as a party in the lawsuit itself (usually the owner who guaranteed the debt)`, url: l.cl_url ?? undefined };
  // The company's own website names them.
  if (site?.ok) {
    const p = pages.find((x) => namesPerson(x.text, l.founder_first_name, l.founder_last_name));
    if (p) return { ok: true, detail: `named on the company's own website (${p.url.replace(/^https?:\/\//, "")})`, url: p.url };
  }
  // Their own LinkedIn profile says they work there.
  if (l.linkedin_url && /bettercontact/i.test(src) && site?.ok)
    return { ok: true, detail: `their LinkedIn profile lists this company (found by BetterContact on ${l.company_domain})`, url: l.linkedin_url };
  const paused = await getSetting<string>("serper_paused_until");
  const canSearch = Boolean(await secret("SERPER_API_KEY")) && !(paused && Date.parse(paused) > Date.now());
  const li = canSearch ? await linkedInProof(l).catch(() => null) : null;
  if (li) return li;
  // An address published on the company's own (proven) site, in a mailbox that really exists.
  if (/hunter\.io domain search/i.test(src) && site?.ok && /^(valid|deliverable)$/.test(String(l.email_status ?? "")))
    return { ok: true, detail: `their own address on ${l.company_domain} is published and the mailbox exists (Hunter.io)` };
  const later = canSearch ? "" : " (their LinkedIn is checked once Google searches resume)";
  if (agent && OFFICIAL.test(src))
    return { ok: false, detail: `only the registered agent in the ${src} — not shown anywhere to work at the company${later}`, ...(canSearch ? {} : { retry: true }) };
  return {
    ok: false,
    detail: (/web search/i.test(src)
      ? `found only in a Google snippet — not on the company's site, an official record, or their own LinkedIn`
      : `not shown to work at ${l.company_name} by any record, the company's site, or LinkedIn`) + later,
    ...(canSearch ? {} : { retry: true }),
  };
}

// ---------- the owner ----------

/** Titles that mean the person owns or runs the company. "Vice president", "assistant to the president" etc. don't count. */
const OWNER_WORDS = /(?<!vice |assistant |assistant to the |executive assistant to the |senior vice |associate )\b(owner|co owner|founder|co founder|ceo|chief executive|president|managing member|managing partner|proprietor|principal owner|sole member)\b/;
export const isOwnerTitle = (t: string) => OWNER_WORDS.test(` ${norm(t)} `) && !/registered (agent|contact)/i.test(t);

/** Does the page put an owner title right next to this person's name ("Sean Minter, CEO of …", "Founder & CEO Sean Minter")? */
function ownerOnPage(text: string, first?: string | null, last?: string | null): string | null {
  const f = norm(first ?? "").split(" ")[0];
  const l = norm(last ?? "").split(" ").pop();
  if (!f || !l) return null;
  const firsts = [f, ...(NICK[f] ?? [])];
  const toks = text.split(" ");
  for (let i = 0; i < toks.length; i++) {
    if (!firsts.includes(toks[i])) continue;
    // first [middle-initial/middle-name] last
    const j = toks[i + 1] === l ? i + 1 : toks[i + 2] === l ? i + 2 : -1;
    if (j < 0) continue;
    const before = toks.slice(Math.max(0, i - 4), i).join(" ");
    const after = toks.slice(j + 1, j + 7).join(" ");
    const m = OWNER_WORDS.exec(` ${before} `) ?? OWNER_WORDS.exec(` ${after} `);
    if (m) return m[1];
  }
  return null;
}

async function ownerProof(l: L, site: ProofPart | null, pages: Page[], canSearch: boolean): Promise<ProofPart & { retry?: boolean }> {
  const name = (l.founder_full_name ?? "").trim();
  if (!name || !l.founder_last_name) return { ok: false, detail: "no person on record" };
  const title = String(l.founder_title ?? "");
  const src = String(l.founder_source ?? "");
  if (l.is_individual) return { ok: true, detail: `the record names ${name} personally as the one who owes — it's their own business` };
  const gov = govFor(l);
  if (gov?.owner) return { ok: true, detail: `the company's own filing with the ${gov.source} lists ${gov.name} as ${gov.title}`, url: gov.url };
  // An official record lists them with an owner's title.
  if (OFFICIAL.test(src) && isOwnerTitle(title)) return { ok: true, detail: `the ${src} lists ${name} as ${title.replace(/\s*\(.*\)/, "")}` };
  // The company's own (proven) website puts an owner title beside their name.
  if (site?.ok)
    for (const p of pages) {
      const t = ownerOnPage(p.text, l.founder_first_name, l.founder_last_name);
      if (t) return { ok: true, detail: `the company's own website calls ${name} its ${t} (${p.url.replace(/^https?:\/\//, "")})`, url: p.url };
    }
  // Their own LinkedIn headline: owner title + this company.
  if (canSearch) {
    const company = (l.is_individual ? l.dba : l.company_name) ?? l.company_name;
    const phrase = namePhrase(company);
    const r = phrase ? await serper(`"${name}" "${phrase}" site:linkedin.com/in`).catch(() => null) : null;
    for (const o of r?.organic ?? []) {
      if (!/linkedin\.com\/in\//i.test(o.link)) continue;
      const head = norm(o.title.replace(/\|\s*linkedin.*$/i, ""));
      if (namesPerson(head, l.founder_first_name, l.founder_last_name) && has(head, phrase) && OWNER_WORDS.test(` ${head} `))
        return { ok: true, detail: `their own LinkedIn headline: ${o.title.replace(/\s*\|\s*LinkedIn.*$/i, "")}`, url: o.link };
    }
  }
  const why = /registered (agent|contact)/i.test(title)
    ? `${name} is only the registered ${/agent/i.test(title) ? "agent" : "contact"} — no record, company page or LinkedIn shows they own it`
    : title && !isOwnerTitle(title)
      ? `${name} is "${title}" — not the owner`
      : `${name}'s title "${title || "owner"}" comes only from ${src || "an unchecked source"} — no record, company page or LinkedIn confirms they own it`;
  return { ok: false, detail: why + (canSearch ? "" : " (LinkedIn is checked once Google searches resume)"), ...(canSearch ? {} : { retry: true }) };
}

// ---------- the record ----------

async function recordProof(l: L): Promise<ProofPart> {
  const src = l.source ?? "courtlistener";
  if (src === "courtlistener") {
    const id = Number(l.raw?.docket_id ?? /docket\/(\d+)/.exec(String(l.cl_url ?? ""))?.[1]);
    if (!id) return { ok: false, detail: "no court docket linked" };
    try {
      const d = await docketInfo(id);
      if (!d) return { ok: false, detail: "the docket isn't on CourtListener any more", url: l.cl_url ?? undefined };
      const digits = (s: string) => s.replace(/[^0-9]/g, "");
      const numOk = digits(String(d.docket_number ?? "")).endsWith(digits(String(l.case_number ?? "")).slice(-5));
      const courtOk = !l.court_id || d.court_id === l.court_id;
      const phrase = namePhrase(l.company_name);
      const nameOk = has(norm(String(d.case_name ?? "")), phrase) || has(norm(String(d.case_name ?? "")), firstDistinctive(l.company_name) ?? "~");
      if (numOk && courtOk && nameOk)
        return { ok: true, detail: `CourtListener docket ${d.docket_number} (${String(d.court_id).toUpperCase()}): "${d.case_name}"`, url: l.cl_url ?? undefined };
      return { ok: false, detail: `docket says ${d.docket_number} / ${d.court_id} / "${d.case_name}" — doesn't match the lead`, url: l.cl_url ?? undefined };
    } catch (e) {
      return { ok: false, detail: `couldn't reach CourtListener just now — checked again in a few minutes`, retry: true } as ProofPart;
    }
  }
  if (src === "sba") {
    const r = l.raw ?? {};
    const ok = Boolean(r.bank && r.approvalDate && l.biz_address);
    return ok
      ? { ok: true, detail: `SBA 7(a) loan file: ${r.bank}, approved ${r.approvalDate}; borrower at ${l.biz_address}`, url: l.cl_url ?? undefined }
      : { ok: false, detail: "the SBA loan record is incomplete (no bank, approval date or borrower address)" };
  }
  // Published state / CDTFA tax lists: the company must still be on the latest read of the list.
  const seen = l.source_seen_at ? new Date(l.source_seen_at as string) : null;
  if (!seen) return { ok: false, detail: "waiting for the next read of the agency's list to confirm it's still on it", url: l.cl_url ?? undefined, retry: true } as ProofPart;
  const days = (Date.now() - seen.getTime()) / 86_400_000;
  if (days > 4) return { ok: false, detail: `not on the agency's list since ${seen.toISOString().slice(0, 10)} — it may have paid`, url: l.cl_url ?? undefined };
  return { ok: true, detail: `on ${l.figures_source ?? "the agency's published list"}, read ${seen.toISOString().slice(0, 10)}${l.biz_address ? `; listed at ${l.biz_address}` : ""}`, url: l.cl_url ?? undefined };
}

// ---------- run ----------

export async function proveLead(l: L): Promise<Proof> {
  const record = await recordProof(l);
  let site: ProofPart | null = null;
  let pages: Page[] = [];
  const emailDomain = l.direct_email?.split("@")[1]?.toLowerCase();
  if (l.company_domain || emailDomain) {
    const domain = String(l.company_domain ?? emailDomain);
    pages = await sitePages(domain);
    site = await siteProof({ ...l, company_domain: domain }, pages);
  }
  const { retry: personRetry, ...person } = await personProof(l, site, pages);
  const paused = await getSetting<string>("serper_paused_until");
  const canSearch = Boolean(await secret("SERPER_API_KEY")) && !(paused && Date.parse(paused) > Date.now());
  const { retry: ownerRetry, ...owner } = person.ok
    ? await ownerProof(l, site, pages, canSearch)
    : { ok: false, detail: "not proven to work at the company, so not proven to own it" };
  const recordRetry = Boolean((record as ProofPart & { retry?: boolean }).retry);
  delete (record as ProofPart & { retry?: boolean }).retry;
  return { key: proofKey(l), at: new Date().toISOString(), record, site, person, owner, ...(personRetry || recordRetry || ownerRetry ? { retry: true } : {}) };
}

/** Prove the leads that have a contact and no current proof. Re-done on any change and every 30 days. */
export async function provePending(budgetMs = 20_000): Promise<string> {
  const t0 = Date.now();
  const rows = await q<L & { proof: Proof | null; proof_at: string | null }>(
    `select * from leads where direct_email is not null and coalesce(source,'') <> 'test'
       and (proof is null or proof->'owner' is null or proof_at < now() - interval '30 days' or (proof->>'retry' = 'true' and proof_at < now() - interval '15 minutes') or ((proof->'record'->>'ok')::boolean is not true and proof_at < now() - interval '6 hours'))
     order by (proof is null or proof->'owner' is null) desc, auto_email_sent desc, proof_at asc nulls first limit 12`,
  );
  const changed = await q<L & { proof: Proof | null }>(`select * from leads where direct_email is not null and proof is not null limit 400`);
  const stale = changed.filter((r) => r.proof?.key !== proofKey(r));
  let n = 0;
  const done = new Set<string>();
  for (const r of [...rows.filter((x) => !x.proof), ...stale, ...rows.filter((x) => x.proof)]) {
    if (Date.now() - t0 > budgetMs) break;
    if (done.has(r.id)) continue;
    done.add(r.id);
    const p = await proveLead(r);
    await q(`update leads set proof = $2, proof_at = now(), checks_at = null where id = $1`, [r.id, JSON.stringify(p)]);
    n++;
  }
  return `${n} proven`;
}
