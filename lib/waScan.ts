import "server-only";
import { getSetting, saveSecret, secret, secretSource, setSetting } from "./config";
import { lease, one, q, release } from "./db";
import { FILTER_SQL, LEAD_ORDER, viewWhere } from "./leadQuery";
import { logRun } from "./runs";

/*
 * WhatsApp check by an outside service: NEXGEN hands a batch of the leads' numbers to a checker on Apify, which looks
 * each one up on WhatsApp from its own infrastructure — no WhatsApp account of yours is linked or used, and nobody is
 * messaged. Each answer is saved on the lead as "on WhatsApp" / "not on WhatsApp", so the Leads page can filter on it.
 *
 * Runs go one batch at a time. A check is started from the Leads page for the leads in view (and continues batch after
 * batch until that view is done), or automatically each day for newly added leads when that is switched on.
 * Each run carries a hard spending cap, so a run can never cost more than its batch is worth.
 */

export const WA_CHECKER = {
  actor: "apivault_labs~whatsapp-number-validator",
  page: "https://apify.com/apivault_labs/whatsapp-number-validator",
  name: "WhatsApp Number Validator (apivault_labs) on Apify",
  /** USD per number answered: Apify's paid plans / the Free plan. */
  price: { paid: 0.0008, free: 0.008 },
};
const BATCH = 2500;
const API = "https://api.apify.com/v2";

export interface ScanState {
  /** The current run, if any. */
  runId?: string | null;
  datasetId?: string | null;
  startedAt?: string | null;
  numbers?: number;
  capUsd?: number;
  /** Keep going batch after batch over this Leads-page view (its query string), until it's done or stopped. */
  view?: string | null;
  origin?: "you" | "auto" | null;
  /** Totals since the check was started. */
  total?: { yes: number; no: number; unknown: number; runs: number; costUsd: number };
  lastRun?: { at: string; status: string; yes: number; no: number; unknown: number; costUsd: number | null } | null;
  error?: string | null;
  auto?: boolean;
  autoLastDay?: string | null;
  plan?: string | null;
}

/** The token for the check: its own (pasted in the check window or Settings), else the main Apify token. */
async function scanToken() {
  return (await secret("APIFY_WA_TOKEN")) ?? (await secret("APIFY_API_TOKEN"));
}
export async function hasOwnScanToken() {
  return Boolean(await secretSource("APIFY_WA_TOKEN"));
}

async function apify<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await scanToken();
  if (!token) throw new Error("Paste your Apify API token first");
  const r = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(40_000),
    cache: "no-store",
  });
  if (r.status === 401) throw new Error("Apify rejected the token");
  if (r.status === 402) throw new Error("Your Apify account is out of credit");
  if (!r.ok) throw new Error(`Apify ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()) as T;
}

export async function scanState(): Promise<ScanState> {
  return (await getSetting<ScanState>("wa_scan")) ?? {};
}
async function save(s: ScanState) {
  await setSetting("wa_scan", s);
}

/** "+5511987654321" from what the record holds (US numbers are stored as 10 digits). */
export function e164(raw: string | null | undefined, country: string | null | undefined) {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (String(raw).trim().startsWith("+")) return `+${d}`;
  if ((country ?? "US") === "US" && d.length === 10) return `+1${d}`;
  if ((country ?? "US") === "US" && d.length === 11 && d.startsWith("1")) return `+${d}`;
  return `+${d}`;
}

/** Apify plan, for the price: the checker costs 10× more per number on the Free plan. */
export async function apifyPlan(): Promise<{ plan: string; free: boolean }> {
  const me = await apify<{ data: { plan?: { id?: string } } }>("/users/me");
  const plan = me.data.plan?.id ?? "unknown";
  return { plan, free: /free/i.test(plan) };
}

/** The leads still to check in a view: a mobile on record, never checked, never sent to the checker (landlines are skipped). */
async function pending(view: string, limit: number) {
  const { shown, params } = await viewWhere(new URLSearchParams(view));
  return q<{ id: string; direct_mobile: string; country: string | null }>(
    `select id, direct_mobile, country from leads where ${shown} and ${FILTER_SQL.wa_unchecked} and wa_scan_at is null order by ${LEAD_ORDER} limit ${limit}`,
    params,
  );
}
export async function pendingCount(view: string) {
  const { shown, params } = await viewWhere(new URLSearchParams(view));
  const r = await one<{ n: string }>(`select count(*) as n from leads where ${shown} and ${FILTER_SQL.wa_unchecked} and wa_scan_at is null`, params);
  return Number(r?.n ?? 0);
}

/** Start the next batch of a view. Returns how many numbers went to the checker (0 = the view is done). */
async function startBatch(st: ScanState, view: string, origin: "you" | "auto"): Promise<number> {
  const rows = await pending(view, BATCH);
  const numbers = [...new Set(rows.map((r) => e164(r.direct_mobile, r.country)).filter((x): x is string => Boolean(x)))];
  if (!numbers.length) return 0;
  const { plan, free } = await apifyPlan();
  const per = free ? WA_CHECKER.price.free : WA_CHECKER.price.paid;
  // Spending cap for this run: the per-number price for every number, plus a little for Apify's own compute.
  const capUsd = Math.round((numbers.length * per * 1.15 + 0.25) * 100) / 100;
  const run = await apify<{ data: { id: string; defaultDatasetId: string } }>(
    `/acts/${WA_CHECKER.actor}/runs?timeout=3000&memory=1024&maxTotalChargeUsd=${capUsd}`,
    { method: "POST", body: JSON.stringify({ phoneNumbers: numbers, workflow: "list", defaultCountry: "US" }) },
  );
  await q(`update leads set wa_scan_at = now() where id = any($1::uuid[])`, [rows.map((r) => r.id)]);
  Object.assign(st, {
    runId: run.data.id,
    datasetId: run.data.defaultDatasetId,
    startedAt: new Date().toISOString(),
    numbers: numbers.length,
    capUsd,
    view,
    origin,
    plan,
    error: null,
  });
  await save(st);
  await logRun("system", true, `WhatsApp check: ${numbers.length.toLocaleString()} numbers sent to the checker (cap $${capUsd.toFixed(2)})`, { run: run.data.id });
  return numbers.length;
}

type Item = {
  input?: string;
  e164?: string;
  phoneNumber?: string;
  phone_number?: string;
  whatsapp?: boolean | null;
  whatsappStatus?: string | null;
  hasWhatsapp?: boolean | null;
  registered?: boolean | null;
};
/** true / false / null (no definite answer) from one checker row. */
function answer(it: Item): boolean | null {
  const s = String(it.whatsappStatus ?? "").toLowerCase();
  if (s === "registered") return true;
  if (s === "not_registered" || s === "invalid") return false;
  for (const v of [it.whatsapp, it.hasWhatsapp, it.registered]) if (typeof v === "boolean") return v;
  return null;
}

/** Save a finished run's answers on the leads. */
async function collect(st: ScanState, status: string) {
  let yes = 0,
    no = 0,
    seen = 0;
  for (let offset = 0; ; offset += 1000) {
    const items = await apify<Item[]>(`/datasets/${st.datasetId}/items?clean=true&format=json&offset=${offset}&limit=1000`);
    if (!items.length) break;
    const digits: string[] = [];
    const vals: boolean[] = [];
    for (const it of items) {
      const v = answer(it);
      if (v === null) continue;
      for (const n of new Set([it.e164, it.input, it.phoneNumber, it.phone_number].filter(Boolean) as string[])) {
        const d = n.replace(/\D/g, "");
        if (d.length < 8) continue;
        digits.push(d);
        vals.push(v);
        // US numbers are stored without the country code.
        if (d.length === 11 && d.startsWith("1")) {
          digits.push(d.slice(1));
          vals.push(v);
        }
      }
      if (v) yes++;
      else no++;
    }
    seen += items.length;
    if (digits.length)
      await q(
        `update leads l set wa_present = v.p, wa_checked_at = now(), updated_at = now()
           from unnest($1::text[], $2::boolean[]) as v(d, p)
          where l.wa_present is null and l.direct_mobile is not null and regexp_replace(l.direct_mobile, '\\D', '', 'g') = v.d`,
        [digits, vals],
      );
    if (items.length < 1000) break;
  }
  let costUsd: number | null = null;
  try {
    const run = await apify<{ data: { chargedEventCounts?: Record<string, number> } }>(`/actor-runs/${st.runId}`);
    const charged = run.data.chargedEventCounts?.result;
    const per = /free/i.test(st.plan ?? "") ? WA_CHECKER.price.free : WA_CHECKER.price.paid;
    costUsd = Math.round((charged ?? yes + no) * per * 100) / 100;
  } catch {
    /* the cost is shown in Apify anyway */
  }
  const unknown = Math.max(0, (st.numbers ?? 0) - yes - no);
  const t = st.total ?? { yes: 0, no: 0, unknown: 0, runs: 0, costUsd: 0 };
  st.total = { yes: t.yes + yes, no: t.no + no, unknown: t.unknown + unknown, runs: t.runs + 1, costUsd: Math.round((t.costUsd + (costUsd ?? 0)) * 100) / 100 };
  st.lastRun = { at: new Date().toISOString(), status, yes, no, unknown, costUsd };
  st.runId = null;
  st.datasetId = null;
  await logRun("system", status === "SUCCEEDED", `WhatsApp check: ${yes} on WhatsApp, ${no} not, ${unknown} no answer (run ${status.toLowerCase()}${costUsd != null ? `, about $${costUsd.toFixed(2)}` : ""}; ${seen} rows)`);
}

/**
 * The heartbeat: collect a finished run, then start the next batch of the view being checked; once a day, if automatic
 * checking is on, check the leads added since.
 */
export async function pollScan(): Promise<string> {
  if (!(await lease("wa_scan", 50))) return "busy";
  try {
    const st = await scanState();
    if (st.runId) {
      const run = await apify<{ data: { status: string; statusMessage?: string } }>(`/actor-runs/${st.runId}`);
      const s = run.data.status;
      if (s === "READY" || s === "RUNNING") return `running (${st.numbers} numbers)`;
      await collect(st, s);
      if (s !== "SUCCEEDED" && s !== "TIMED-OUT") {
        st.error = `The checker's run ended ${s.toLowerCase()}${run.data.statusMessage ? `: ${run.data.statusMessage}` : ""}`;
        st.view = null;
      }
      await save(st);
    }
    if (st.view) {
      const n = await startBatch(st, st.view, st.origin ?? "you");
      if (!n) {
        st.view = null;
        await save(st);
        return "done";
      }
      return `started ${n}`;
    }
    const today = new Date().toISOString().slice(0, 10);
    if (st.auto && st.autoLastDay !== today) {
      st.autoLastDay = today;
      await save(st);
      const n = await startBatch(st, "", "auto");
      return n ? `auto: started ${n}` : "auto: nothing new";
    }
    return "idle";
  } catch (e) {
    const st = await scanState();
    st.error = (e as Error).message;
    // Stop continuing a view on an account problem; a single network error is retried on the next tick.
    if (/token|credit|Settings/i.test(st.error)) st.view = null;
    await save(st);
    throw e;
  } finally {
    await release("wa_scan");
  }
}

/** Start checking every unchecked number in a Leads-page view (its query string). */
export async function startScan(view: string): Promise<{ started: number; pending: number }> {
  if (!(await lease("wa_scan", 50))) throw new Error("A check is being updated — try again in a few seconds");
  try {
    const st = await scanState();
    const left = await pendingCount(view);
    if (st.runId) {
      // One run at a time: this view is picked up when the current batch finishes.
      st.view = view;
      st.origin = "you";
      await save(st);
      return { started: 0, pending: left };
    }
    st.total = { yes: 0, no: 0, unknown: 0, runs: 0, costUsd: 0 };
    const n = await startBatch(st, view, "you");
    return { started: n, pending: left };
  } finally {
    await release("wa_scan");
  }
}

/** Stop after the current batch (a batch already sent is still answered and saved). */
export async function stopScan() {
  const st = await scanState();
  st.view = null;
  await save(st);
}

export async function setScanAuto(on: boolean) {
  const st = await scanState();
  st.auto = on;
  await save(st);
}

/** Numbers sent to the checker that came back with no answer: let them be checked again. */
export async function retryUnknown(view: string) {
  const { shown, params } = await viewWhere(new URLSearchParams(view));
  const r = await q(`update leads set wa_scan_at = null where ${shown} and wa_present is null and wa_scan_at is not null returning id`, params);
  return r.length;
}

/**
 * Paste an Apify API token for the check: NEXGEN tests it with Apify, saves it (encrypted, like every key), and starts
 * checking the mobiles in the given view straight away.
 */
export async function saveScanToken(raw: string, view: string): Promise<{ plan: string; started: number; pending: number; error: string | null }> {
  const t = String(raw ?? "").trim().replace(/^Bearer\s+/i, "");
  if (!/^(apify_api_)?[A-Za-z0-9]{20,80}$/.test(t))
    throw new Error("That isn't an Apify API token. On console.apify.com → Settings → API & Integrations, copy the Personal API token (it starts with apify_api_) and paste only that.");
  const r = await fetch(`${API}/users/me`, { headers: { Authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(20_000), cache: "no-store" });
  if (r.status === 401 || r.status === 403) throw new Error("Apify says that token isn't valid. Copy it again from console.apify.com → Settings → API & Integrations.");
  if (!r.ok) throw new Error(`Apify ${r.status} while checking the token — try again`);
  const me = (await r.json()) as { data?: { plan?: { id?: string } } };
  const plan = me.data?.plan?.id ?? "unknown";
  await saveSecret("APIFY_WA_TOKEN", t);
  const st = await scanState();
  st.error = null;
  st.plan = plan;
  await save(st);
  await logRun("system", true, `WhatsApp check: Apify token saved (${plan.toLowerCase()} plan) — starting the check`);
  try {
    const res = await startScan(view);
    return { plan, ...res, error: null };
  } catch (e) {
    const msg = (e as Error).message;
    const s2 = await scanState();
    s2.error = msg;
    await save(s2);
    return { plan, started: 0, pending: await pendingCount(view), error: msg };
  }
}
