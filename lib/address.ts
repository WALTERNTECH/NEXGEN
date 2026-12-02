/*
 * A lead's postal address, read from the single address line on its government record
 * ("street, City, ST, 12345" in the US; "street, City, UF, CEP 12345678" in Brazil). No imports: tested on its own.
 */

export interface PostalAddress {
  name: string;
  company: string | null;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
  country: "US" | "BR";
}

const STATES = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP".split(" "),
);
const UF = new Set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "));
export const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());

/** Split a long street into two lines of at most 64 characters, at a space. */
function twoLines(street: string): [string, string | null] | null {
  const s = street.replace(/\s{2,}/g, " ").trim();
  if (s.length <= 64) return [s, null];
  const cut = s.lastIndexOf(" ", 64);
  if (cut < 20) return null;
  const a = s.slice(0, cut).trim();
  const b = s.slice(cut + 1).trim();
  return b.length <= 64 ? [a, b] : null;
}

export type AddrLead = {
  company_name: string;
  dba: string | null;
  founder_full_name: string | null;
  founder_title?: string | null;
  country: string | null;
  biz_address: string | null;
  biz_city: string | null;
  biz_state: string | null;
};

/**
 * The owner's name to write to, or null. A registered agent / registered contact is a service the company pays to
 * receive legal papers, not the owner, so the letter is never addressed to them by name.
 */
export function ownerName(l: Pick<AddrLead, "founder_full_name" | "founder_title">): string | null {
  const n = String(l.founder_full_name ?? "").replace(/\s+/g, " ").trim();
  if (!n || /registered/i.test(l.founder_title ?? "")) return null;
  return titleCase(n).slice(0, 40);
}

/** The marking under the name on the envelope (it shows through the window): for the owner's eyes only. */
export function envelopeMark(br: boolean, person: boolean) {
  if (person) return br ? "Pessoal e Confidencial" : "Personal & Confidential";
  return br ? "A/C Sócio - Pessoal e Confidencial" : "Attn: Owner - Personal & Confidential";
}

/**
 * The address to print on the envelope, or why there isn't a complete one. Addressed to the owner by name when the
 * record names them (Brazil's CNPJ register names the sócio for almost every company), marked Personal & Confidential;
 * otherwise to the company, for the attention of the owner, marked the same way.
 */
export function postalAddress(l: AddrLead): PostalAddress | { error: string } {
  const raw = String(l.biz_address ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return { error: "The record has no street address" };
  const br = String(l.country ?? "US").toUpperCase() === "BR";
  const person = ownerName(l);
  const company = (l.dba || l.company_name || "").slice(0, 40) || null;
  const name = person ?? company ?? "";
  if (!name) return { error: "No name for the envelope" };
  const mark = envelopeMark(br, Boolean(person));

  if (br) {
    const cep = /CEP\s*(\d{5})-?(\d{3})\s*$/i.exec(raw);
    if (!cep) return { error: "The record has no CEP (postcode)" };
    const uf = String(l.biz_state ?? "").toUpperCase();
    if (!UF.has(uf) || !l.biz_city) return { error: "The record has no city/state" };
    // "street, City, UF, CEP 12345678"
    const tail = new RegExp(`,\\s*${l.biz_city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*,\\s*${uf}\\s*,\\s*CEP.*$`, "i");
    const street = raw.replace(tail, "").replace(/,\s*$/, "").trim();
    if (!street || street === raw) return { error: "Couldn't separate the street from the city" };
    const lines = twoLines(street);
    if (!lines) return { error: "Street address too long for an envelope" };
    return { name, company: mark, line1: lines[0], line2: lines[1], city: l.biz_city, state: uf, zip: `${cep[1]}-${cep[2]}`, country: "BR" };
  }

  const zipM = /(\d{5})(?:-?(\d{4}))?\s*$/.exec(raw);
  const state = String(l.biz_state ?? "").toUpperCase();
  if (!STATES.has(state)) return { error: "The record has no US state" };
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return { error: "The record has only a city, no street" };
  let street = "";
  let city = l.biz_city ?? "";
  const ci = city ? parts.findIndex((p, i) => i > 0 && p.toLowerCase().startsWith(city.toLowerCase())) : -1;
  if (ci > 0) street = parts.slice(0, ci).join(", ");
  else {
    // "street, CITY ST 12345"
    street = parts[0];
    city = parts[1].replace(/\s+[A-Z]{2}(\s+\d{5}(-?\d{4})?)?$/, "").trim();
  }
  if (!street || !/\d/.test(street)) return { error: "The record has no street address" };
  if (!city) return { error: "The record has no city" };
  const lines = twoLines(street);
  if (!lines) return { error: "Street address too long for an envelope" };
  const zip = zipM ? (zipM[2] ? `${zipM[1]}-${zipM[2]}` : zipM[1]) : "";
  return { name, company: mark, line1: lines[0], line2: lines[1], city: titleCase(city), state, zip, country: "US" };
}
