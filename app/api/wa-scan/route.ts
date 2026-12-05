import { apifyPlan, hasOwnScanToken, pendingCount, saveScanToken, retryUnknown, scanState, setScanAuto, startScan, stopScan, WA_CHECKER } from "@/lib/waScan";
import { json } from "../_util";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Where the WhatsApp check stands, and (with ?view=) how many numbers in that Leads-page view are left to check. */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const view = u.get("view");
  const st = await scanState();
  let plan: { plan: string; free: boolean } | null = null;
  let planError: string | null = null;
  if (u.get("plan") === "1") {
    try {
      plan = await apifyPlan();
    } catch (e) {
      planError = (e as Error).message;
    }
  }
  return json({
    checker: WA_CHECKER,
    state: { ...st, view: st.view ? "set" : null },
    following_view: Boolean(view && st.view && st.view === view),
    pending: view != null ? await pendingCount(view) : null,
    plan,
    plan_error: planError,
    own_token: await hasOwnScanToken(),
  });
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => ({}))) as { action?: string; view?: string; on?: boolean; token?: string };
  const view = typeof b.view === "string" ? b.view.slice(0, 1000) : "";
  try {
    if (b.action === "start") return json(await startScan(view));
    if (b.action === "token") return json(await saveScanToken(String(b.token ?? ""), view));
    if (b.action === "stop") {
      await stopScan();
      return json({ ok: true });
    }
    if (b.action === "auto") {
      await setScanAuto(Boolean(b.on));
      return json({ ok: true });
    }
    if (b.action === "retry") {
      if ((await scanState()).runId) return json({ error: "Wait for the current batch to finish" }, 409);
      return json({ reset: await retryUnknown(view) });
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
  return json({ error: "Unknown action" }, 400);
}
