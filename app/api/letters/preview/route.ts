import { NextResponse } from "next/server";
import { letterHtml, letterSetup, letterTexts, loadLetterLead } from "@/lib/letters";
import { postalAddress } from "@/lib/address";
import { keyOfLead } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The letter for one lead exactly as it will be printed, with the envelope address on top (for checking only). */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("No lead", { status: 400 });
  const l = await loadLetterLead(id);
  if (!l) return new NextResponse("Lead not found", { status: 404 });
  const key = keyOfLead(l);
  if (!key) return new NextResponse("No letter for this kind of record", { status: 400 });
  const [s, texts] = await Promise.all([letterSetup(), letterTexts()]);
  const a = postalAddress(l);
  const env =
    "error" in a
      ? `<b style="color:#a00">Can't be mailed: ${esc(a.error)}</b>`
      : [a.name, a.company, a.line1, a.line2, `${a.city}, ${a.state} ${a.zip}`, a.country === "BR" ? "BRAZIL" : null]
          .filter(Boolean)
          .map((x) => esc(String(x)))
          .join("<br>");
  const ret = [s.from_name, s.from_company, s.from_line1, s.from_line2, s.from_city ? `${s.from_city}, ${s.from_state} ${s.from_zip}` : null]
    .filter(Boolean)
    .map((x) => esc(String(x)))
    .join("<br>");
  // Lob prints the two addresses in the blank top of page 1; show them there so the preview looks like the real letter.
  const html = letterHtml(l, key, texts[key], s).replace(
    '<div class="page">',
    `<div class="page" style="position:relative"><div style="position:absolute;top:.6in;left:.85in;font:9pt/1.3 Arial,sans-serif;color:#555">${ret || "[your return address]"}</div>
<div style="position:absolute;top:1.9in;left:.85in;font:10.5pt/1.35 Arial,sans-serif">${env}</div>`,
  );
  const shell = html.replace(
    "<body>",
    `<body style="background:#e9e9e9"><div style="max-width:8.5in;margin:16px auto 6px;font:12px Arial,sans-serif;color:#555">Preview — this is what's printed. Lob prints the two addresses in the blank top part of page 1; nothing is sent from this page.</div><div style="width:8.5in;min-height:11in;margin:0 auto 24px;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.2)">`,
  ).replace("</body>", "</div></body>");
  return new NextResponse(shell, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
