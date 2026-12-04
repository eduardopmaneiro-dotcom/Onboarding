/** Plano de Carreira — leitura dos exemplares, consolidação e aderência (funções puras, dados sintéticos). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { consolidatePlans, parseMinMonths, parsePlanHtml, parseRange, splitTitles, type PlanTitle } from "../../src/modules/career/plan-import/parse";
import { classifyEmployee, summarize, ANNUAL_FACTOR, type AdherenceContext, type AdherenceEmployee } from "../../src/modules/career/plan-import/adherence";
import { BANDS_A, BANDS_B, fakePlanHtml, type FakeDoc } from "../fixtures/career-plan";

const GOV_A: FakeDoc = {
  unit: "Unidade Alfa", area: "Governança", category: "A", bands: BANDS_A,
  own: [
    { band: "N1", label: "Auxiliar de Governança · Auxiliar de Serviços Gerais", pill: "p-aqui", range: BANDS_A.N1 },
    { band: "N2", label: "Assistente de Governança", pill: "p-aqui", range: BANDS_A.N2, time: "12 meses em N1" },
    { band: "N4", label: "Assistente de Governança Sênior", pill: "p-fut", time: "18 meses em N3" },
    { band: "N5", label: "Supervisor(a) de Andar Jr · Pleno · Sênior", pill: "p-aqui", range: BANDS_A.N5, time: "18 meses em N4 + Escola de Liderança" },
    { band: "N6", label: "Gerente de Área", pill: "p-rede", range: BANDS_A.N6, time: "24 meses em N5" },
  ],
};
const GOV_B: FakeDoc = {
  ...GOV_A, unit: "Unidade Beta", category: "B", bands: BANDS_B,
  own: [
    { band: "N1", label: "Auxiliar de Governança · Auxiliar de Serviços Gerais", pill: "p-aqui", range: BANDS_B.N1 },
    // degrau que só existe na outra unidade mostra a faixa de lá — não é divergência
    { band: "N2", label: "Assistente de Governança", pill: "p-fora", pillText: "hoje só em Unidade Alfa", range: BANDS_A.N2, time: "12 meses em N1" },
    { band: "N4", label: "Assistente de Governança Sênior", pill: "p-fut", time: "18 meses em N3" },
    { band: "N5", label: "Supervisor(a) de Andar Jr · Pleno · Sênior", pill: "p-aqui", range: BANDS_B.N5, time: "18 meses em N4 + Escola de Liderança" },
    { band: "N6", label: "Gerente de Área", pill: "p-rede", range: BANDS_A.N6, time: "24 meses em N5" },
  ],
  others: [{ area: "Cozinha", steps: [{ band: "N1", label: "Auxiliar de Cozinha", pill: "p-aqui", range: BANDS_B.N1 }] }],
};
const COZ_A: FakeDoc = {
  unit: "Unidade Alfa", area: "Cozinha", category: "A", bands: BANDS_A,
  own: [
    { band: "N1", label: "Auxiliar de Cozinha", pill: "p-aqui", range: BANDS_A.N1 },
    { band: "N2", label: "Ajudante de Cozinha", pill: "p-aqui", range: BANDS_A.N2, time: "12 meses em N1" },
  ],
};

test("Textos: faixa, tempo mínimo e cargos agrupados no degrau", () => {
  assert.deepEqual(parseRange("R$ 1.880 a R$ 2.298"), [1880, 2298]);
  assert.deepEqual(parseRange("7.500 a 12.000"), [7500, 12000]);
  assert.equal(parseRange("a definir"), null);
  assert.equal(parseMinMonths("12 meses em N1"), 12);
  assert.equal(parseMinMonths("24 meses em gerência de área, ou 36 meses em N5"), 24);
  assert.equal(parseMinMonths("—"), null);
  assert.equal(parseMinMonths("12 meses na função anterior ou conclusão do programa"), 12);
  assert.deepEqual(splitTitles("Supervisor(a) de Andar Jr · Pleno · Sênior · Supervisor(a) de Áreas Públicas"), ["Supervisor(a) de Andar Jr", "Supervisor(a) de Andar Pleno", "Supervisor(a) de Andar Sênior", "Supervisor(a) de Áreas Públicas"]);
  assert.deepEqual(splitTitles("Especialidade — Marceneiro · Pintor de Manutenção"), ["Marceneiro", "Pintor de Manutenção"]);
  assert.deepEqual(splitTitles("Garçom / Garçonete"), ["Garçom / Garçonete"]);
});

test("Exemplar: unidade, área, categoria, 8 faixas e degraus da trilha (seção 6 sem faixa é ignorada)", () => {
  const d = parsePlanHtml("a.html", fakePlanHtml(GOV_A));
  assert.equal(d.unit, "Unidade Alfa");
  assert.equal(d.area, "Governança");
  assert.equal(d.category, "A");
  assert.equal(d.bands.length, 8);
  assert.deepEqual(d.bands.find((b) => b.band === "N7"), { band: "N7", name: "Nome N7", min: 7600, max: 12100 });
  assert.equal(d.steps.length, 5);
  const n2 = d.steps.find((s) => s.band === "N2")!;
  assert.equal(n2.minMonths, 12);
  assert.equal(n2.education, "Ensino médio completo");
  assert.equal(n2.status, "AQUI");
  assert.match(n2.mastery, /sem supervisão/);
  assert.deepEqual(d.warnings, []);
  assert.ok(parsePlanHtml("x.html", "<html><p>outro documento</p></html>").warnings.length >= 2);
});

test("Consolidação: faixas por unidade, posição de rede, degrau de outra unidade sem falso conflito, requisito impossível", () => {
  const c = consolidatePlans([GOV_A, GOV_B, COZ_A].map((d, i) => parsePlanHtml(`d${i}.html`, fakePlanHtml(d))));
  assert.deepEqual(c.units.map((u) => `${u.name}:${u.category}`), ["Unidade Alfa:A", "Unidade Beta:B"]);
  assert.deepEqual(c.conflicts, []);
  const gov = c.areas.find((a) => a.name === "Governança")!;
  assert.deepEqual(gov.steps.map((s) => s.band), ["N1", "N2", "N4", "N5", "N6"]);
  assert.deepEqual(gov.steps.find((s) => s.band === "N2")!.statusByUnit, { "Unidade Alfa": "AQUI", "Unidade Beta": "FORA" });
  const t = (x: string) => c.titles.find((y) => y.title === x)!;
  assert.deepEqual(t("Gerente de Área").network, { min: 4600, max: 6900 });
  assert.equal(t("Assistente de Governança Sênior").future, true);
  assert.deepEqual(t("Assistente de Governança").units, ["Unidade Alfa"]);
  assert.equal(t("Supervisor(a) de Andar Pleno").band, "N5");
  assert.equal(t("Ajudante de Cozinha").band, "N2");
  assert.ok(c.warnings.some((w) => /Supervisor\(a\) de Andar.*N4 desta trilha ainda não existe/.test(w)), "18 meses em N4 inexistente");
});

test("Consolidação: divergência real entre exemplares vira conflito (nada é escolhido sozinho)", () => {
  const wrong: FakeDoc = { ...GOV_A, area: "Cozinha", bands: { ...BANDS_A, N3: [2700, 3500] }, own: [{ band: "N1", label: "Auxiliar de Cozinha", pill: "p-aqui", range: [2000, 2500] }] };
  const c = consolidatePlans([GOV_A, wrong].map((d, i) => parsePlanHtml(`d${i}.html`, fakePlanHtml(d))));
  assert.ok(c.conflicts.some((x) => /Unidade Alfa, banda N3/.test(x)));
  assert.ok(c.conflicts.some((x) => /Auxiliar de Cozinha \(N1\) mostra 2\.000–2\.500/.test(x)));
});

const title = (t: Partial<PlanTitle> & { title: string; band: PlanTitle["band"] }): PlanTitle => ({ area: "Governança", label: t.title, future: false, network: null, units: ["Unidade Alfa"], ...t });
const ctx = (titles: Record<string, PlanTitle[]>, pct: number | null = 30): AdherenceContext => ({
  unitBands: new Map([["u-alfa", { planUnit: "Unidade Alfa", category: "A", bands: Object.entries(BANDS_A).map(([band, [min, max]]) => ({ band: band as PlanTitle["band"], name: band, min, max })) }]]),
  titlesByPosition: new Map(Object.entries(titles)),
  chargePct: () => pct,
});
const emp = (o: Partial<AdherenceEmployee>): AdherenceEmployee => ({ id: "e", name: "Pessoa Fictícia", internalId: null, unitId: "u-alfa", unitName: "Unidade Alfa", department: "Governança", positionId: "p1", positionTitle: "Auxiliar", contractType: "CLT", weeklyHours: 44, salary: 2100, ...o });

test("Aderência: abaixo, dentro, acima, PJ, sem faixa, banda em conflito, jornada parcial e estágio", () => {
  const c = ctx({ p1: [title({ title: "Auxiliar de Governança", band: "N1" })], p2: [title({ title: "Gerente de Área", band: "N6", network: { min: 4600, max: 6900 } })], p3: [title({ title: "Auxiliar de Cozinha", band: "N1", area: "Cozinha" }), title({ title: "Ajudante de Cozinha", band: "N2", area: "Cozinha" })] });
  const below = classifyEmployee(emp({ salary: 1900 }), c);
  assert.equal(below.status, "ABAIXO");
  assert.equal(below.gapMonthly, 100);
  assert.equal(below.gapAnnual, Math.round(100 * ANNUAL_FACTOR * 100) / 100);
  assert.equal(below.gapAnnualWithCharges, Math.round(below.gapAnnual * 1.3 * 100) / 100);
  const inside = classifyEmployee(emp({ salary: 2200 }), c);
  assert.equal(inside.status, "DENTRO");
  assert.equal(inside.penetration, 50);
  const above = classifyEmployee(emp({ positionId: "p2", salary: 7000 }), c);
  assert.equal(above.status, "ACIMA");
  assert.equal(above.rangeScope, "REDE");
  assert.equal(above.excessMonthly, 100);
  assert.equal(classifyEmployee(emp({ contractType: "PJ" }), c).status, "FORA_ESCOPO");
  assert.equal(classifyEmployee(emp({ positionId: "px" }), c).status, "SEM_FAIXA");
  const conflict = classifyEmployee(emp({ positionId: "p3" }), c);
  assert.equal(conflict.status, "SEM_FAIXA");
  assert.match(conflict.reason, /bandas diferentes/);
  assert.equal(classifyEmployee(emp({ salary: null }), c).status, "SEM_SALARIO");
  assert.equal(classifyEmployee(emp({ unitId: "u-x", unitName: "Outra" }), c).reason, "Unidade Outra não está no plano");
  const partial = classifyEmployee(emp({ weeklyHours: 36, salary: 1900 }), c);
  assert.equal(partial.status, "ABAIXO", "jornada parcial não é ajustada sozinha");
  assert.ok(partial.flags.some((f) => /36h/.test(f)));
  const intern = classifyEmployee(emp({ contractType: "ESTAGIO", salary: 1900 }), c);
  assert.equal(intern.gapAnnual, 1200);
  assert.equal(intern.gapAnnualWithCharges, 1200, "estágio sem encargos de folha");
  assert.equal(classifyEmployee(emp({ salary: 1900 }), ctx({ p1: [title({ title: "Auxiliar de Governança", band: "N1" })] }, null)).gapAnnualWithCharges, null, "sem alíquota cadastrada: em branco");
  const notHere = classifyEmployee(emp({ positionId: "p4" }), ctx({ p4: [title({ title: "Encarregado", band: "N1", units: ["Unidade Beta"] })] }));
  assert.ok(notHere.flags.some((f) => /não prevê este cargo/.test(f)));
});

test("Aderência: agregados somam as linhas e ficam sem total com encargos quando falta alíquota", () => {
  const a = ctx({ p1: [title({ title: "Auxiliar de Governança", band: "N1" })] });
  const rows = [classifyEmployee(emp({ salary: 1900 }), a), classifyEmployee(emp({ salary: 1950 }), a), classifyEmployee(emp({ salary: 2200 }), a)];
  const [g] = summarize(rows, () => "Total");
  assert.equal(g.total, 3);
  assert.equal(g.counts.ABAIXO, 2);
  assert.equal(g.gapMonthly, 150);
  const noRate = classifyEmployee(emp({ salary: 1900 }), ctx({ p1: [title({ title: "Auxiliar de Governança", band: "N1" })] }, null));
  assert.equal(summarize([...rows, noRate], () => "T")[0].gapAnnualWithCharges, null);
});
