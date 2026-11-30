#!/usr/bin/env node
/*
 * NEXGEN — Brazil import. Government records only.
 *
 *   1. PGFN "Dívida Ativa da União" open data (Procuradoria-Geral da Fazenda Nacional, quarterly):
 *      every company with federal debt in active collection — the exact consolidated amount per inscription,
 *      whether it's already in court (ajuizada), and the people named co-responsible (CORRESPONSAVEL).
 *   2. Receita Federal CNPJ open data (monthly): for those companies, the phone(s) the company registered with the
 *      federal tax authority, its trade name, address and status, and its partners with their legal qualification
 *      (Sócio-Administrador, Titular, Administrador…).
 *
 * A lead is written only when the company is active in the CNPJ register, owes at least MIN_BRL, and has a registered
 * phone. Run:  node --max-old-space-size=8192 scripts/brazil-import.mjs
 * Env: DATABASE_URL (required), MIN_BRL (default 200000), MAX_LEADS (default 20000), WORK_DIR (default ./.brazil)
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, existsSync, statSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const MIN_BRL = Number(process.env.MIN_BRL ?? 200_000);
const MAX_LEADS = Number(process.env.MAX_LEADS ?? 20_000);
const WORK = process.env.WORK_DIR ?? ".brazil";
const KEEP = process.env.KEEP_FILES === "1";
// TEST=1: a quick end-to-end check — the small FGTS debt file and one register file of each kind.
const TEST = process.env.TEST === "1";
const RFB_SHARE = "gn672Ad4CF8N6TK"; // the Receita Federal's public share (arquivos.receitafederal.gov.br)
const RFB_DAV = "https://arquivos.receitafederal.gov.br/public.php/webdav/Dados/Cadastros/CNPJ/";
const PGFN_PAGE = "https://www.gov.br/pgfn/pt-br/assuntos/divida-ativa-da-uniao/transparencia-fiscal-1/dados-abertos";
const SOURCE = "Receita Federal CNPJ register (Brazil)";

if (process.env.ENV_FILE) {
  for (const line of readFileSync(process.env.ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
mkdirSync(WORK, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- downloading and reading zips ----------

function run(cmd, args) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
    p.on("close", (c) => (c === 0 ? res() : rej(new Error(`${cmd} exited ${c}`))));
  });
}
async function remoteSize(url, auth) {
  const r = await fetch(url, { method: "HEAD", headers: auth ? { Authorization: "Basic " + Buffer.from(`${auth}:`).toString("base64") } : {} }).catch(() => null);
  return Number(r?.headers.get("content-length") ?? 0) || null;
}
async function download(url, file, auth) {
  const path = join(WORK, file);
  // Already downloaded in full (e.g. by the parallel prefetch, or an earlier run)? Use it.
  const size = await remoteSize(url, auth);
  if (size && existsSync(path) && statSync(path).size === size) return path;
  for (let i = 1; i <= 5; i++) {
    try {
      await run("curl", ["-sS", "-L", "--fail", "-C", "-", "--retry", "5", "--retry-delay", "10", ...(auth ? ["-u", `${auth}:`] : []), "-o", path, url]);
      return path;
    } catch (e) {
      log(`download ${file} attempt ${i} failed: ${e.message}`);
      if (i === 5) throw e;
      await new Promise((r) => setTimeout(r, 15_000 * i));
    }
  }
}
/** Every line of every file inside a zip (Latin-1, as the Brazilian files are). */
async function* zipLines(path) {
  const p = spawn("unzip", ["-p", path], { stdio: ["ignore", "pipe", "inherit"] });
  p.stdout.setEncoding("latin1");
  const rl = createInterface({ input: p.stdout, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}
const done = (path) => {
  if (!KEEP && existsSync(path)) unlinkSync(path);
};
const unq = (s) => (s ?? "").replace(/^"|"$/g, "").trim();
const cols = (line) => line.split(";").map(unq);

// ---------- 1. PGFN debts ----------

async function latestPgfnQuarter() {
  const html = await (await fetch(PGFN_PAGE)).text();
  const qs = [...html.matchAll(/dadosabertos\.pgfn\.gov\.br\/(\d{4}_trimestre_\d{2})\//g)].map((m) => m[1]);
  if (!qs.length) throw new Error("PGFN page: no quarterly files found");
  // The page can list a new quarter before all its files are published: use the newest one that is complete.
  for (const q of [...new Set(qs)].sort().reverse()) {
    const ok = await Promise.all(["Nao_Previdenciario", "Previdenciario", "FGTS"].map(async (k) => (await fetch(`https://dadosabertos.pgfn.gov.br/${q}/Dados_abertos_${k}.zip`, { method: "HEAD" }).catch(() => null))?.ok));
    if (ok.every(Boolean)) return q;
  }
  throw new Error("PGFN: no quarter has all three files");
}

const dateIso = (d) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const digitsOnly = (s) => String(s ?? "").replace(/\D/g, "");

async function readPgfn(quarter) {
  /** cnpj14 → aggregate */
  const debts = new Map();
  /** inscription number → co-responsible people (name) */
  const corresp = new Map();
  for (const kind of TEST ? ["FGTS"] : ["Nao_Previdenciario", "Previdenciario", "FGTS"]) {
    const path = await download(`https://dadosabertos.pgfn.gov.br/${quarter}/Dados_abertos_${kind}.zip`, `pgfn_${kind}.zip`);
    log(`PGFN ${kind}: reading`);
    let n = 0;
    for await (const line of zipLines(path)) {
      if (line.startsWith("CPF_CNPJ")) continue;
      const c = line.split(";");
      if (c.length < 13) continue;
      n++;
      // CPF_CNPJ;TIPO_PESSOA;TIPO_DEVEDOR;NOME_DEVEDOR;UF_DEVEDOR;UNIDADE_RESPONSAVEL;NUMERO_INSCRICAO;TIPO_SITUACAO_INSCRICAO;
      // SITUACAO_INSCRICAO;RECEITA_PRINCIPAL;DATA_INSCRICAO;INDICADOR_AJUIZADO;VALOR_CONSOLIDADO  (FGTS has the same first columns)
      const [doc, pessoa, tipo, nome, uf, unidade, insc, tipoSit, sit, receita, data, ajuizado, valor] = c;
      if (!/em cobran/i.test(tipoSit)) continue; // only debts actively being collected (not suspended / guaranteed / in instalments)
      if (tipo === "CORRESPONSAVEL") {
        if (/f[ií]sica/i.test(pessoa) && nome) {
          const a = corresp.get(insc) ?? [];
          if (a.length < 4 && !a.includes(nome)) a.push(nome);
          corresp.set(insc, a);
        }
        continue;
      }
      if (tipo !== "PRINCIPAL" || !/jur[ií]dica/i.test(pessoa)) continue;
      const cnpj = digitsOnly(doc);
      if (cnpj.length !== 14) continue;
      const v = Number(valor);
      if (!Number.isFinite(v) || v <= 0) continue;
      let d = debts.get(cnpj);
      if (!d) debts.set(cnpj, (d = { cnpj, name: nome, uf, total: 0, count: 0, inCourt: false, first: null, last: null, kinds: new Set(), ins: [] }));
      d.total += v;
      d.count++;
      if (/sim/i.test(ajuizado) || /ajuizada/i.test(sit)) d.inCourt = true;
      const iso = dateIso(data);
      if (iso && (!d.first || iso < d.first)) d.first = iso;
      if (iso && (!d.last || iso > d.last)) d.last = iso;
      d.kinds.add(kind === "Nao_Previdenciario" ? "tax" : kind === "Previdenciario" ? "social security" : "FGTS");
      if (v >= 1000) {
        d.ins.push({ n: insc, r: receita, d: iso, s: sit, a: /sim/i.test(ajuizado), v: Math.round(v * 100) / 100, k: kind, u: (unidade || "").trim() });
        if (d.ins.length > 12) {
          d.ins.sort((a, b) => b.v - a.v);
          d.ins.length = 8;
        }
      }
    }
    log(`PGFN ${kind}: ${n.toLocaleString()} rows; ${debts.size.toLocaleString()} companies so far`);
    done(path);
  }
  return { debts, corresp };
}

// ---------- 2. Receita Federal CNPJ register ----------

async function latestRfbMonth() {
  const r = await fetch(RFB_DAV, { method: "PROPFIND", headers: { Depth: "1", Authorization: "Basic " + Buffer.from(`${RFB_SHARE}:`).toString("base64") } });
  const xml = await r.text();
  const months = [...xml.matchAll(/CNPJ\/(\d{4}-\d{2})\//g)].map((m) => m[1]);
  if (!months.length) throw new Error("Receita Federal share: no monthly folders found");
  return [...new Set(months)].sort().pop();
}
async function rfbFile(month, name) {
  return download(`${RFB_DAV}${month}/${name}.zip`, `rfb_${name}.zip`, RFB_SHARE);
}
async function lookup(month, name) {
  const path = await rfbFile(month, name);
  const m = new Map();
  for await (const line of zipLines(path)) {
    const [k, v] = cols(line);
    if (k) m.set(k, v);
  }
  done(path);
  return m;
}

// ---------- phones ----------

/** "11" + "987654321" → { e164: "+5511987654321", mobile: true } — Brazilian mobiles have 9 digits starting with 9. */
function brPhone(ddd, num) {
  const d = digitsOnly(ddd).replace(/^0+/, "");
  const n = digitsOnly(num);
  if (d.length !== 2 || !(n.length === 8 || n.length === 9)) return null;
  if (/^(\d)\1+$/.test(n)) return null; // 00000000, 99999999…
  return { e164: `+55${d}${n}`, mobile: n.length === 9 && n.startsWith("9") };
}

// Partners who own the company (sócio, titular, empresário) vs those who only run it.
const OWNER_QUAL = /s[óo]cio|titular|empres[áa]rio|propriet/i;
const RANK = (q) => (/s[óo]cio-administrador|titular|empres[áa]rio/i.test(q) ? 0 : /s[óo]cio/i.test(q) ? 1 : /administrador|presidente|diretor/i.test(q) ? 2 : 3);
const cap = (s) => String(s ?? "").toLowerCase().replace(/(^|\s|-|')([a-zà-ú])/g, (m, a, b) => a + b.toUpperCase()).replace(/\s+/g, " ").trim();
const brl = (v) => "R$ " + v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCnpj = (c) => `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
const isoDate = (s) => (/^\d{8}$/.test(s ?? "") && s !== "00000000" ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null);

// ---------- main ----------

async function main() {
  const t0 = Date.now();
  const [quarter, month] = await Promise.all([latestPgfnQuarter(), latestRfbMonth()]);
  log(`PGFN quarter ${quarter}; Receita Federal CNPJ month ${month}; minimum ${brl(MIN_BRL)}; up to ${MAX_LEADS} leads`);

  // The government servers are slow per connection but serve different files side by side: fetch everything first.
  const files = [
    ...(TEST ? ["FGTS"] : ["Nao_Previdenciario", "Previdenciario", "FGTS"]).map((k) => () => download(`https://dadosabertos.pgfn.gov.br/${quarter}/Dados_abertos_${k}.zip`, `pgfn_${k}.zip`)),
    ...["Municipios", "Qualificacoes"].map((n) => () => rfbFile(month, n)),
    ...(TEST ? [1] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]).flatMap((i) => [() => rfbFile(month, `Estabelecimentos${i}`), () => rfbFile(month, `Socios${i}`)]),
  ];
  const PAR = Number(process.env.PARALLEL ?? 8);
  let next = 0, got = 0;
  await Promise.all(Array.from({ length: PAR }, async () => {
    while (next < files.length) {
      const f = files[next++];
      await f();
      log(`downloaded ${++got}/${files.length}`);
    }
  }));

  const { debts, corresp } = await readPgfn(quarter);
  // The biggest debtors first; take extra because some are inactive or have no registered phone.
  const candidates = [...debts.values()].filter((d) => d.total >= MIN_BRL).sort((a, b) => b.total - a.total).slice(0, MAX_LEADS * 3);
  debts.clear();
  const want = new Map(candidates.map((d) => [d.cnpj, d]));
  const bases = new Set(candidates.map((d) => d.cnpj.slice(0, 8)));
  log(`${candidates.length.toLocaleString()} companies owe at least ${brl(MIN_BRL)} in active collection`);

  const [municipios, quals] = await Promise.all([lookup(month, "Municipios"), lookup(month, "Qualificacoes")]);

  // Establishments: phones, trade name, status, address — only the debtor's own establishment (same full CNPJ).
  const estab = new Map();
  for (let i = TEST ? 1 : 0; i <= (TEST ? 1 : 9); i++) {
    const path = await rfbFile(month, `Estabelecimentos${i}`);
    for await (const line of zipLines(path)) {
      const base = line.slice(1, 9);
      if (!bases.has(base)) continue;
      const c = cols(line);
      const cnpj = c[0] + c[1] + c[2];
      if (!want.has(cnpj)) continue;
      // 1 básico 2 ordem 3 dv 4 matriz/filial 5 fantasia 6 situação 7 data situação 8 motivo 9 cidade ext 10 país
      // 11 início atividade 12 CNAE 13 CNAE sec 14 tipo logradouro 15 logradouro 16 número 17 complemento 18 bairro
      // 19 CEP 20 UF 21 município 22 DDD1 23 tel1 24 DDD2 25 tel2 26 DDD fax 27 fax 28 email 29 sit. especial 30 data
      estab.set(cnpj, {
        fantasia: c[4], situacao: c[5], situacaoDate: isoDate(c[6]), started: isoDate(c[10]), cnae: c[11],
        address: [c[13], c[14], c[15], c[16], c[17]].filter(Boolean).join(" ").replace(/\s+/g, " "), cep: c[18], uf: c[19], mun: c[20],
        phones: [brPhone(c[21], c[22]), brPhone(c[23], c[24])].filter(Boolean), special: c[28],
      });
    }
    log(`Estabelecimentos${i}: ${estab.size.toLocaleString()} debtor establishments found so far`);
    done(path);
  }

  // Partners (QSA) for those companies.
  const socios = new Map();
  for (let i = TEST ? 1 : 0; i <= (TEST ? 1 : 9); i++) {
    const path = await rfbFile(month, `Socios${i}`);
    for await (const line of zipLines(path)) {
      const base = line.slice(1, 9);
      if (!bases.has(base)) continue;
      // 1 básico 2 tipo (1 PJ, 2 PF, 3 estrangeiro) 3 nome 4 CPF/CNPJ (masked) 5 qualificação 6 entrada 7 país
      // 8 CPF representante 9 nome representante 10 qualificação representante 11 faixa etária
      const c = cols(line);
      if (c[1] !== "2" && c[1] !== "3") continue; // people only
      const a = socios.get(base) ?? [];
      if (a.length < 8) a.push({ name: cap(c[2]), qual: quals.get(c[4]) ?? `Qualificação ${c[4]}`, since: isoDate(c[5]) });
      socios.set(base, a);
    }
    log(`Socios${i}: partners for ${socios.size.toLocaleString()} companies so far`);
    done(path);
  }

  // Build the leads.
  const leads = [];
  let inactive = 0, noPhone = 0;
  for (const d of candidates) {
    const e = estab.get(d.cnpj);
    if (!e || e.situacao !== "02") { inactive++; continue; } // 02 = ATIVA
    const phone = e.phones.find((p) => p.mobile) ?? e.phones[0];
    if (!phone) { noPhone++; continue; }
    const partners = (socios.get(d.cnpj.slice(0, 8)) ?? []).sort((a, b) => RANK(a.qual) - RANK(b.qual));
    const who = partners[0] ?? null;
    const owner = Boolean(who && OWNER_QUAL.test(who.qual));
    const insc = d.ins.sort((a, b) => b.v - a.v).slice(0, 8).map((x) => ({ ...x, corresponsaveis: corresp.get(x.n) ?? [] }));
    const co = [...new Set(insc.flatMap((x) => x.corresponsaveis))].map(cap);
    const city = cap(municipios.get(e.mun) ?? "");
    const [first, ...rest] = (who?.name ?? "").split(" ");
    const filed = `${SOURCE} — CNPJ ${fmtCnpj(d.cnpj)}, ${month} edition`;
    leads.push({
      external_case_id: `pgfn:${d.cnpj}`,
      category: "tax",
      source: "pgfn",
      country: "BR",
      currency: "BRL",
      case_name: `PGFN Dívida Ativa da União — ${cap(d.name)}`,
      case_number: insc[0]?.n ?? null,
      company_name: cap(d.name),
      dba: e.fantasia ? cap(e.fantasia) : null,
      distress_type: d.inCourt ? "Federal debt in court collection (PGFN)" : "Federal debt in active collection (PGFN)",
      debt_amount: Math.round(d.total * 100) / 100,
      tax_debt: Math.round(d.total * 100) / 100,
      debt_amount_text: brl(d.total),
      creditor_summary: `União Federal (PGFN): ${d.count} inscription${d.count > 1 ? "s" : ""} — ${[...d.kinds].join(", ")}`,
      filing_date: d.first,
      figures_source: `PGFN — Dívida Ativa da União open data (${quarter.replace("_trimestre_", " Q").replace(/Q0/, "Q")})`,
      biz_city: city || null,
      biz_state: e.uf || d.uf || null,
      biz_address: [e.address, city, e.uf, e.cep && `CEP ${e.cep}`].filter(Boolean).join(", "),
      founder_full_name: who?.name ?? null,
      founder_first_name: who ? first : null,
      founder_last_name: who ? rest.pop() ?? null : null,
      founder_title: who ? `${who.qual} (Receita Federal CNPJ register)` : null,
      founder_source: who ? SOURCE : null,
      direct_mobile: phone.e164,
      phone_line_type: phone.mobile ? "mobile" : "landline",
      phone_source: SOURCE,
      phone_owner_match: owner ? "CONFIRMED" : "OFFICIAL",
      phone_note: `The company's own registered phone in the federal CNPJ register (${month})${who ? `; registered partner ${who.name}, ${who.qual}${who.since ? ` since ${who.since}` : ""}` : ""}`,
      gov_contact: { source: SOURCE, url: "https://solucoes.receita.fazenda.gov.br/Servicos/cnpjreva/Cnpjreva_Solicitacao.asp", id: `CNPJ ${fmtCnpj(d.cnpj)}`, name: who?.name ?? cap(d.name), title: who ? who.qual : "Company registration", phone: phone.e164, owner },
      cl_url: "https://www.listadevedores.pgfn.gov.br/",
      raw: {
        cnpj: d.cnpj, cnpj_fmt: fmtCnpj(d.cnpj), pgfn_quarter: quarter, rfb_month: month, in_court: d.inCourt, inscriptions_total: d.count,
        inscriptions: insc, corresponsaveis: co, partners, phones: e.phones.map((p) => p.e164), status_since: e.situacaoDate, started: e.started,
        cnae: e.cnae, special_status: e.special || null, filed,
      },
    });
    if (leads.length >= MAX_LEADS) break;
  }
  log(`${leads.length.toLocaleString()} leads with a registered phone (skipped ${inactive} inactive / not found, ${noPhone} without a phone)`);

  // Write to the database in batches.
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
  const c = await pool.connect();
  try {
    await c.query(`alter table nexgen.leads add column if not exists currency text not null default 'USD'`);
    const COLS = `external_case_id text, category text, source text, country text, currency text, case_name text, case_number text,
      company_name text, dba text, distress_type text, debt_amount numeric, tax_debt numeric, debt_amount_text text, creditor_summary text,
      filing_date date, figures_source text, biz_city text, biz_state text, biz_address text, founder_full_name text, founder_first_name text,
      founder_last_name text, founder_title text, founder_source text, direct_mobile text, phone_line_type text, phone_source text,
      phone_owner_match text, phone_note text, gov_contact jsonb, cl_url text, raw jsonb`;
    const names = COLS.split(",").map((s) => s.trim().split(" ")[0]);
    let written = 0;
    for (let i = 0; i < leads.length; i += 500) {
      const batch = leads.slice(i, i + 500);
      await c.query(
        `insert into nexgen.leads (${names.join(", ")}, status, gov_phone_checked_at, phone_checked_at, source_seen_at, details_checked_at)
         select ${names.join(", ")}, 'enriched', now(), now(), now(), now() from jsonb_to_recordset($1::jsonb) as x(${COLS})
         on conflict (external_case_id) do update set
           debt_amount = excluded.debt_amount, tax_debt = excluded.tax_debt, debt_amount_text = excluded.debt_amount_text,
           creditor_summary = excluded.creditor_summary, distress_type = excluded.distress_type, figures_source = excluded.figures_source,
           filing_date = excluded.filing_date, dba = excluded.dba, biz_city = excluded.biz_city, biz_state = excluded.biz_state,
           biz_address = excluded.biz_address, founder_full_name = excluded.founder_full_name, founder_first_name = excluded.founder_first_name,
           founder_last_name = excluded.founder_last_name, founder_title = excluded.founder_title, founder_source = excluded.founder_source,
           direct_mobile = excluded.direct_mobile, phone_line_type = excluded.phone_line_type, phone_source = excluded.phone_source,
           phone_owner_match = excluded.phone_owner_match, phone_note = excluded.phone_note, gov_contact = excluded.gov_contact,
           raw = excluded.raw, source_seen_at = now(), gov_phone_checked_at = now(), updated_at = now()`,
        [JSON.stringify(batch)],
      );
      written += batch.length;
    }
    await c.query(`insert into nexgen.runs (kind, ok, summary, detail) values ('ingest', true, $1, $2)`, [
      `Brazil: ${written} companies with federal debt (PGFN ${quarter}) and a phone registered with the Receita Federal (${month})`,
      JSON.stringify({ quarter, month, min_brl: MIN_BRL, candidates: candidates.length, inactive, no_phone: noPhone, minutes: Math.round((Date.now() - t0) / 60000) }),
    ]);
    log(`wrote ${written.toLocaleString()} leads in ${Math.round((Date.now() - t0) / 60000)} min`);
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
