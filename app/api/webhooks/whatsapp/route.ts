import { handleWebhook, verifySignature, verifyToken } from "@/lib/whatsapp";
import { logRun } from "@/lib/runs";

export const dynamic = "force-dynamic";

/** Meta's one-time check when you add the webhook in the developer dashboard. */
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  if (u.get("hub.mode") === "subscribe" && u.get("hub.verify_token") === (await verifyToken())) {
    return new Response(u.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

/** Delivery receipts (sent, delivered, read, failed) and replies. */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifySignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
  try {
    await handleWebhook(JSON.parse(raw));
  } catch (e) {
    await logRun("webhook", false, `WhatsApp webhook: ${(e as Error).message}`);
  }
  return new Response("ok", { status: 200 });
}
