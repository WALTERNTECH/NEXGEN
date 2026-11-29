import { getTemplate, saveTemplate, getSettings, mailboxFor, CATEGORIES, DEFAULT_TEMPLATES, type Category, type TemplateKind } from "@/lib/config";
import { PLACEHOLDERS, unknownTokens, resolveKey, render, type RenderLead } from "@/lib/render";
import { sendMail, mailReady } from "@/lib/mailer";
import { logRun } from "@/lib/runs";
import { SAMPLE } from "@/lib/sample";
import { json, bad, body } from "../_util";

/** Send the current draft (saved or not), filled with the made-up sample details, to an address you choose. */
export async function POST(req: Request) {
  const b = await body<{ category?: Category; subject?: string; body?: string; to?: string }>(req);
  if (!b.category || !(CATEGORIES as string[]).includes(b.category)) return bad("Unknown category");
  const to = String(b.to ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return bad("Enter the address to send the test to");
  const subject = (b.subject ?? "").trim();
  const text = (b.body ?? "").trim();
  if (!subject || !text) return bad("Subject and message are both needed");
  const problem = check(subject) ?? check(text);
  if (problem) return bad(problem);
  if (!(await mailReady()).ok) return bad("Connect a mailbox in Settings first");
  // Tests go out from the mailbox this category sends from.
  const from = await mailboxFor(b.category);
  if (!from) return bad("This category is assigned to a mailbox that isn't connected yet — see Settings → Mailbox");
  const s = await getSettings();
  try {
    await sendMail({
      to,
      subject: render(subject, SAMPLE[b.category], s.sender_name),
      body: render(text, SAMPLE[b.category], s.sender_name),
      leadId: "00000000-0000-0000-0000-000000000000",
      from,
    });
  } catch (e) {
    return bad(`Sending failed: ${(e as Error).message}`);
  }
  await logRun("send", true, `Test email (${b.category}) sent from ${from.email} to ${to}`);
  return json({ ok: true });
}

export const dynamic = "force-dynamic";

export async function GET() {
  const s = await getSettings();
  const out: Record<string, unknown> = {};
  for (const c of CATEGORIES) out[c] = { initial: await getTemplate("initial", c), followup: await getTemplate("followup", c), auto_send: s.categories[c].auto_send };
  return json({ templates: out, defaults: DEFAULT_TEMPLATES, sender_name: s.sender_name, physical_address: s.physical_address });
}

export async function PUT(req: Request) {
  const b = await body<{ kind?: TemplateKind; category?: Category; subject?: string; body?: string }>(req);
  if (b.kind !== "initial" && b.kind !== "followup") return bad("Unknown template");
  if (!b.category || !(CATEGORIES as string[]).includes(b.category)) return bad("Unknown category");
  const subject = (b.subject ?? "").trim();
  const text = (b.body ?? "").trim();
  if (!subject || !text) return bad("Subject and message are both needed");
  const problem = check(subject) ?? check(text);
  if (problem) return bad(problem);
  await saveTemplate({ kind: b.kind, category: b.category, subject, body: text });
  await logRun("system", true, `${b.category} ${b.kind === "initial" ? "new-lead" : "follow-up"} template saved`);
  return json({ ok: true, template: await getTemplate(b.kind, b.category) });
}

/** Catch template slips before they reach a lead: unknown details, a detail pasted twice in a row, unclosed brackets. */
function check(t: string): string | null {
  const unknown = unknownTokens(t);
  if (unknown.length)
    return `NEXGEN doesn't recognise ${unknown.join(", ")}. Use one of: ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}`;
  const twice = /\{\{\s*([^{}]+?)\s*\}\}[\s,.]*\{\{\s*([^{}]+?)\s*\}\}/g;
  for (const m of t.matchAll(twice)) if (resolveKey(m[1]) && resolveKey(m[1]) === resolveKey(m[2])) return `{{${m[1]}}} appears twice in a row — remove one`;
  if ((t.match(/\[\[/g) ?? []).length !== (t.match(/\]\]/g) ?? []).length) return "A [[ is missing its closing ]] (or the other way round)";
  if ((t.match(/\{\{/g) ?? []).length !== (t.match(/\}\}/g) ?? []).length) return "A {{ is missing its closing }}";
  return null;
}
