import "server-only";
import { getSetting, setSetting } from "./config";

/*
 * Dollars on screen. Brazilian amounts are kept in reais on the record and in every message to a Brazilian lead; the
 * app shows them in US dollars at the European Central Bank's daily rate (via frankfurter.dev, no key), read at most
 * twice a day.
 */

export interface Fx {
  /** US dollars per real. */
  BRL: number;
  date: string;
  at: string;
}

export async function getFx(): Promise<Fx | null> {
  const cur = await getSetting<Fx>("fx_rates");
  if (cur && Date.now() - Date.parse(cur.at) < 12 * 3600_000) return cur;
  try {
    const r = await fetch("https://api.frankfurter.dev/v1/latest?base=BRL&symbols=USD", { signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    const j = (await r.json()) as { date?: string; rates?: { USD?: number } };
    const rate = Number(j.rates?.USD);
    if (!(rate > 0 && rate < 10)) throw new Error("no rate");
    const next: Fx = { BRL: rate, date: j.date ?? new Date().toISOString().slice(0, 10), at: new Date().toISOString() };
    await setSetting("fx_rates", next);
    return next;
  } catch {
    return cur ?? null; // the last rate read, if any
  }
}
