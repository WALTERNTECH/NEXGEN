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
 *
 * Cleared debts. On a new quarter, leads from an earlier quarter that are no longer in active collection are marked
 * cleared (gone: paid or extinguished; or moved into an installment plan) or paid down, with the figures before and after.
 * MODE=cleared adds the companies that owed at least MIN_BRL in the previous quarter and have nothing left in active
 * collection in the latest one, as cleared leads, with their debts as they were.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, existsSync, statSync, unlinkSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const MIN_BRL = Number(process.env.MIN_BRL ?? 200_000);
const MAX_LEADS = Number(process.env.MAX_LEADS ?? 20_000);
const WORK = process.env.WORK_DIR ?? ".brazil";
const KEEP = process.env.KEEP_FILES === "1";
// TEST=1: a quick end-to-end check — the small FGTS debt file and one register file of each kind.
const TEST = process.env.TEST === "1";
const CLEARED = process.env.MODE === "cleared";
const KINDS = TEST ? ["FGTS"] : ["Nao_Previdenciario", "Previdenciario", "FGTS"];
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
  // Government servers drop connections and sometimes vanish for minutes: keep resuming for about 20 minutes.
  for (let i = 1; i <= 12; i++) {
    try {
      await run("curl", ["-sS", "-L", "--fail", "-C", "-", "--retry", "5", "--retry-delay", "10", ...(auth ? ["-u", `${auth}:`] : []), "-o", path, url]);
      return path;
    } catch (e) {
      log(`download ${file} attempt ${i} failed: ${e.message}`);
      if (i === 12) throw e;
      await new Promise((r) => setTimeout(r, Math.min(15_000 * i, 120_000)));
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

/** Quarters with all three files published, newest first. */
async function completeQuarters(n) {
  const html = await (await fetch(PGFN_PAGE)).text();
  const qs = [...new Set([...html.matchAll(/dadosabertos\.pgfn\.gov\.br\/(\d{4}_trimestre_\d{2})\//g)].map((m) => m[1]))].sort().reverse();
  const out = [];
  for (const q of qs) {
    const ok = await Promise.all(["Nao_Previdenciario", "Previdenciario", "FGTS"].map(async (k) => (await fetch(`https://dadosabertos.pgfn.gov.br/${q}/Dados_abertos_${k}.zip`, { method: "HEAD" }).catch(() => null))?.ok));
    if (ok.every(Boolean)) out.push(q);
    if (out.length >= n) return out;
  }
  throw new Error(`PGFN: fewer than ${n} complete quarters`);
}
const qLabel = (q) => q.replace("_trimestre_0", " Q").replace("_trimestre_", " Q");
const qEnd = (q) => {
  const [y, t] = q.split("_trimestre_");
  return `${y}-${["03-31", "06-30", "09-30", "12-31"][Number(t) - 1]}`;
};

const dateIso = (d) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const digitsOnly = (s) => String(s ?? "").replace(/\D/g, "");

/**
 * Lines of a zipped CSV that contain every pattern (fixed text, any case). grep does the filtering, which is far faster
 * than looking at all ~50 million rows in JavaScript.
 */
async function* zipGrep(path, patterns) {
  const file = path.replace(/\\/g, "/");
  const cmd = `unzip -p "${file}"` + patterns.map((p) => ` | LC_ALL=C grep -a -i -F -- "${p}"`).join("");
  const p = spawn("sh", ["-c", cmd], { stdio: ["ignore", "pipe", "inherit"] });
  p.stdout.setEncoding("latin1");
  const rl = createInterface({ input: p.stdout, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

const KIND_LABEL = { Nao_Previdenciario: "tax", Previdenciario: "social security", FGTS: "FGTS" };

/** Column positions by name: the three PGFN files don't share one layout (FGTS has two extra columns). */
async function pgfnHeader(path) {
  const file = path.replace(/\\/g, "/");
  const p = spawn("sh", ["-c", `unzip -p "${file}" | head -1`], { stdio: ["ignore", "pipe", "inherit"] });
  p.stdout.setEncoding("latin1");
  let out = "";
  for await (const chunk of p.stdout) out += chunk;
  const names = out.split(/\r?\n/)[0].split(";").map((x) => x.trim());
  const at = (...n) => {
    for (const x of n) {
      const i = names.indexOf(x);
      if (i >= 0) return i;
    }
    throw new Error(`PGFN header has no ${n.join("/")}: ${names.join(";")}`);
  };
  return {
    doc: at("CPF_CNPJ"), pessoa: at("TIPO_PESSOA"), tipo: at("TIPO_DEVEDOR"), nome: at("NOME_DEVEDOR"), uf: at("UF_DEVEDOR"),
    unidade: at("UNIDADE_RESPONSAVEL"), insc: at("NUMERO_INSCRICAO"), tipoSit: at("TIPO_SITUACAO_INSCRICAO"), sit: at("SITUACAO_INSCRICAO"),
    receita: at("RECEITA_PRINCIPAL", "TIPO_CREDITO"), data: at("DATA_INSCRICAO"), ajuizado: at("INDICADOR_AJUIZADO"), valor: at("VALOR_CONSOLIDADO"),
    width: names.length,
  };
}

/** One quarter's three files (the latest quarter keeps the plain names; an older one is named by quarter). */
async function pgfnFiles(quarter, latest) {
  const paths = {};
  const cols = {};
  for (const kind of KINDS) {
    paths[kind] = await download(`https://dadosabertos.pgfn.gov.br/${quarter}/Dados_abertos_${kind}.zip`, latest ? `pgfn_${kind}.zip` : `pgfn_${quarter}_${kind}.zip`);
    cols[kind] = await pgfnHeader(paths[kind]);
  }
  return { paths, cols };
}
const ACTIVE = ["EM COBRAN", ";PRINCIPAL;", ";PESSOA JUR"];
const grepCmd = (f, kind, pats) => `unzip -p "${f.paths[kind].replace(/\\/g, "/")}"` + pats.map((p) => ` | LC_ALL=C grep -a -i -F -- "${p}"`).join("");

/**
 * Pass 1 — awk totals every company's debts in active collection across the three files and hands over only the
 * companies (14-digit CNPJ) at or above the minimum. (22+ million rows: far too many to total in JavaScript.)
 */
async function totalsAtLeast(f, min) {
  const parts = KINDS.map((k) => `${grepCmd(f, k, ACTIVE)} | LC_ALL=C awk -F';' '{ print $${f.cols[k].doc + 1} ";" $${f.cols[k].valor + 1} }'`);
  const sumCmd = `( ${parts.join(" ; ")} ) | LC_ALL=C awk -F';' '{ s[$1] += $2 } END { for (k in s) if (s[k] >= ${min}) printf "%s;%.2f\\n", k, s[k] }'`;
  const totals = new Map();
  const p = spawn("sh", ["-c", sumCmd], { stdio: ["ignore", "pipe", "inherit"] });
  p.stdout.setEncoding("latin1");
  for await (const line of createInterface({ input: p.stdout, crlfDelay: Infinity })) {
    const i = line.lastIndexOf(";");
    if (i > 0 && digitsOnly(line.slice(0, i)).length === 14) totals.set(line.slice(0, i), Number(line.slice(i + 1)));
  }
  return totals;
}

/** Pass 2 — details for the given companies (CNPJ as in the file): name, state, dates, in-court flag, kinds, largest inscriptions. */
async function details(f, docs) {
  const debts = new Map([...docs].map((doc) => [doc, null]));
  for (const kind of KINDS) {
    const h = f.cols[kind];
    const p = spawn("sh", ["-c", grepCmd(f, kind, ACTIVE)], { stdio: ["ignore", "pipe", "inherit"] });
    p.stdout.setEncoding("latin1");
    let n = 0;
    for await (const line of createInterface({ input: p.stdout, crlfDelay: Infinity })) {
      const doc = line.slice(0, line.indexOf(";"));
      if (!debts.has(doc)) continue;
      const c = line.split(";");
      if (c.length < h.width) continue;
      const tipo = c[h.tipo], tipoSit = c[h.tipoSit], pessoa = c[h.pessoa];
      if (!/^principal$/i.test(tipo) || !/em cobran/i.test(tipoSit) || !/jur/i.test(pessoa)) continue;
      const v = Number(c[h.valor]);
      if (!Number.isFinite(v) || v <= 0) continue;
      n++;
      let d = debts.get(doc);
      if (!d) debts.set(doc, (d = { cnpj: digitsOnly(doc), name: c[h.nome], uf: c[h.uf], total: 0, count: 0, inCourt: false, first: null, last: null, kinds: [], ins: [] }));
      const sit = c[h.sit], ajuizado = c[h.ajuizado] ?? "";
      d.total += v;
      d.count++;
      const court = /^s/i.test(ajuizado) || /ajuizada/i.test(sit);
      if (court) d.inCourt = true;
      const iso = dateIso(c[h.data]);
      if (iso && (!d.first || iso < d.first)) d.first = iso;
      if (iso && (!d.last || iso > d.last)) d.last = iso;
      const k = KIND_LABEL[kind];
      if (!d.kinds.includes(k)) d.kinds.push(k);
      if (v >= 1000) {
        d.ins.push({ n: c[h.insc], r: c[h.receita], d: iso, s: sit, a: court, v: Math.round(v * 100) / 100, k: kind, u: (c[h.unidade] || "").trim() });
        if (d.ins.length > 12) {
          d.ins.sort((a, b) => b.v - a.v);
          d.ins.length = 8;
        }
      }
    }
    log(`PGFN ${kind}: ${n.toLocaleString()} debts read for the selected companies`);
  }
  const out = [...debts.values()].filter(Boolean).sort((a, b) => b.total - a.total);
  for (const d of out) {
    d.ins.sort((a, b) => b.v - a.v);
    if (d.ins.length > 8) d.ins.length = 8;
  }
  return out;
}

/**
 * Where the given companies (CNPJ as in the file) stand in a quarter: what is still in active collection, and the
 * other situations their debts are in now (Benefício Fiscal, Garantia, Suspenso por decisão judicial…). Absent = nothing.
 */
async function watchTotals(f, docs) {
  const wf = join(WORK, "watch.txt").replace(/\\/g, "/");
  writeFileSync(wf, [...docs].join("\n") + "\n");
  const out = new Map();
  for (const kind of KINDS) {
    const h = f.cols[kind];
    const D = h.doc + 1, T = h.tipo + 1, S = h.tipoSit + 1, V = h.valor + 1;
    const awk = `LC_ALL=C awk -F';' 'NR == FNR { w[$1] = 1; next } ($${D} in w) && tolower($${T}) ~ /principal/ { k = $${D}; seen[k] = 1; if (tolower($${S}) ~ /cobran/) a[k] += $${V}; else if (index(o[k], "|" $${S}) == 0) o[k] = o[k] "|" $${S} } END { for (k in seen) printf "%s;%.2f;%s\\n", k, a[k], o[k] }' "${wf}" -`;
    const p = spawn("sh", ["-c", `unzip -p "${f.paths[kind].replace(/\\/g, "/")}" | ${awk}`], { stdio: ["ignore", "pipe", "inherit"] });
    p.stdout.setEncoding("latin1");
    for await (const line of createInterface({ input: p.stdout, crlfDelay: Infinity })) {
      const [doc, total, other] = line.split(";");
      if (!doc) continue;
      const cur = out.get(doc) ?? { total: 0, other: new Set() };
      cur.total += Number(total) || 0;
      for (const o of String(other ?? "").split("|").map((x) => x.trim()).filter(Boolean)) cur.other.add(o);
      out.set(doc, cur);
    }
    log(`PGFN ${kind}: ${out.size.toLocaleString()} of ${docs.length ?? docs.size} companies still listed`);
  }
  return out;
}

/** Nothing left in active collection: why, from the situations the debts are in now. Null = not cleared (guaranteed or suspended). */
function clearedHow(now) {
  const other = [...(now?.other ?? [])].join(" | ");
  if (/benef|negocia|parcel/i.test(other)) return "installments";
  if (/garantia|suspens/i.test(other)) return null;
  return "gone";
}
const HOW_TEXT = {
  gone: "Its debts no longer appear at all: paid or extinguished.",
  installments: "Its debts now show under a tax benefit or installment agreement (Benefício Fiscal), out of active collection.",
};

/**
 * Companies (CNPJ, principal debtor) with debts in active collection, totalled per company; the biggest ones are kept
 * with their largest inscriptions and the people named co-liable on them. The result is saved next to the downloads,
 * so a restarted import goes straight to the next step.
 */
async function readPgfn(quarter) {
  const ck = join(WORK, `pgfn-${quarter}-${MIN_BRL}-${MAX_LEADS}.json`);
  if (existsSync(ck)) {
    const j = JSON.parse(readFileSync(ck, "utf8"));
    log(`PGFN: using the saved result (${j.candidates.length.toLocaleString()} companies)`);
    return j;
  }
  const f = await pgfnFiles(quarter, true);
  log("PGFN: totalling company debts");
  const totals = await totalsAtLeast(f, MIN_BRL);
  // The biggest debtors first; take extra because some are inactive or have no registered phone.
  const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_LEADS * 3);
  log(`${totals.size.toLocaleString()} companies owe at least ${brl(MIN_BRL)} in active collection; reading the largest ${top.length.toLocaleString()}`);
  totals.clear();
  const candidates = (await details(f, top.map(([doc]) => doc))).filter((d) => d.total >= MIN_BRL);

  // Pass 3 — people named co-liable (corresponsáveis) on those companies' inscriptions.
  const needed = new Set(candidates.flatMap((d) => d.ins.map((x) => x.n)));
  const corresp = {};
  for (const kind of KINDS) {
    const h = f.cols[kind];
    for await (const line of zipGrep(f.paths[kind], ["EM COBRAN", ";CORRESPONSAVEL;", ";PESSOA F"])) {
      const c = line.split(";");
      const insc = c[h.insc];
      const nome = c[h.nome];
      if (!needed.has(insc) || !nome) continue;
      const a = (corresp[insc] ??= []);
      if (a.length < 4 && !a.includes(nome)) a.push(nome);
    }
    log(`PGFN ${kind}: co-liable people read`);
  }
  writeFileSync(ck, JSON.stringify({ candidates, corresp }));
  log(`${candidates.length.toLocaleString()} companies owe at least ${brl(MIN_BRL)} in active collection`);
  return { candidates, corresp };
}

/**
 * MODE=cleared: companies that owed at least MIN_BRL in the previous quarter and have nothing left in active collection
 * in the latest one, with their debts as they were.
 */
async function readCleared(prev, quarter) {
  const ck = join(WORK, `cleared-${prev}-${quarter}-${MIN_BRL}-${MAX_LEADS}.json`);
  if (existsSync(ck)) {
    const j = JSON.parse(readFileSync(ck, "utf8"));
    log(`PGFN cleared: using the saved result (${j.candidates.length.toLocaleString()} companies)`);
    return j;
  }
  const fp = await pgfnFiles(prev, false);
  const fc = await pgfnFiles(quarter, true);
  log(`PGFN ${qLabel(prev)}: totalling company debts`);
  const before = await totalsAtLeast(fp, MIN_BRL);
  log(`${before.size.toLocaleString()} companies owed at least ${brl(MIN_BRL)} in ${qLabel(prev)}; looking them up in ${qLabel(quarter)}`);
  const now = await watchTotals(fc, [...before.keys()]);
  const gone = [...before.entries()]
    .filter(([doc]) => !((now.get(doc)?.total ?? 0) > 0) && clearedHow(now.get(doc)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_LEADS * 3);
  log(`${gone.length.toLocaleString()} of them have nothing left in active collection in ${qLabel(quarter)}`);
  const candidates = await details(fp, gone.map(([doc]) => doc));
  for (const d of candidates) {
    const n = now.get(fmtCnpj(d.cnpj));
    d.how = clearedHow(n);
    d.now = [...(n?.other ?? [])];
  }
  writeFileSync(ck, JSON.stringify({ candidates, corresp: {} }));
  return { candidates, corresp: {} };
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
  return upgradePhone({ e164: `+55${d}${n}`, mobile: n.length === 9 && n.startsWith("9") });
}

/**
 * The register keeps 8 digits per number. Under Anatel's national numbering rule every mobile gained a leading 9
 * (completed 2016); mobiles start 6–9 and landlines 2–5. So an 8-digit number starting 6–9 is a mobile in its old form:
 * today's number is 9 + those 8 digits. Landlines are left as they are.
 */
function upgradePhone(p) {
  if (!p) return p;
  const m = /^\+55(\d{2})(\d{8})$/.exec(p.e164);
  if (m && /^[6-9]/.test(m[2])) return { e164: `+55${m[1]}9${m[2]}`, mobile: true, upgraded: true, filed: p.e164 };
  return p;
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
  const [quarters, month] = await Promise.all([completeQuarters(CLEARED ? 2 : 1), latestRfbMonth()]);
  const [quarter, prev] = quarters;
  if (CLEARED) log(`Cleared debts: companies in PGFN ${qLabel(prev)} with nothing left in active collection in ${qLabel(quarter)}`);
  log(`PGFN quarter ${quarter}; Receita Federal CNPJ month ${month}; minimum ${brl(MIN_BRL)}; up to ${MAX_LEADS} leads`);

  // The government servers are slow per connection but serve different files side by side: fetch everything first.
  const files = [
    ...KINDS.map((k) => () => download(`https://dadosabertos.pgfn.gov.br/${quarter}/Dados_abertos_${k}.zip`, `pgfn_${k}.zip`)),
    ...(CLEARED ? KINDS.map((k) => () => download(`https://dadosabertos.pgfn.gov.br/${prev}/Dados_abertos_${k}.zip`, `pgfn_${prev}_${k}.zip`)) : []),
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

  const pg0 = CLEARED ? await readCleared(prev, quarter) : await readPgfn(quarter);
  // The quarter the figures come from.
  const figQ = CLEARED ? prev : quarter;
  const candidates = pg0.candidates;
  const corresp = new Map(Object.entries(pg0.corresp));
  const want = new Map(candidates.map((d) => [d.cnpj, d]));
  const bases = new Set(candidates.map((d) => d.cnpj.slice(0, 8)));

  const [municipios, quals] = await Promise.all([lookup(month, "Municipios"), lookup(month, "Qualificacoes")]);

  const rfbCk = join(WORK, `rfb-${month}-${CLEARED ? `cleared-${prev}-` : ""}${quarter}-${MIN_BRL}-${MAX_LEADS}.json`);
  let estab = new Map();
  let socios = new Map();
  if (existsSync(rfbCk)) {
    const j = JSON.parse(readFileSync(rfbCk, "utf8"));
    estab = new Map(Object.entries(j.estab));
    socios = new Map(Object.entries(j.socios));
    log(`Receita Federal: using the saved result (${estab.size.toLocaleString()} establishments)`);
  } else {
  // Establishments: phones, trade name, status, address — only the debtor's own establishment (same full CNPJ).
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

  writeFileSync(rfbCk, JSON.stringify({ estab: Object.fromEntries(estab), socios: Object.fromEntries(socios) }));
  }

  // Build the leads.
  const leads = [];
  let inactive = 0, noPhone = 0;
  for (const d of candidates) {
    const e = estab.get(d.cnpj);
    if (!e || e.situacao !== "02") { inactive++; continue; } // 02 = ATIVA
    e.phones = e.phones.map((p) => (p.upgraded ? p : upgradePhone(p)));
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
      distress_type: CLEARED ? "Federal debt cleared (PGFN)" : d.inCourt ? "Federal debt in court collection (PGFN)" : "Federal debt in active collection (PGFN)",
      debt_amount: Math.round(d.total * 100) / 100,
      tax_debt: Math.round(d.total * 100) / 100,
      debt_amount_text: brl(d.total),
      creditor_summary: `União Federal (PGFN): ${d.count} inscription${d.count > 1 ? "s" : ""} — ${[...d.kinds].join(", ")}`,
      filing_date: d.first,
      figures_source: `PGFN — Dívida Ativa da União open data (${qLabel(figQ)})`,
      ...(CLEARED
        ? {
            cleared_kind: d.how === "installments" ? "in_plan" : "paid_off",
            cleared_from: Math.round(d.total * 100) / 100,
            cleared_to: 0,
            cleared_seen_last: qEnd(prev),
            cleared_note: `Out of PGFN's active collection: ${brl(d.total)} across ${d.count} inscription${d.count > 1 ? "s" : ""} (${[...d.kinds].join(", ")}) in ${qLabel(prev)}; nothing left in active collection in ${qLabel(quarter)}. ${HOW_TEXT[d.how]}`,
          }
        : {}),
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
      phone_note: `The company's own registered phone in the federal CNPJ register (${month})${phone.upgraded ? `, filed as ${phone.filed} — a mobile written with 8 digits; shown with the leading 9 Anatel added to every mobile number` : ""}${who ? `; registered partner ${who.name}, ${who.qual}${who.since ? ` since ${who.since}` : ""}` : ""}`,
      gov_contact: { source: SOURCE, url: "https://solucoes.receita.fazenda.gov.br/Servicos/cnpjreva/Cnpjreva_Solicitacao.asp", id: `CNPJ ${fmtCnpj(d.cnpj)}`, name: who?.name ?? cap(d.name), title: who ? who.qual : "Company registration", phone: phone.e164, owner },
      cl_url: "https://www.listadevedores.pgfn.gov.br/",
      raw: {
        cnpj: d.cnpj, cnpj_fmt: fmtCnpj(d.cnpj), pgfn_quarter: figQ, rfb_month: month,
        ...(CLEARED ? { cleared: { from_quarter: prev, to_quarter: quarter, how: d.how, now: d.now } } : {}), in_court: d.inCourt, inscriptions_total: d.count,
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
    // The leads table (and its currency/country columns) is created by the app; this login may only write rows.
    const COLS = `external_case_id text, category text, source text, country text, currency text, case_name text, case_number text,
      company_name text, dba text, distress_type text, debt_amount numeric, tax_debt numeric, debt_amount_text text, creditor_summary text,
      filing_date date, figures_source text, biz_city text, biz_state text, biz_address text, founder_full_name text, founder_first_name text,
      founder_last_name text, founder_title text, founder_source text, direct_mobile text, phone_line_type text, phone_source text,
      phone_owner_match text, phone_note text, gov_contact jsonb, cl_url text, raw jsonb, cleared_kind text, cleared_from numeric,
      cleared_to numeric, cleared_seen_last timestamptz, cleared_note text`;
    const names = COLS.split(",").map((s) => s.trim().split(" ")[0]);
    let written = 0;
    for (let i = 0; i < leads.length; i += 500) {
      const batch = leads.slice(i, i + 500);
      await c.query(
        `insert into nexgen.leads (${names.join(", ")}, cleared_at, status, gov_phone_checked_at, phone_checked_at, source_seen_at, details_checked_at)
         select ${names.join(", ")}, case when cleared_kind is not null then now() end, 'enriched', now(), now(), now(), now() from jsonb_to_recordset($1::jsonb) as x(${COLS})
         on conflict (external_case_id) do ${CLEARED ? "nothing" : `update set
           debt_amount = excluded.debt_amount, tax_debt = excluded.tax_debt, debt_amount_text = excluded.debt_amount_text,
           creditor_summary = excluded.creditor_summary, distress_type = excluded.distress_type, figures_source = excluded.figures_source,
           filing_date = excluded.filing_date, dba = excluded.dba, biz_city = excluded.biz_city, biz_state = excluded.biz_state,
           biz_address = excluded.biz_address, founder_full_name = excluded.founder_full_name, founder_first_name = excluded.founder_first_name,
           founder_last_name = excluded.founder_last_name, founder_title = excluded.founder_title, founder_source = excluded.founder_source,
           direct_mobile = excluded.direct_mobile, phone_line_type = excluded.phone_line_type, phone_source = excluded.phone_source,
           phone_owner_match = excluded.phone_owner_match, phone_note = excluded.phone_note, gov_contact = excluded.gov_contact,
           raw = excluded.raw, source_seen_at = now(), gov_phone_checked_at = now(), updated_at = now(),
           cleared_at = null, cleared_kind = null, cleared_from = null, cleared_to = null, cleared_seen_last = null, cleared_note = null`}`,
        [JSON.stringify(batch)],
      );
      written += batch.length;
    }
    await c.query(`insert into nexgen.runs (kind, ok, summary, detail) values ('ingest', true, $1, $2)`, [
      CLEARED
        ? `Brazil: ${written} companies that cleared their federal debt (PGFN ${qLabel(prev)} → ${qLabel(quarter)}), with a phone registered with the Receita Federal (${month})`
        : `Brazil: ${written} companies with federal debt (PGFN ${quarter}) and a phone registered with the Receita Federal (${month})`,
      JSON.stringify({ quarter, month, min_brl: MIN_BRL, candidates: candidates.length, inactive, no_phone: noPhone, minutes: Math.round((Date.now() - t0) / 60000) }),
    ]);
    log(`wrote ${written.toLocaleString()} leads in ${Math.round((Date.now() - t0) / 60000)} min`);
    if (!CLEARED) await markStale(c, quarter);
  } finally {
    c.release();
    await pool.end();
  }
}

/**
 * Leads from an earlier quarter that this quarter's list didn't refresh: look each one up in this quarter's files. Nothing
 * left in active collection → cleared (gone, or in an installment plan); less than before → paid down.
 */
async function markStale(c, quarter) {
  const stale = (
    await c.query(
      `select id, raw->>'cnpj_fmt' as doc, coalesce(nullif(debt_amount, 0), tax_debt) as amount, raw->>'pgfn_quarter' as q, source_seen_at
       from nexgen.leads where source = 'pgfn' and cleared_at is null and coalesce(raw->>'pgfn_quarter', '') <> $1 and raw->>'cnpj_fmt' is not null`,
      [quarter],
    )
  ).rows;
  if (!stale.length) return;
  log(`${stale.length.toLocaleString()} leads from an earlier quarter: checking them in ${qLabel(quarter)}`);
  const now = await watchTotals(await pgfnFiles(quarter, true), stale.map((l) => l.doc));
  let cleared = 0, down = 0;
  for (const l of stale) {
    const before = Number(l.amount) || 0;
    const n = now.get(l.doc);
    const after = n?.total ?? 0;
    const was = l.q ? qLabel(l.q) : "the earlier list";
    let kind, note;
    if (after <= 0) {
      const how = clearedHow(n);
      if (!how) continue;
      kind = how === "installments" ? "in_plan" : "paid_off";
      note = `Out of PGFN's active collection: ${brl(before)} in ${was}; nothing left in active collection in ${qLabel(quarter)}. ${HOW_TEXT[how]}`;
      cleared++;
    } else if (after < before - 0.5) {
      kind = "paid_down";
      note = `Paid down: ${brl(before)} in active collection in ${was}, ${brl(after)} in ${qLabel(quarter)} (${brl(before - after)} less).`;
      down++;
    } else continue;
    await c.query(
      `update nexgen.leads set cleared_at = now(), cleared_kind = $2, cleared_from = $3, cleared_to = $4, cleared_seen_last = $5, cleared_note = $6 where id = $1`,
      [l.id, kind, before, Math.max(0, Math.round(after * 100) / 100), l.q ? qEnd(l.q) : l.source_seen_at, note],
    );
  }
  log(`${cleared} cleared, ${down} paid down since ${stale[0].q ? qLabel(stale[0].q) : "the earlier list"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
