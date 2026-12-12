import "server-only";
import { secret } from "./config";

/*
 * Your own message, into Brazilian Portuguese, when you ask for it (the Translate button). Only the text you typed is
 * sent: no lead's name, figures or number. OpenAI when its key is in Settings, otherwise the free MyMemory service
 * (translated.net, about 5,000 characters a day without an account).
 */

export async function toPortuguese(text: string): Promise<{ text: string; via: string }> {
  const t = text.trim().slice(0, 4000);
  if (!t) return { text: "", via: "none" };
  const key = await secret("OPENAI_API_KEY");
  if (key) {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        model: "gpt-4o-mini",
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "Translate the user's WhatsApp message into natural Brazilian Portuguese for a business owner. Keep the meaning, tone, line breaks, names and numbers, and keep every placeholder in curly braces such as {first_name} exactly as written. Reply with the translation only.",
          },
          { role: "user", content: t },
        ],
      }),
    });
    if (!r.ok) throw new Error(`OpenAI ${r.status}`);
    const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
    const out = j.choices?.[0]?.message?.content?.trim();
    if (!out) throw new Error("OpenAI returned no translation");
    return { text: out, via: "OpenAI" };
  }
  // MyMemory takes up to ~500 characters per request: translate paragraph by paragraph, splitting long ones by sentence.
  const parts: string[] = [];
  for (const para of t.split(/\n/)) {
    if (!para.trim()) {
      parts.push(para);
      continue;
    }
    const chunks: string[] = [];
    let cur = "";
    for (const sentence of para.match(/[^.!?]+[.!?]*\s*/g) ?? [para]) {
      if ((cur + sentence).length > 450 && cur) {
        chunks.push(cur);
        cur = "";
      }
      cur += sentence;
    }
    if (cur) chunks.push(cur);
    const done: string[] = [];
    for (const c of chunks) {
      const u = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(c.trim())}&langpair=en|pt-BR`;
      const r = await fetch(u, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
      const j = (await r.json().catch(() => ({}))) as { responseStatus?: number | string; responseData?: { translatedText?: string }; responseDetails?: string };
      if (!r.ok || Number(j.responseStatus) !== 200 || !j.responseData?.translatedText) {
        throw new Error(`Translation service: ${j.responseDetails || r.status}. Add an OpenAI key in Settings for unlimited translation.`);
      }
      done.push(j.responseData.translatedText);
    }
    parts.push(done.join(" "));
  }
  return { text: parts.join("\n"), via: "MyMemory" };
}
