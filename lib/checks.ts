import "server-only";
import { resolveMx } from "node:dns/promises";
import { q, one } from "./db";
import { baseName } from "./owners";
import { chapterOf, courtParts } from "./render";

/*
 * Rules & checklists. Every lead goes through the same fixed list, in the same order, every time:
 *   Contact  — is this the right person at this company, and does the address really receive mail?
 *   Case     — is the record complete and really about this company? (its own rules for Courts, Commercial Debt, Tax Debt)
 *   Figures  — is there an exact dollar amount from the record, and do the numbers agree with each other?
 * A lead only counts as a lead with exact figures, and it can only be emailed when every required check passes.
 * The same checks run again right before each email goes out. Nothing here reads or judges your email text.
 */

export type CheckGroup = "contact" | "case" | "figures";
export interface Check {
  id: string;
  group: CheckGroup;
  label: string;
  ok: boolean;
  detail?: string;
  /** You can confirm this one yourself after looking at it. */
  confirmable?: boolean;
  /** Where the evidence is, to open and look at. */
  url?: string;
}
export interface CheckResult {
  ok: boolean;
  figures: boolean;
  checks: Check[];
  failed: string[];
  at: string;
}

export type CheckLead = Record<string, unknown> & {
  id: string;
  category: string;
  source?: string | null;
  company_name: string;
  case_name?: string | null;
  case_number?: string | null;
  court_name?: string | null;
  distress_type?: string | null;
  creditor_summary?: string | null;
  filing_date?: string | Date | null;
  debt_amount?: number | string | null;
  tax_debt?: number | string | null;
  secured_debt?: number | string | null;
  unsecured_debt?: number | string | null;
  figures_source?: string | null;
  founder_full_name?: string | null;
  founder_first_name?: string | null;
  founder_last_name?: string | null;
  direct_email?: string | null;
  email_status?: string | null;
  company_domain?: string | null;
  dba?: string | null;
  is_individual?: boolean | null;
  status?: string | null;
  cl_url?: string | null;
  raw?: unknown;
  contact_confirmed_at?: string | Date | null;
};

// ---------- Contact rules ----------

const FREE_MAIL =
  /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|proton|protonmail|comcast|att|sbcglobal|verizon|bellsouth|cox|charter|earthlink|gmx|mail|zoho)\./;
const GENERIC_WORD =
  /^(INC|LLC|LTD|CORP|CO|COMPANY|THE|AND|OF|GROUP|SERVICES?|SOLUTIONS?|PARTNERS?|ASSOCIATES?|HOLDINGS?|ENTERPRISES?|INTERNATIONAL|USA|US|AMERICA|AMERICAN|GLOBAL|CONSULTING|MANAGEMENT|SYSTEMS?|TECHNOLOG(Y|IES)|INDUSTRIES|LLP|PC|PLLC|LP|DBA|NEW|FIRST|PBC)$/;

/**
 * Only keep an email that provably belongs to this business — never a same-name person somewhere else.
 *  - on the company's own website that NEXGEN verified earlier (name + state on the page), or
 *  - with no verified website: the domain must contain the business name's first two distinctive words
 *    ("Salt Brewing" → needs "salt" AND "brewing"; "Access Carolina" ≠ foxcarolina.com).
 * University/government addresses and free mailboxes (gmail, yahoo…) can't be tied to a business, so they're refused.
 */
export function emailFitsCompany(email: string, lead: { company_name: string; dba?: string | null; company_domain?: string | null; is_individual?: boolean | null }): boolean {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!domain || /\.(edu|gov|mil)$/.test(domain) || FREE_MAIL.test(domain)) return false;
  if (lead.company_domain) return domain === lead.company_domain.toLowerCase() || domain.endsWith("." + lead.company_domain.toLowerCase());
  const label = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  const names = [lead.is_individual ? lead.dba : lead.company_name, lead.dba].filter(Boolean) as string[];
  return names.some((n) => {
    const words = distinctive(n).map((w) => w.toLowerCase());
    const need = words.slice(0, 2);
    // One distinctive word ("Seismic") is easy to find inside other names (boreholeseismic): the domain must start with it.
    if (need.length === 1) return label.startsWith(need[0]);
    return need.length > 0 && need.every((w) => label.includes(w));
  });
}

function distinctive(name: string) {
  return baseName(name)
    .split(" ")
    .map((w) => w.replace(/[^A-Z0-9]/g, ""))
    .filter((w) => w.length >= 3 && !GENERIC_WORD.test(w));
}

const ROLE_INBOX =
  /^(info|contact|office|hello|hi|admin|sales|support|team|mail|inquiries|enquiries|inquiry|service|services|accounts|accounting|billing|frontdesk|reception|owner|ceo|president|management|manager|general|gm|business|help|customerservice|orders)$/;
const NICK: Record<string, string[]> = {
  anthony: ["tony"], william: ["bill", "will", "billy"], robert: ["bob", "rob", "bobby"], richard: ["rick", "dick", "rich"], james: ["jim", "jimmy"],
  joseph: ["joe"], michael: ["mike"], thomas: ["tom"], christopher: ["chris"], daniel: ["dan", "danny"], matthew: ["matt"], nicholas: ["nick"],
  edward: ["ed", "eddie", "ted"], charles: ["chuck", "charlie"], stephen: ["steve"], steven: ["steve"], andrew: ["andy", "drew"], jonathan: ["jon"],
  timothy: ["tim"], kenneth: ["ken"], gregory: ["greg"], benjamin: ["ben"], samuel: ["sam"], alexander: ["alex"], patrick: ["pat"], ronald: ["ron"],
  donald: ["don"], douglas: ["doug"], gerald: ["jerry"], lawrence: ["larry"], raymond: ["ray"], jeffrey: ["jeff"], frederick: ["fred"],
  elizabeth: ["liz", "beth"], katherine: ["kate", "kathy", "katie"], catherine: ["cathy", "kate"], jennifer: ["jen", "jenny"], margaret: ["peggy", "maggie"],
  patricia: ["pat", "patty"], susan: ["sue"], deborah: ["deb"], rebecca: ["becky"], christine: ["chris"], kimberly: ["kim"], victoria: ["vicky"],
};
const letters = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");

/** Does the address belong to the named owner — or to the company's main inbox? */
export function emailMatchesOwner(email: string, first: string | null | undefined, last: string | null | undefined): { ok: boolean; how: string } {
  const local = email.split("@")[0].toLowerCase().replace(/\+.*$/, "");
  const flat = local.replace(/[^a-z]/g, "");
  if (ROLE_INBOX.test(flat)) return { ok: true, how: "the company's main inbox" };
  const f = letters(first?.split(/\s+/)[0]);
  const l = letters(last?.split(/\s+/).pop());
  if (!f && !l) return { ok: false, how: "no owner name to compare" };
  const firsts = [f, ...(NICK[f] ?? [])].filter((x) => x.length >= 3);
  if (l.length >= 3 && flat.includes(l)) return { ok: true, how: "has the owner's last name" };
  if (firsts.some((x) => flat.includes(x))) return { ok: true, how: "has the owner's first name" };
  if (f && l && [f[0] + l[0], f[0] + l, f + l[0], l + f[0]].includes(flat)) return { ok: true, how: "the owner's initials" };
  return { ok: false, how: "the address doesn't carry the owner's name" };
}

/**
 * Is this person the one who decides — not a salesperson or an outside agent?
 *  - owner, CEO, president, founder, principal, managing member/partner, chairman: yes
 *  - the registered agent / registered contact from a state registry: only when their own address is at the company
 *    (then they work there — small LLCs usually list the owner); an outside agent service or lawyer has no such address
 *  - vice presidents, COO/CFO, directors, managers, officers, sales: no
 */
export function decisionMaker(
  title: string | null | undefined,
  ctx: { individual?: boolean | null; ownAddressAtCompany: boolean },
): { ok: boolean; detail: string } {
  if (ctx.individual) return { ok: true, detail: "the debtor is the person themself" };
  const raw = (title ?? "").trim();
  const t = raw.replace(/\s*\(.*?\)\s*/g, " ").toLowerCase().trim();
  if (!t) return { ok: false, detail: "no title on record — can't tell if they decide" };
  const vice = /vice[\s-]*president|\bvp\b|\bsvp\b|\bevp\b/.test(t);
  const top =
    /(^|[^a-z])(owner|ceo|chief executive|founder|co-?founder|principal|managing member|managing partner|managing director|sole member|member|partner|proprietor|chairman|chairwoman|chair)([^a-z]|$)/.test(t) ||
    (/president/.test(t) && !vice);
  if (top && !(vice && !/(ceo|chief executive|owner|founder)/.test(t))) return { ok: true, detail: raw };
  if (/registered (agent|contact)|agent for service/.test(t))
    return ctx.ownAddressAtCompany
      ? { ok: true, detail: `${raw} — with their own address at the company, so they work there` }
      : { ok: false, detail: `${raw} — may be an outside agent service, not the owner` };
  return { ok: false, detail: `${raw} — not the owner, CEO or president` };
}

/** Does the company's mail server exist? Remembered for a week. */
export async function domainReceivesMail(domain: string): Promise<boolean | null> {
  const d = domain.toLowerCase();
  const hit = await one<{ ok: boolean }>(`select ok from mx_cache where domain = $1 and checked_at > now() - interval '7 days'`, [d]);
  if (hit) return hit.ok;
  try {
    const mx = await Promise.race([resolveMx(d), new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), 6000))]);
    const ok = mx.some((m) => m.exchange && m.exchange !== ".");
    await q(
      `insert into mx_cache (domain, ok, hosts, checked_at) values ($1, $2, $3, now()) on conflict (domain) do update set ok = excluded.ok, hosts = excluded.hosts, checked_at = now()`,
      [d, ok, mx.map((m) => m.exchange).join(", ").slice(0, 300)],
    );
    return ok;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "NXDOMAIN") {
      await q(`insert into mx_cache (domain, ok, checked_at) values ($1, false, now()) on conflict (domain) do update set ok = false, checked_at = now()`, [d]);
      return false;
    }
    return null; // DNS didn't answer: unknown, checked again next time
  }
}

// ---------- Case & figures rules ----------

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const isoDay = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : "");
function realDate(v: unknown) {
  const d = isoDay(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(d + "T12:00:00Z");
  return d >= "2000-01-01" && t <= Date.now() + 86_400_000;
}
const CASE_NO = /\b\d{1,2}[:\-]?\d{2}-(?:[a-z]{2,3}-)?\d{3,6}\b|\b\d{2}-\d{3,6}\b/i;

/** Is the case really this company's? Its distinctive name words must be in the case name (for a lawsuit: on the side being sued). */
function caseIsCompany(caseName: string, company: string, sued: boolean): boolean {
  let side = caseName;
  if (sued) {
    const parts = caseName.split(/\s+v(?:s)?\.?\s+/i);
    if (parts.length >= 2) side = parts.slice(1).join(" ");
  }
  const hay = baseName(side).replace(/[^A-Z0-9 ]/g, "");
  const words = distinctive(company);
  if (!words.length) return hay.includes(baseName(company).replace(/[^A-Z0-9 ]/g, ""));
  return words.slice(0, 2).every((w) => new RegExp(`\\b${w}\\b`).test(hay));
}

const GOOD_STATUS = new Set(["deliverable", "valid", "catch_all_safe", "entered"]);

/** The fixed checklist for one lead. `mx`: does the email's domain receive mail (null = couldn't tell yet). */
export function runChecks(l: CheckLead, ctx: { mx: boolean | null; blocked: string | null }): CheckResult {
  const out: Check[] = [];
  const add = (group: CheckGroup, id: string, label: string, ok: boolean, detail?: string, confirmable = false, url?: string) =>
    out.push({ id, group, label, ok, detail, ...(confirmable ? { confirmable } : {}), ...(url ? { url } : {}) });
  type Part = { ok: boolean; detail: string; url?: string } | null;
  const proof = (l.proof ?? null) as { record: Part; site: Part; person: Part } | null;
  const pending = "being checked against outside sources — a minute or two";
  const test = l.source === "test";
  const email = (l.direct_email ?? "").toLowerCase();
  const confirmed = Boolean(l.contact_confirmed_at);

  // Contact
  add("contact", "email", "Email address found", Boolean(email), email ? undefined : "no address yet");
  if (test) add("contact", "test", "Test lead — sends only to your own test address", true);
  else {
    add("contact", "tool", "Address confirmed deliverable by a checking tool", GOOD_STATUS.has(String(l.email_status ?? "")),
      l.email_status === "entered" ? "entered by you" : l.email_status ? `checker said: ${String(l.email_status).replace(/_/g, " ")}` : "not checked");
    add("contact", "company", "Address belongs to this company", Boolean(email) && (emailFitsCompany(email, l) || confirmed),
      !email ? undefined : emailFitsCompany(email, l) ? (l.company_domain ? `on ${l.company_domain}, the company's verified website` : "the domain carries the company's name") : confirmed ? "confirmed by you" : l.company_domain ? `${email.split("@")[1]} isn't the company's verified website (${l.company_domain})` : "the domain isn't the company's", Boolean(email) && !emailFitsCompany(email, l));
    add("contact", "mx", "The company's mail server accepts email", ctx.mx === true, ctx.mx === null ? "couldn't check yet — tried again shortly" : ctx.mx ? undefined : "this domain has no mail server");
    const fullName = (l.founder_full_name ?? "").trim();
    // An individual taxpayer or debtor is their own owner; for a company the "owner" must not just be the company's name again.
    const isPerson = Boolean(fullName && l.founder_last_name && (l.is_individual || baseName(l.company_name) !== baseName(fullName)));
    add("contact", "owner", "Owner is a named person, not the company", isPerson, isPerson ? fullName : "no owner name on record");
    const m = email ? emailMatchesOwner(email, l.founder_first_name, l.founder_last_name) : { ok: false, how: "" };
    add("contact", "match", "Address is the owner's (or the company's main inbox)", m.ok || confirmed, m.ok ? m.how : confirmed ? "confirmed by you" : m.how, !m.ok);
    const personal = Boolean(email) && m.ok && m.how !== "the company's main inbox" && emailFitsCompany(email, l);
    const dm = decisionMaker(l.founder_title as string | null, { individual: l.is_individual, ownAddressAtCompany: personal });
    add("contact", "decider", "Person is the decision maker (owner, CEO, president…)", dm.ok || confirmed, dm.ok ? dm.detail : confirmed ? "confirmed by you" : dm.detail, !dm.ok);
    // Proof from outside sources, not the tool that found the contact.
    if (email) {
      const site = proof?.site;
      add("contact", "site", "Website is this company's own (its name and location on the page)", Boolean(site?.ok) || confirmed,
        site ? (site.ok ? site.detail : confirmed ? `confirmed by you — ${site.detail}` : site.detail) : pending, Boolean(site) && !site!.ok, site?.url);
    }
    const person = proof?.person;
    add("contact", "works", "Person is shown to work at this company", Boolean(person?.ok) || confirmed,
      person ? (person.ok ? person.detail : confirmed ? `confirmed by you — ${person.detail}` : person.detail) : pending, Boolean(person) && !person!.ok, person?.url);
  }
  add("contact", "clear", "Not unsubscribed, bounced or blocked", !ctx.blocked, ctx.blocked ?? undefined);

  // Case — each category by its own rules
  const src = l.source ?? "courtlistener";
  const filed = realDate(l.filing_date);
  if (test) add("case", "test", "Test lead — made-up case details", true);
  else {
    const rec = proof?.record;
    const what = src === "courtlistener" ? "Case re-checked on CourtListener (exists as recorded)" : src === "sba" ? "Loan is in the SBA's own loan file" : "Still on the agency's latest published list";
    add("case", "exists", what, Boolean(rec?.ok), rec ? rec.detail : pending, false, rec?.url);
  }
  if (test) {
  } else if (l.category === "court") {
    add("case", "case_no", "Bankruptcy case number", CASE_NO.test(l.case_number ?? ""), l.case_number ?? "missing");
    const cp = courtParts(l.court_name);
    add("case", "court", "Filed in a U.S. Bankruptcy Court", /bankruptcy/i.test(l.court_name ?? ""), cp?.plain ?? l.court_name ?? "missing");
    add("case", "chapter", "Bankruptcy chapter known", /chapter\s*\d+/i.test(l.distress_type ?? ""), chapterOf(l) || "missing");
    add("case", "filed", "Filing date is real (not missing or in the future)", filed, isoDay(l.filing_date) || "missing");
    add("case", "party", "The case is this company's own", caseIsCompany(l.case_name ?? "", l.company_name, false), l.case_name ?? "");
    add("case", "record", "Linked to the court record", Boolean(l.cl_url));
  } else if (src === "courtlistener") {
    const what = l.category === "tax" ? "Federal tax lawsuit" : "Collection lawsuit";
    add("case", "case_no", `${what} case number`, CASE_NO.test(l.case_number ?? ""), l.case_number ?? "missing");
    add("case", "court", "Filed in a U.S. District Court", /district court/i.test(l.court_name ?? ""), courtParts(l.court_name)?.plain ?? l.court_name ?? "missing");
    add("case", "plaintiff", l.category === "tax" ? "Sued by the United States" : "Who sued is known",
      l.category === "tax" ? /united states|\busa\b/i.test(l.case_name ?? "") : Boolean(l.creditor_summary), l.creditor_summary ?? undefined);
    add("case", "filed", "Filing date is real (not missing or in the future)", filed, isoDay(l.filing_date) || "missing");
    add("case", "party", "This company is the one being sued", caseIsCompany(l.case_name ?? "", l.company_name, true), l.case_name ?? "");
    add("case", "record", "Linked to the court record", Boolean(l.cl_url));
  } else if (src === "sba") {
    add("case", "lender", "Lender named", Boolean(l.creditor_summary || l.court_name), l.creditor_summary ?? l.court_name ?? "missing");
    add("case", "filed", "Charge-off date is real", filed, isoDay(l.filing_date) || "missing");
    add("case", "record", "From the SBA's published loan records", Boolean(l.raw));
  } else {
    add("case", "agency", "Agency named", Boolean(l.creditor_summary || l.court_name), l.creditor_summary ?? l.court_name ?? "missing");
    add("case", "filed", l.source === "cdtfa" || l.source === "tax_fl" || l.source === "tax_ca_ftb" ? "Date on the list is real" : "Date first seen on the list is real", filed, isoDay(l.filing_date) || "missing");
    add("case", "record", "From the agency's published list", Boolean(l.raw));
  }

  // Figures — no exact figure, no lead
  const total = num(l.debt_amount);
  const tax = num(l.tax_debt);
  const sec = num(l.secured_debt);
  const unsec = num(l.unsecured_debt);
  const exact = l.category === "tax" ? tax ?? total : total;
  const exactLabel =
    l.category === "court" ? "Exact total debt from the bankruptcy schedules" : l.category === "tax" ? "Exact tax owed from the agency's record" : src === "sba" ? "Exact charged-off amount" : "Exact amount sued for";
  add("figures", "exact", exactLabel, Boolean(exact), exact ? `$${exact.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "not in the public record yet");
  const parts = (sec ?? 0) + (unsec ?? 0);
  const consistent = !exact || (exact < 1e10 && (!total || ((!parts || parts <= total * 1.01) && (!tax || l.category === "tax" || tax <= total * 1.01))));
  add("figures", "adds_up", "Figures agree with each other", consistent, consistent ? undefined : "secured + unsecured or tax is more than the total");
  if (src === "courtlistener" && !test)
    add("figures", "source", "Where the figure came from is recorded", Boolean(l.figures_source), l.figures_source ?? "no document named");

  const failed = out.filter((c) => !c.ok).map((c) => c.label);
  return { ok: failed.length === 0, figures: Boolean(exact) && consistent, checks: out, failed, at: new Date().toISOString() };
}

async function blockedReason(l: CheckLead): Promise<string | null> {
  if (l.status === "unsubscribed") return "unsubscribed";
  if (l.email_status === "bounced") return "address bounced";
  if (l.email_status === "wrong_person") return "reached the wrong person before";
  if (l.direct_email && (await one(`select 1 from suppressed_emails where email = $1`, [l.direct_email.toLowerCase()]))) return "address is blocked";
  return null;
}

/** Run the checklist for one lead and store the result on it. */
export async function verifyLead(id: string): Promise<CheckResult | null> {
  const l = await one<CheckLead>(`select * from leads where id = $1`, [id]);
  if (!l) return null;
  const domain = l.direct_email?.split("@")[1];
  const mx = l.source === "test" ? true : domain ? await domainReceivesMail(domain) : null;
  const r = runChecks(l, { mx, blocked: await blockedReason(l) });
  await q(`update leads set checks = $2, checks_ok = $3, checks_at = now() where id = $1`, [id, JSON.stringify(r), r.ok]);
  return r;
}

/** Keep every lead's checklist current: new contacts, changed details, and a daily re-run. */
export async function verifyPending(budgetMs = 15_000): Promise<string> {
  const t0 = Date.now();
  const rows = await q<{ id: string }>(
    `select id from leads where direct_email is not null
       and (checks_at is null or checks_at < updated_at or checks_at < now() - interval '1 day')
     order by (checks_at is null) desc, updated_at desc limit 40`,
  );
  let n = 0;
  for (const r of rows) {
    if (Date.now() - t0 > budgetMs) break;
    await verifyLead(r.id);
    n++;
  }
  return `${n} checked`;
}

/** Placeholders or [[ ]] brackets still in a finished email mean something didn't fill: never send that. */
export function unfilled(text: string) {
  return /\{\{|\}\}|\[\[|\]\]/.test(text);
}
