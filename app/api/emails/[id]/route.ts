import { unsendEmail, markWrongRecipient } from "@/lib/pipeline";
import { json, bad, body } from "../../_util";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * { action: "unsend" }                                  — take back an email that hasn't gone out yet
 * { action: "wrong_recipient", correction: true|false } — a delivered email reached the wrong person
 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return bad("not found", 404);
  const b = await body<{ action?: string; correction?: boolean }>(req);
  if (b.action === "unsend") {
    const r = await unsendEmail(id);
    return r.ok ? json({ ok: true }) : bad(r.reason ?? "Couldn't unsend");
  }
  if (b.action === "wrong_recipient") {
    const r = await markWrongRecipient(id, Boolean(b.correction));
    return r.ok ? json({ ok: true, corrected: r.corrected ?? false, note: r.reason ?? null }) : bad(r.reason ?? "Couldn't update");
  }
  return bad("Unknown action");
}
