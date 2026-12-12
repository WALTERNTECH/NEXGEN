/*
 * How close a company is to having its bank accounts frozen or its property seized or sold, from the stage its record
 * shows. A rank from the record, not a forecast: no record states a date for the next step.
 *
 * Shared by the server (it stores leads.urgency) and the browser (it shows the stage and what comes next).
 */

export interface UrgencyStage {
  score: number;
  label: string;
  /** What the law lets the creditor do next, from this stage. */
  next: string;
  tone: "red" | "amber" | "gray";
}

/**
 * Brazil: the stage of each PGFN inscription (SITUACAO_INSCRICAO), matched in this order (so "A SER AJUIZADA" and
 * "AJUIZADA EM PROCESSO DE NEGOCIACAO" are not read as a filed suit). Scores are unique.
 */
const PGFN_STAGES: (UrgencyStage & { like: string[] })[] = [
  { score: 100, like: ["%HASTA%"], label: "Auction scheduled", next: "Seized assets are set for public auction (hasta pública).", tone: "red" },
  { score: 95, like: ["%FALENCIA%"], label: "Bankruptcy decreed", next: "The court decreed bankruptcy; the assets go to the bankruptcy estate.", tone: "red" },
  { score: 92, like: ["%PENHORA REGULAR%", "%PENHORA EFETIVADA%"], label: "Assets seized", next: "Assets are already seized; the court can set them for public auction.", tone: "red" },
  { score: 90, like: ["%PENHORA%"], label: "Seizure requested", next: "PGFN asked the court to seize assets: bank accounts (SISBAJUD) or property.", tone: "red" },
  { score: 80, like: ["CITACAO%"], label: "Summoned in court", next: "Summoned in the tax enforcement suit: 5 days to pay or offer assets, then the bank accounts can be frozen (SISBAJUD).", tone: "red" },
  { score: 68, like: ["%RESCIN%", "RESCISAO%"], label: "Installment plan cancelled", next: "The installment plan was cancelled: the whole debt is back in collection and the court case goes on.", tone: "amber" },
  { score: 65, like: ["%SENTENCA%", "%EMBARGOS%", "%RECURSO%", "%PERICIA%", "%INTIMACAO%"], label: "Contesting in court", next: "The company is contesting the suit; once the court rules, seizure can follow.", tone: "amber" },
  { score: 12, like: ["%SISPAR%", "%NEGOCIA%", "%PARCELAMENTO PR%"], label: "Negotiating", next: "Negotiating with PGFN.", tone: "gray" },
  { score: 10, like: ["%SUSPEN%", "%SUB JUDICE%", "%DESISTENCIA%", "%CANCELAR%"], label: "Suspended", next: "Collection is suspended for now.", tone: "gray" },
  { score: 55, like: ["%A SER AJUIZADA%", "%PREPARADA PARA AJUIZAMENTO%", "%ENCAMINHADA PARA AJUIZAMENTO%", "PRE AJUIZAMENTO%", "%ANALISE PARA AJUIZAMENTO%"], label: "About to go to court", next: "Being prepared for a tax enforcement suit (execução fiscal).", tone: "amber" },
  { score: 60, like: ["%AJUIZADA%", "AJUIZAMENTO%", "AJUIZADA%", "%AJUIZAMENTO A SER PROSSEGUIDO%", "%DILIGENCIA%", "%PRECATORIA%"], label: "Tax enforcement suit filed", next: "Execução fiscal filed: the summons comes next, then a bank freeze if the debt is not paid or guaranteed.", tone: "amber" },
  { score: 50, like: ["%PROTEST%"], label: "Protested", next: "Protested at a notary: the company's credit is blocked.", tone: "amber" },
  { score: 20, like: ["%COBRAN%", "INSCRI%"], label: "In collection", next: "In collection by PGFN; a court suit is the next step.", tone: "gray" },
];

/** US and other sources: one stage per kind of record. */
const SOURCE_STAGES: (UrgencyStage & { where: string })[] = [
  { score: 72, where: `source like 'apify_ny%'`, label: "Tax warrant filed", next: "A New York tax warrant works as a judgment: the state can levy bank accounts and garnish income.", tone: "red" },
  { score: 52, where: `source = 'apify_fl_ftl'`, label: "Federal tax lien filed", next: "If it stays unpaid, the IRS can levy bank accounts after its final notice.", tone: "amber" },
  { score: 48, where: `source = 'cdtfa'`, label: "State tax lien filed", next: "CDTFA can levy bank accounts and seize property.", tone: "amber" },
  { score: 42, where: `source like 'tax\\_%'`, label: "On the state's delinquent list", next: "The state can levy bank accounts and garnish what the company is owed.", tone: "amber" },
  { score: 40, where: `source = 'courtlistener'`, label: "Lawsuit filed", next: "A judgment would let the creditor garnish bank accounts.", tone: "amber" },
  { score: 30, where: `source = 'sba'`, label: "Loan charged off", next: "Sent to the Treasury for collection: offsets and garnishment.", tone: "gray" },
];

export const URGENT_MIN = 70;

const ALL: UrgencyStage[] = [...PGFN_STAGES, ...SOURCE_STAGES].sort((a, b) => b.score - a.score);

export function urgencyStage(score: number | null | undefined): UrgencyStage | null {
  if (score == null || score <= 0) return null;
  return ALL.find((s) => s.score === score) ?? null;
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** SQL for a lead's score (0 = nothing to rank). */
export function urgencySql() {
  const ins = `case when jsonb_typeof(raw->'inscriptions') = 'array' then raw->'inscriptions' else '[]'::jsonb end`;
  const stage = `case ${PGFN_STAGES.map((s) => `when ${s.like.map((p) => `i->>'s' ilike ${lit(p)}`).join(" or ")} then ${s.score}`).join(" ")} else case when coalesce((i->>'a')::boolean, false) then 60 else 20 end end`;
  // Cleared companies are ranked too, by the furthest stage their debts reached (the Cleared page lists them by it).
  return `case when source = 'pgfn' then coalesce((select max(${stage}) from jsonb_array_elements(${ins}) i), 20)
    ${SOURCE_STAGES.map((s) => `when ${s.where} then ${s.score}`).join(" ")}
    else 0 end`;
}
