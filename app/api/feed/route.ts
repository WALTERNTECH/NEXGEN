import { after } from "next/server";
import { q, one } from "@/lib/db";
import { getSettings, getSetting, secretSource, mailbox, templateSaved, CATEGORIES } from "@/lib/config";
import type { BackfillJob } from "@/lib/pipeline";
import { searchPausedUntil, searchesLeftThisHour } from "@/lib/courtlistener";
import { mailReady } from "@/lib/mailer";
import { tick } from "@/lib/pipeline";
import { json } from "../_util";
import { LEAD_COLS } from "@/lib/leads";
import { GOV_PHONE_SOURCES } from "@/lib/phones";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  const st = await getSettings();
  // A complete lead: a company (or an individual owing at least the minimum) with a verified email.
  // Strict: no exact figures, no lead. (Leads already emailed stay visible for their history.)
  const FIGURES = `(coalesce(debt_amount, 0) > 0 or (category = 'tax' and coalesce(tax_debt, 0) > 0) or auto_email_sent or replied_at is not null)`;
  // A lead with a phone number is shown only when the number came from a GOVERNMENT filing the company made itself
  // (US DOT FMCSA register, CMS NPI Registry) that names this person beside it, AND the person is proven to work at
  // the company and to be its owner/officer. Anything else is removed from the list. Leads with no number stay.
  const PROVEN_PHONE = `(direct_mobile is null or (phone_source in ('US DOT FMCSA register','CMS NPI Registry') and phone_owner_match = 'CONFIRMED'
    and coalesce((proof->'person'->>'ok')::boolean, false) and coalesce((proof->'owner'->>'ok')::boolean, false)
    and coalesce((proof->'site'->>'ok')::boolean, true)))`;
  // The owner's number from a government filing that states they own the company (lib/phones.ts).
  const GOV_OWNER = `(phone_source in (${GOV_PHONE_SOURCES.map((s) => `'${s}'`).join(",")}) and phone_owner_match in ('CONFIRMED','OFFICIAL'))`;
  void PROVEN_PHONE;
  // Only leads with a number from an official government record qualify. (Email is no longer used.)
  const COMPLETE = `category in ('tax', 'debt') and direct_mobile is not null and ${GOV_OWNER} and ${FIGURES} and (not is_individual or coalesce(debt_amount, 0) >= ${Number(st.individual_min_amount) || 5000})`;
  const IN_COURT = `(coalesce(source, '') = 'courtlistener' or coalesce((raw->>'in_court')::boolean, false))`;
  const [leads, stats, perDay, sentPerDay, s, lastTick, lastIngest, subs, queue, unread] = await Promise.all([
    q(`select ${LEAD_COLS} from leads where ${COMPLETE} order by (case when source in ('tax_fl','tax_de','tax_sd','tax_wy') then null else filing_date end) desc nulls last, filing_date desc nulls last, created_at desc limit 60`),
    one(`select count(*) as total,
           count(*) filter (where created_at > now() - interval '7 days' and not is_historical_backfill) as total_7d,
           count(*) filter (where is_historical_backfill) as backfill,
           count(*) filter (where direct_email is not null or direct_mobile is not null) as contacts,
           count(*) filter (where (direct_email is not null or direct_mobile is not null) and updated_at > now() - interval '7 days') as contacts_7d,
           count(*) filter (where seen_at is null and not is_historical_backfill) as unseen,
           count(*) filter (where status = 'replied') as replied,
           count(*) filter (where ${IN_COURT}) as court,
           count(*) filter (where category = 'tax' and not ${IN_COURT}) as tax,
           count(*) filter (where category = 'debt' and not ${IN_COURT}) as debt,
           count(*) filter (where wa_optin_at is not null) as wa_optin,
           count(*) filter (where coalesce(lower(phone_line_type), '') not in ('landline','voip','tollfree','invalid')) as mobiles,
           count(*) filter (where phone_owner_match = 'CONFIRMED') as owner_stated,
           count(*) filter (where reached_at is not null) as contacted,
           count(*) filter (where wa_replied_at is not null) as wa_replied
         from leads where ${COMPLETE}`),
    q(`select to_char(d, 'YYYY-MM-DD') as day,
           (select count(*) from leads where created_at::date = d and ${IN_COURT} and not is_historical_backfill and ${COMPLETE}) as court,
           (select count(*) from leads where created_at::date = d and category = 'tax' and not ${IN_COURT} and not is_historical_backfill and ${COMPLETE}) as tax,
           (select count(*) from leads where created_at::date = d and category = 'debt' and not ${IN_COURT} and not is_historical_backfill and ${COMPLETE}) as debt
         from generate_series(current_date - 29, current_date, interval '1 day') as g(d) order by d`),
    q(`select to_char(d, 'YYYY-MM-DD') as day, (select count(*) from email_log where status = 'sent' and sent_at::date = d) as sent
         from generate_series(current_date - 29, current_date, interval '1 day') as g(d) order by d`),
    getSettings(),
    getSetting<string>("last_tick_at"),
    getSetting<string>("last_ingest_at"),
    one<{ n: number }>(`select count(*) as n from push_subs`),
    one<{ queued: number; sent: number; sent_24h: number; failed: number; held: number }>(
      `select count(*) filter (where status in ('queued','scheduled','sending')) as queued, count(*) filter (where status = 'held') as held, count(*) filter (where status = 'sent') as sent,
         count(*) filter (where status = 'sent' and sent_at > now() - interval '24 hours') as sent_24h,
         count(*) filter (where status = 'failed') as failed from email_log`,
    ),
    one<{ n: number }>(`select count(*) as n from replies where is_read = false`),
  ]);
  const wa = await one(
    `select count(*) filter (where direction = 'out' and status in ('sent','delivered','read')) as wa_sent,
            count(*) filter (where direction = 'out' and status in ('delivered','read')) as wa_delivered,
            count(*) filter (where direction = 'out' and status = 'read') as wa_read,
            count(*) filter (where direction = 'out' and status = 'failed') as wa_failed,
            count(*) filter (where direction = 'out' and status <> 'failed' and created_at > now() - interval '24 hours') as wa_sent_24h
     from wa_messages`,
  ).catch(() => null);
  const mail = await mailReady();
  const health = {
    courtlistener: await secretSource("COURTLISTENER_API_KEY"),
    bettercontact: await secretSource("BETTERCONTACT_API_KEY"),
    openai: await secretSource("OPENAI_API_KEY"),
    mailbox: mail.ok ? mail.from : null,
    mailboxKind: (await mailbox()) ? "mailbox" : mail.via,
    pushDevices: subs?.n ?? 0,
  };
  // Keep the pipeline moving while the dashboard is open, even if the external cron is late.
  if (!lastTick || Date.now() - Date.parse(lastTick) > 75_000) after(() => tick().catch(() => {}));
  return json({
    build: process.env.NEXT_PUBLIC_BUILD_STAMP ?? null,
    sendPlans: await (await import("@/lib/deliverability")).sendPlans().catch(() => []),
    waiting: await (async () => {
      const { categoriesWithoutMailbox } = await import("@/lib/config");
      const out: { category: string; assigned: string | null; queued: number }[] = [];
      for (const w of await categoriesWithoutMailbox()) {
        const r = await q<{ n: number }>(`select count(*) as n from email_log e join leads l on l.id = e.lead_id where e.status = 'queued' and l.category = $1`, [w.category]);
        out.push({ ...w, queued: Number(r[0]?.n ?? 0) });
      }
      return out;
    })().catch(() => []),
    now: new Date().toISOString(),
    placement: await (await import("@/lib/placement")).placementSummary().catch(() => []),
    // "Sending soon": checked and lined up, still inside the unsend window.
    soon: await q(
      `select e.id, e.lead_id, e.kind, e.recipient_email, e.sender_email, e.send_at, e.origin, l.company_name, l.category
       from email_log e join leads l on l.id = e.lead_id where e.status = 'scheduled' order by e.send_at`,
    ),
    waitingFigures: await one(
      `select count(*) filter (where category = 'court') as court, count(*) filter (where category = 'debt') as debt, count(*) filter (where category = 'tax') as tax
       from leads where direct_email is not null and not ${FIGURES}`,
    ),
    leads,
    stats: { ...stats, ...queue, ...(wa ?? {}), unread_replies: unread?.n ?? 0 },
    perDay,
    sentPerDay,
    templatesSaved: Object.fromEntries(await Promise.all(CATEGORIES.map(async (c) => [c, await templateSaved(c)]))),
    backfill: await getSetting<BackfillJob>("backfill"),
    pipeline: await one(
      `select count(*) filter (where status in ('researching','discovered','enriching','pending_details') and direct_email is null) as researching,
              count(*) filter (where status = 'enrichment_failed' and direct_email is null) as no_contact,
              count(*) filter (where status = 'below_minimum') as below_minimum,
              count(*) filter (where status = 'not_enriched_backfill') as backfill_waiting,
              count(*) as scanned
       from leads`,
    ),
    credits: {
      betterContact: await getSetting<{ left: number; at: string }>("bc_credits"),
      betterContactPaused: await getSetting<{ at: string; reason: string }>("bc_paused"),
      hunterPausedUntil: await getSetting<string>("hunter_paused_until"),
    },
    courtlistener: { pausedUntil: await searchPausedUntil().catch(() => null), searchesLeft: await searchesLeftThisHour().catch(() => null) },
    wa: { template: await getSetting<string>("wa_template"), my_name: (await getSetting<string>("wa_my_name")) ?? "" },
    settings: { auto_send: s.auto_send, send_gap_min: s.send_gap_min, daily_limit: s.daily_limit, ingest_every_min: s.ingest_every_min, categories: s.categories },
    lastTick,
    lastIngest,
    health,
  });
}
