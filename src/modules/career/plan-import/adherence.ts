/**
 * Aderência do quadro atual às faixas do Plano de Carreira (funções puras).
 * Compara o salário-base vigente de cada colaborador com a faixa da banda do cargo na categoria da
 * unidade. É diagnóstico: não altera salário de ninguém.
 *
 * Regras (explícitas para não inventar):
 *  - PJ fica fora da comparação: honorário não é salário CLT e não se compara com a faixa.
 *  - Cargo sem correspondência no plano, ou que recebeu bandas diferentes, fica "sem faixa" com o motivo.
 *  - Posição de rede usa a faixa única impressa nos exemplares; as demais, a faixa da categoria da unidade.
 *  - Jornada parcial NÃO é ajustada: o plano não informa a jornada de referência das faixas. A linha é
 *    sinalizada para o RH conferir a proporcionalidade.
 *  - Custo anual = mensal × 13⅓ (12 salários + 13º + ⅓ de férias); estágio × 12 (bolsa, sem 13º). Encargos só com alíquota cadastrada
 *    para a unidade (CLT e aprendiz); sem alíquota, o custo com encargos fica em branco.
 */
import type { PlanBand, PlanBandCode, PlanTitle } from "./parse";

export const ANNUAL_FACTOR = 13 + 1 / 3;
export const annualFactor = (contractType: string) => (contractType === "ESTAGIO" ? 12 : ANNUAL_FACTOR);
export const FULL_TIME_HOURS = 44;

export type AdherenceStatus = "ABAIXO" | "DENTRO" | "ACIMA" | "SEM_FAIXA" | "SEM_SALARIO" | "FORA_ESCOPO";
export const ADHERENCE_LABEL: Record<AdherenceStatus, string> = {
  ABAIXO: "Abaixo do piso", DENTRO: "Dentro da faixa", ACIMA: "Acima do teto", SEM_FAIXA: "Sem faixa no plano", SEM_SALARIO: "Sem salário cadastrado", FORA_ESCOPO: "Fora da comparação (PJ)",
};

export type AdherenceEmployee = {
  id: string; name: string; internalId: string | null;
  unitId: string; unitName: string; department: string;
  positionId: string; positionTitle: string;
  contractType: string; weeklyHours: number | null;
  salary: number | null;
};
export type AdherenceContext = {
  /** unidade da plataforma → faixas da unidade no plano */
  unitBands: Map<string, { planUnit: string; category: string | null; bands: PlanBand[] }>;
  /** cargo do catálogo → cargos do plano que correspondem a ele */
  titlesByPosition: Map<string, PlanTitle[]>;
  /** soma das alíquotas de encargos (%) da unidade para o tipo de contrato; null = sem alíquota cadastrada */
  chargePct: (unitId: string, contractType: string) => number | null;
};
export type AdherenceRow = AdherenceEmployee & {
  status: AdherenceStatus;
  reason: string;
  band: PlanBandCode | null;
  planTitle: string | null;
  area: string | null;
  min: number | null;
  max: number | null;
  rangeScope: "UNIDADE" | "REDE" | null;
  penetration: number | null; // % do caminho entre piso e teto
  gapMonthly: number; // quanto falta para o piso (abaixo)
  excessMonthly: number; // quanto passa do teto (acima)
  gapAnnual: number;
  gapAnnualWithCharges: number | null;
  flags: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function classifyEmployee(e: AdherenceEmployee, ctx: AdherenceContext): AdherenceRow {
  const base: AdherenceRow = {
    ...e, status: "SEM_FAIXA", reason: "", band: null, planTitle: null, area: null, min: null, max: null, rangeScope: null,
    penetration: null, gapMonthly: 0, excessMonthly: 0, gapAnnual: 0, gapAnnualWithCharges: null, flags: [],
  };
  if (e.contractType === "PJ") return { ...base, status: "FORA_ESCOPO", reason: "Contrato PJ: honorário não se compara com faixa salarial CLT" };

  const titles = ctx.titlesByPosition.get(e.positionId) ?? [];
  if (!titles.length) return { ...base, reason: "Cargo sem correspondência no plano de carreira" };
  const bands = [...new Set(titles.map((t) => t.band))];
  if (bands.length > 1) return { ...base, reason: `Cargo corresponde a bandas diferentes no plano (${titles.map((t) => `${t.title} ${t.band}`).join("; ")}) — decida a correspondência` };
  const t = titles[0];
  const out: AdherenceRow = { ...base, band: t.band, planTitle: titles.map((x) => x.title).join(" / "), area: t.area };

  const unit = ctx.unitBands.get(e.unitId);
  let range: { min: number; max: number } | null = null;
  if (t.network) { range = t.network; out.rangeScope = "REDE"; }
  else if (unit) {
    const b = unit.bands.find((x) => x.band === t.band);
    if (b) { range = { min: b.min, max: b.max }; out.rangeScope = "UNIDADE"; }
  }
  if (!range) return { ...out, status: "SEM_FAIXA", reason: unit ? `Faixa da banda ${t.band} não informada para ${unit.planUnit}` : `Unidade ${e.unitName} não está no plano` };
  out.min = range.min;
  out.max = range.max;

  if (unit && !t.network && !titles.some((x) => x.units.includes(unit.planUnit))) out.flags.push(`O plano não prevê este cargo na estrutura de ${unit.planUnit}`);
  if (e.weeklyHours && e.weeklyHours < FULL_TIME_HOURS && e.contractType !== "APRENDIZ" && e.contractType !== "ESTAGIO") out.flags.push(`Jornada de ${e.weeklyHours}h — conferir proporcionalidade (o plano não informa a jornada de referência)`);
  if (e.contractType === "APRENDIZ" && t.band !== "N0") out.flags.push("Aprendiz em cargo fora da banda de formação (N0)");

  if (e.salary === null) return { ...out, status: "SEM_SALARIO", reason: "Salário-base não cadastrado" };
  out.penetration = range.max > range.min ? Math.round(((e.salary - range.min) / (range.max - range.min)) * 1000) / 10 : null;
  if (e.salary < range.min) {
    out.status = "ABAIXO";
    out.gapMonthly = r2(range.min - e.salary);
    out.gapAnnual = r2(out.gapMonthly * annualFactor(e.contractType));
    const payroll = e.contractType === "CLT" || e.contractType === "APRENDIZ" || e.contractType === "TEMPORARIO";
    const pct = payroll ? ctx.chargePct(e.unitId, e.contractType) : null;
    out.gapAnnualWithCharges = !payroll ? out.gapAnnual : pct === null ? null : r2(out.gapAnnual * (1 + pct / 100));
    out.reason = `Faltam ${out.gapMonthly.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} por mês para o piso`;
  } else if (e.salary > range.max) {
    out.status = "ACIMA";
    out.excessMonthly = r2(e.salary - range.max);
    out.reason = "Acima do teto: sem reajuste por mérito até a faixa alcançar (não há redução salarial)";
  } else {
    out.status = "DENTRO";
    out.reason = "";
  }
  return out;
}

export type AdherenceGroup = {
  key: string;
  total: number;
  counts: Record<AdherenceStatus, number>;
  gapMonthly: number;
  gapAnnual: number;
  /** null quando alguma linha abaixo do piso não tem alíquota de encargos cadastrada */
  gapAnnualWithCharges: number | null;
  excessMonthly: number;
};

export function summarize(rows: AdherenceRow[], keyOf: (r: AdherenceRow) => string): AdherenceGroup[] {
  const map = new Map<string, AdherenceGroup>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = map.get(k) ?? { key: k, total: 0, counts: { ABAIXO: 0, DENTRO: 0, ACIMA: 0, SEM_FAIXA: 0, SEM_SALARIO: 0, FORA_ESCOPO: 0 }, gapMonthly: 0, gapAnnual: 0, gapAnnualWithCharges: 0, excessMonthly: 0 };
    g.total++;
    g.counts[r.status]++;
    g.gapMonthly = r2(g.gapMonthly + r.gapMonthly);
    g.gapAnnual = r2(g.gapAnnual + r.gapAnnual);
    if (r.status === "ABAIXO") g.gapAnnualWithCharges = g.gapAnnualWithCharges === null || r.gapAnnualWithCharges === null ? null : r2(g.gapAnnualWithCharges + r.gapAnnualWithCharges);
    g.excessMonthly = r2(g.excessMonthly + r.excessMonthly);
    map.set(k, g);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}
