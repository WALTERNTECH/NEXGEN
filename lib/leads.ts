export const LEAD_COLS = `id, category, company_name, case_name, case_number, court_name, distress_type, debt_amount_text, debt_amount,
  creditor_summary, filing_date, insolvency_stage, founder_full_name, founder_first_name, founder_last_name, founder_title, founder_source,
  company_domain, direct_email, email_status, direct_mobile, linkedin_url, status, auto_email_sent, contacted_at, last_email_at,
  followups_sent, replied_at, unread_replies, seen_at, cl_url, created_at, is_historical_backfill, tax_debt, secured_debt,
  unsecured_debt, priority_debt, liabilities_range, figures_source, judge, trustee, dba, details_checked_at, owner_lookup_note, owner_lookup_at, source, biz_city, biz_state, biz_address, country, currency, reached_at, wa_present, wa_checked_at, wa_optin_at, wa_sent_at, wa_replied_at, (select m.status from wa_messages m where m.lead_id = leads.id and m.direction = 'out' order by m.created_at desc limit 1) as wa_status, gov_contact, (coalesce(source, '') = 'courtlistener' or coalesce((raw->>'in_court')::boolean, false)) as in_court, gov_phone_checked_at, source_seen_at,
  (select e.status from email_log e where e.lead_id = leads.id and e.status in ('queued','scheduled','sending') limit 1) as queued,
  checks_ok, checks_at, contact_confirmed_at, phone_line_type, phone_owner_match, phone_source, phone_note, (phone_job is not null) as phone_searching,
  (select jsonb_agg(c->>'label') from jsonb_array_elements(coalesce(checks->'checks', '[]'::jsonb)) c where (c->>'ok')::boolean = false) as checks_failed`;
