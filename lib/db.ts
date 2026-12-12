import "server-only";
import pg from "pg";
import path from "node:path";

// One query interface over node-postgres (Supabase in production) and PGlite (local development).
export type Row = Record<string, unknown>;
export interface Q {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
interface Db extends Q {
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
}

export const SCHEMA = "nexgen";

pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v);

function pgDb(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 6,
    idleTimeoutMillis: 10_000,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false },
  });
  pool.on("error", (e) => console.error("pg pool error", e.message));
  const withClient = async <T>(fn: (c: pg.PoolClient) => Promise<T>) => {
    const c = await pool.connect();
    try {
      await c.query(`set search_path to ${SCHEMA}, public`);
      return await fn(c);
    } finally {
      c.release();
    }
  };
  return {
    query: (sql, params) => withClient((c) => c.query(sql, params as unknown[]) as never),
    exec: (sql) => withClient(async (c) => void (await c.query(sql))),
    tx: (fn) =>
      withClient(async (c) => {
        await c.query("begin");
        try {
          const out = await fn({ query: (s, p) => c.query(s, p as unknown[]) as never });
          await c.query("commit");
          return out;
        } catch (e) {
          await c.query("rollback").catch(() => {});
          throw e;
        }
      }),
  };
}

async function pgliteDb(dir: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir);
  await lite.exec(`create schema if not exists ${SCHEMA}; set search_path to ${SCHEMA}, public;`);
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  return {
    query: (sql, params) => serial(() => lite.query(sql, params as unknown[]) as never),
    exec: (sql) => serial(async () => void (await lite.exec(sql))),
    tx: (fn) => serial(() => lite.transaction((t) => fn({ query: (s, p) => t.query(s, p as unknown[]) as never }))),
  };
}

// Every uniqueness rule that prevents a duplicate lead or a duplicate email lives here, in the database.
const MIGRATION = `
create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  external_case_id text not null unique,
  category text not null,
  case_name text not null,
  case_number text,
  court_id text,
  court_name text,
  company_name text not null,
  distress_type text,
  debt_amount_text text,
  debt_amount numeric,
  creditor_summary text,
  filing_date date,
  insolvency_stage text,
  founder_full_name text,
  founder_first_name text,
  founder_last_name text,
  founder_title text,
  founder_source text,
  company_domain text,
  bc_job_id text,
  direct_email text unique,
  email_status text,
  direct_mobile text,
  linkedin_url text,
  status text not null default 'discovered',
  auto_email_sent boolean not null default false,
  contacted_at timestamptz,
  last_email_at timestamptz,
  followups_sent int not null default 0,
  replied_at timestamptz,
  unread_replies int not null default 0,
  seen_at timestamptz,
  cl_url text,
  raw jsonb,
  enrich_attempts int not null default 0,
  enrich_started_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists leads_created_idx on leads (created_at desc);
create index if not exists leads_status_idx on leads (status);
create index if not exists leads_bc_job_idx on leads (bc_job_id);

create table if not exists email_log (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  kind text not null,
  recipient_email text not null,
  subject text,
  body text,
  status text not null default 'queued',
  origin text,
  message_id text,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
-- The first (new lead) email can exist only once per address, ever.
-- At most one follow-up waiting per lead at a time.
create unique index if not exists email_log_followup_queued on email_log (lead_id) where kind = 'followup' and status = 'queued';
create index if not exists email_log_queue_idx on email_log (status, created_at);

create table if not exists replies (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete cascade,
  from_email text not null,
  from_name text,
  subject text,
  body text,
  message_id text unique,
  received_at timestamptz not null default now(),
  is_read boolean not null default false
);
create index if not exists replies_received_idx on replies (received_at desc);

create table if not exists templates (
  id text primary key,
  subject text not null,
  body text not null,
  updated_at timestamptz not null default now()
);

create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists runs (
  id bigserial primary key,
  kind text not null,
  ok boolean not null default true,
  summary text,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index if not exists runs_created_idx on runs (created_at desc);

create table if not exists push_subs (
  endpoint text primary key,
  keys jsonb not null,
  label text,
  created_at timestamptz not null default now()
);

create table if not exists leases (
  name text primary key,
  until timestamptz not null
);

-- Update A: incoming vs historical backfill.
alter table leads add column if not exists is_historical_backfill boolean not null default false;
-- Update C: exact figures and full case details.
alter table leads add column if not exists tax_debt numeric;
alter table leads add column if not exists secured_debt numeric;
alter table leads add column if not exists unsecured_debt numeric;
alter table leads add column if not exists priority_debt numeric;
alter table leads add column if not exists liabilities_range text;
alter table leads add column if not exists figures_source text;
alter table leads add column if not exists judge text;
alter table leads add column if not exists trustee text;
alter table leads add column if not exists dba text;
alter table leads add column if not exists case_summary text;
alter table leads add column if not exists case_notes jsonb;
alter table leads add column if not exists details_checked_at timestamptz;
alter table leads add column if not exists owner_lookup_at timestamptz;
alter table leads add column if not exists is_individual boolean not null default false;
alter table leads add column if not exists contact_source text;
alter table leads add column if not exists source text not null default 'courtlistener';
alter table leads add column if not exists biz_state text;
alter table leads add column if not exists biz_city text;
alter table leads add column if not exists biz_address text;
alter table leads add column if not exists research_claimed_at timestamptz;
alter table email_log add column if not exists sender_email text;
create index if not exists email_log_sender_idx on email_log (sender_email, sent_at);
create index if not exists leads_research_queue_idx on leads (status, research_claimed_at) where direct_email is null;
alter table leads add column if not exists owner_lookup_note text;
create index if not exists leads_category_idx on leads (category, created_at desc);
-- Update D: a lead can receive the new-lead email once, and an address can receive it once.

-- Deleting a lead: its case is remembered so imports don't bring it back (and research credits aren't spent on it again),
-- and an address that already got an email stays blocked, so deleting never opens the door to a second email.
create table if not exists deleted_leads (external_case_id text primary key, company_name text, deleted_at timestamptz not null default now());
create table if not exists suppressed_emails (email text primary key, reason text, created_at timestamptz not null default now());
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'leads_skip_deleted') then
    create function leads_skip_deleted() returns trigger language plpgsql as $f$
    begin
      if exists (select 1 from deleted_leads where external_case_id = new.external_case_id) then return null; end if;
      return new;
    end $f$;
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'leads_skip_deleted') then
    create trigger leads_skip_deleted before insert on leads for each row execute function leads_skip_deleted();
  end if;
end $$;

-- Rules & checklists (lib/checks.ts): every lead is checked before it counts as a lead and again right before each email.
alter table leads add column if not exists checks jsonb;
alter table leads add column if not exists checks_ok boolean not null default false;
alter table leads add column if not exists checks_at timestamptz;
alter table leads add column if not exists contact_confirmed_at timestamptz;
alter table leads add column if not exists figures_doc jsonb;
create table if not exists mx_cache (domain text primary key, ok boolean not null, hosts text, checked_at timestamptz not null default now());
-- Unsend: an email waits a few minutes as 'scheduled' (send_at) before it really goes; until then it can be unsent.
alter table email_log add column if not exists send_at timestamptz;
create index if not exists email_log_scheduled_idx on email_log (status, sender_email, send_at);
-- Emails you unsent, emails held by a failed check, and emails that reached the wrong person don't block a correct email later.
drop index if exists email_log_initial_once;
drop index if exists email_log_initial_lead_once;
create unique index if not exists email_log_initial_addr_v2 on email_log (recipient_email) where kind = 'initial' and status not in ('unsent','held','cancelled','wrong_recipient');
create unique index if not exists email_log_initial_lead_v2 on email_log (lead_id) where kind = 'initial' and status not in ('unsent','held','cancelled','wrong_recipient');
-- Court documents bought from PACER (through CourtListener's RECAP Fetch) to read exact figures.
create table if not exists pacer_buys (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete set null,
  recap_document bigint not null,
  request_id text,
  kind text,
  pages int,
  est_cost numeric not null default 0,
  status text not null default 'requested',
  error text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index if not exists pacer_buys_doc_once on pacer_buys (recap_document) where status <> 'failed';
alter table mx_cache enable row level security;
alter table pacer_buys enable row level security;

-- Phones (lib/phones.ts): where the number came from, mobile / landline / VoIP, and whether it's confirmed as the owner's.
alter table leads add column if not exists phone_line_type text;
alter table leads add column if not exists phone_owner_match text;
alter table leads add column if not exists phone_source text;
alter table leads add column if not exists phone_job text;
alter table leads add column if not exists phone_requested_at timestamptz;
alter table leads add column if not exists phone_polled_at timestamptz;
alter table leads add column if not exists phone_checked_at timestamptz;
alter table leads add column if not exists phone_note text;
-- Proof from outside sources: the record exists, the website is the company's, the person works there.
alter table leads add column if not exists proof jsonb;
alter table leads add column if not exists proof_at timestamptz;
-- When the company was last seen on its agency list (tax lists are re-read daily; off the list = may have paid).
alter table leads add column if not exists source_seen_at timestamptz;
-- Phone numbers only from government filings: the filing that named the person, and when it was last looked up.
alter table leads add column if not exists gov_contact jsonb;
alter table leads add column if not exists gov_phone_checked_at timestamptz;
-- The country the company is in (every source so far is a US government record).
alter table leads add column if not exists country text not null default 'US';
-- Figures are in the record's own currency (USD for US records, BRL for Brazil).
alter table leads add column if not exists currency text not null default 'USD';
-- You ticked "Contacted" (by phone or WhatsApp).
alter table leads add column if not exists reached_at timestamptz;
-- WhatsApp Business: the person agreed on the call (opt-in), when the message went, when they replied.
alter table leads add column if not exists wa_optin_at timestamptz;
alter table leads add column if not exists wa_sent_at timestamptz;
alter table leads add column if not exists wa_replied_at timestamptz;
-- Whether you found the number on WhatsApp when you checked it yourself (true / false), and when.
alter table leads add column if not exists wa_present boolean;
alter table leads add column if not exists wa_checked_at timestamptz;
-- When the number went to the outside WhatsApp checker (so a number it could not answer is not sent again and again).
alter table leads add column if not exists wa_scan_at timestamptz;
alter table leads add column if not exists cleared_at timestamptz;
alter table leads add column if not exists cleared_kind text;
alter table leads add column if not exists cleared_from numeric;
alter table leads add column if not exists cleared_to numeric;
alter table leads add column if not exists cleared_seen_last timestamptz;
alter table leads add column if not exists cleared_note text;
alter table leads add column if not exists urgency smallint;
alter table leads add column if not exists urgency_at timestamptz;
create index if not exists leads_urgency_idx on leads (urgency desc nulls last);
-- Your WhatsApp message for this lead, as you saved it: the opening (situation) and your text below it.
alter table leads add column if not exists wa_opener text;
alter table leads add column if not exists wa_body text;
-- The category message (Settings) as it was when you saved this lead's message.
alter table leads add column if not exists wa_tpl text;
alter table leads add column if not exists wa_saved_at timestamptz;
create table if not exists wa_messages (
  id bigserial primary key,
  lead_id uuid references leads(id) on delete cascade,
  direction text not null,
  template text,
  lang text,
  wa_id text unique,
  to_number text,
  status text not null,
  error text,
  origin text,
  body text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists wa_messages_once on wa_messages (lead_id) where direction = 'out' and status <> 'failed';
create index if not exists wa_messages_lead on wa_messages (lead_id, created_at desc);
alter table wa_messages enable row level security;
create index if not exists leads_phone_job_idx on leads (phone_job) where phone_job is not null;

-- Inbox or spam: test emails to your own seed inboxes, and which folder each one landed in.
create table if not exists placement_tests (
  id uuid primary key default gen_random_uuid(),
  sender_email text not null,
  seed_email text not null,
  category text,
  message_id text,
  status text not null default 'pending',
  folder text,
  error text,
  sent_at timestamptz not null default now(),
  checked_at timestamptz
);
create index if not exists placement_tests_idx on placement_tests (sender_email, seed_email, sent_at desc);
alter table placement_tests enable row level security;

create table if not exists cl_budget (bucket text primary key, minute timestamptz not null, used int not null default 0);
alter table cl_budget enable row level security;

-- Token the database scheduler (pg_cron) uses to call /api/cron/tick; never leaves the database.
insert into settings (key, value) values ('cron_token', to_jsonb(md5(random()::text || clock_timestamp()::text) || md5(random()::text || clock_timestamp()::text)))
on conflict (key) do nothing;

alter table leads enable row level security;
alter table email_log enable row level security;
alter table replies enable row level security;
alter table templates enable row level security;
alter table settings enable row level security;
alter table runs enable row level security;
alter table push_subs enable row level security;
alter table leases enable row level security;
`;

let ready: Promise<Db> | null = null;

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  const db = url ? pgDb(url) : await pgliteDb(path.join(process.cwd(), ".local", "pglite"));
  await db.exec(MIGRATION);
  if (!url && process.env.NEXGEN_DEMO === "1") await (await import("./demo")).seedDemo(db);
  return db;
}

export function db(): Promise<Db> {
  if (!ready) {
    ready = open();
    ready.catch(() => (ready = null));
  }
  return ready;
}

export async function q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> {
  return (await (await db()).query<T>(sql, params)).rows;
}

export async function one<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T | null> {
  return (await q<T>(sql, params))[0] ?? null;
}

export async function tx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return (await db()).tx(fn);
}

/** A short exclusive lease so two overlapping cron calls never run the same job together. */
export async function lease(name: string, seconds: number): Promise<boolean> {
  const r = await q(
    `insert into leases (name, until) values ($1, now() + make_interval(secs => $2))
     on conflict (name) do update set until = excluded.until where leases.until < now()
     returning name`,
    [name, seconds],
  );
  return r.length > 0;
}

export async function release(name: string) {
  await q(`update leases set until = now() - interval '1 second' where name = $1`, [name]);
}
