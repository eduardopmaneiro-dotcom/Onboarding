/**
 * Importação do Plano de Carreira contra o PostgreSQL real (requer `npm run db:seed:demo`).
 * Exemplares SINTÉTICOS no formato dos documentos do RH e colaboradores fictícios criados aqui.
 * Cobre: leitura do .zip, sugestões, conflito de banda, aderência com escopo, permissões, aplicação
 * (tabela salarial com vigência futura, trilhas em rascunho) e garantia de que nenhum salário muda.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { prisma } from "../../src/lib/prisma";
import { asUser } from "../../prisma/demo-recruitment";
import { localToDate } from "../../src/lib/datetime";
import { toPublicError } from "../../src/modules/shared/errors";
import { adherenceReport, adherenceWorkbook, applyCareerPlan, getCareerPlan, saveCareerPlanDecisions, uploadCareerPlan } from "../../src/modules/career/plan-import/service";
import { BANDS_A, BANDS_B, fakePlanHtml, type FakeDoc } from "../fixtures/career-plan";

const TAG = `PlanoTeste${Math.floor(Math.random() * 1e6)}`;
const status = (e: unknown) => toPublicError(e).status;
type U = Awaited<ReturnType<typeof asUser>>;
let admin: U, rh: U, rhBrisa: U, gestor: U;
const UNITS: Array<[string, string, Record<string, [number, number]>]> = [["Brisa Barra", "A", BANDS_A], ["Imperial", "B", BANDS_B], ["Vilamar", "B", BANDS_B]];
const pos: Record<string, string> = {};
const emp: Record<string, string> = {};
let planId = "";

function docs(): FakeDoc[] {
  const out: FakeDoc[] = [];
  for (const [unit, category, bands] of UNITS) {
    out.push({ unit, category, bands, area: "A&B — Salão", own: [
      { band: "N2", label: "Garçom / Garçonete", pill: "p-aqui", range: bands.N2 },
      { band: "N4", label: "Chefe de Fila", pill: "p-aqui", range: bands.N4, time: "18 meses em N2" },
      { band: "N5", label: "Maître", pill: "p-aqui", range: bands.N5, time: "18 meses em N4" },
    ] });
    out.push({ unit, category, bands, area: "Recepção e Portaria", own: [
      { band: "N1", label: "Mensageiro", pill: "p-aqui", range: bands.N1 },
      { band: "N4", label: "Assistente de Hospedagem Sênior", pill: "p-fut", time: "18 meses em N3" },
      { band: "N5", label: "Supervisor(a) de Recepção", pill: "p-aqui", range: bands.N5, time: "18 meses em N4" },
    ] });
  }
  out.push({ unit: "Imperial", category: "B", bands: BANDS_B, area: "A&B — Cozinha", own: [
    { band: "N1", label: "Auxiliar de Cozinha", pill: "p-aqui", range: BANDS_B.N1 },
    { band: "N2", label: "Ajudante de Cozinha", pill: "p-aqui", range: BANDS_B.N2, time: "12 meses em N1" },
  ] });
  return out;
}

async function zipFile() {
  const z = new JSZip();
  docs().forEach((d, i) => z.file(`Planos/${d.unit}/Plano_${i}.html`, fakePlanHtml(d)));
  z.file("Planos/Imperial/Plano_0.docx", "não lido");
  return new File([new Uint8Array(await z.generateAsync({ type: "uint8array" }))], "Planos_por_area.zip");
}

before(async () => {
  [admin, rh, rhBrisa, gestor] = await Promise.all(["admin@rialehoteis.com.br", "rh@rialehoteis.com.br", "rh.brisabarra@rialehoteis.com.br", "marina.souza@rialehoteis.com.br"].map((e) => asUser(prisma, e)));
  for (const t of ["Garçom", "Chefe de Fila", "Maître", "Auxiliar de Cozinha", "Mensageiro", "Supervisor de Recepção"]) pos[t] = (await prisma.position.findFirstOrThrow({ where: { title: t } })).id;
  const imperial = await prisma.unit.findUniqueOrThrow({ where: { name: "Imperial" } });
  const salao = await prisma.department.findFirstOrThrow({ where: { unitId: imperial.id, name: "A&B — Salão" } });
  const coz = await prisma.department.findFirstOrThrow({ where: { unitId: imperial.id, name: "A&B — Cozinha" } });
  const mk = async (k: string, positionId: string, departmentId: string, baseSalary: number, contractType: "CLT" | "PJ" = "CLT") =>
    (emp[k] = (await prisma.employee.create({ data: { fullName: `${TAG} ${k}`, positionId, departmentId, baseSalary, contractType, weeklyHours: 44, status: "ATIVO", admissionDate: localToDate("2024-01-10") } })).id);
  await mk("abaixo", pos["Garçom"], salao.id, 2000);
  await mk("dentro", pos["Garçom"], salao.id, 2300);
  await mk("acima", pos["Maître"], salao.id, 5000);
  await mk("pj", pos["Garçom"], salao.id, 9000, "PJ");
  await mk("conflito", pos["Auxiliar de Cozinha"], coz.id, 1700);
});

after(async () => {
  const ids = Object.values(emp);
  await prisma.employee.deleteMany({ where: { id: { in: ids } } });
  const b = planId ? await prisma.careerPlanImport.findUnique({ where: { id: planId } }) : null;
  if (b) {
    await prisma.careerPath.deleteMany({ where: { sourceRef: { contains: b.sha256.slice(0, 12) } } });
    await prisma.positionSalary.deleteMany({ where: { effectiveFrom: localToDate("2099-01-01") } });
    await prisma.careerPlanImport.delete({ where: { id: planId } });
  }
  await prisma.$disconnect();
});

test("Envio: só RH/Admin; .zip lido (docx ignorado), unidades e cargos sugeridos, requisito impossível apontado", async () => {
  await assert.rejects(uploadCareerPlan(gestor, [await zipFile()]), (e) => status(e) === 403);
  await assert.rejects(uploadCareerPlan(rh, [new File([Buffer.from("x")], "nada.pdf")]), /Nenhum exemplar/);
  planId = (await uploadCareerPlan(rh, [await zipFile()])).id;
  const { plan, decisions: d } = await getCareerPlan(rh, planId);
  assert.equal(plan.files.length, 7);
  assert.deepEqual(plan.conflicts, []);
  assert.ok(plan.warnings.some((w) => /docx/.test(w)), "arquivo .docx listado como ignorado");
  assert.ok(plan.warnings.some((w) => /Supervisor\(a\) de Recepção.*N4/.test(w)));
  assert.deepEqual(plan.units.map((u) => u.category), ["A", "B", "B"]);
  assert.ok(Object.values(d.units).every(Boolean), "unidades sugeridas pelo nome");
  assert.equal(d.positions["Garçom / Garçonete"], pos["Garçom"]);
  assert.equal(d.positions["Supervisor(a) de Recepção"], pos["Supervisor de Recepção"]);
  assert.equal(d.positions["Maître"], pos["Maître"]);
  assert.ok(!("Assistente de Hospedagem Sênior" in d.positions), "degrau que ainda não existe não pede correspondência");
});

test("Correspondência em conflito: Auxiliar (N1) e Ajudante (N2) no mesmo cargo ficam bloqueados, não escolhidos", async () => {
  await saveCareerPlanDecisions(rh, planId, { positions: { "Ajudante de Cozinha": pos["Auxiliar de Cozinha"] } });
  const { mappings } = await getCareerPlan(rh, planId);
  const aux = mappings.find((m) => m.positionId === pos["Auxiliar de Cozinha"])!;
  assert.match(aux.conflict ?? "", /bandas diferentes/);
});

test("Aderência: piso/teto da categoria da unidade, PJ fora, conflito sem faixa; RH de unidade vê só a sua unidade", async () => {
  const r = await adherenceReport(rh, planId);
  const by = (k: string) => r.rows.find((x) => x.id === emp[k])!;
  assert.equal(by("abaixo").status, "ABAIXO");
  assert.equal(by("abaixo").min, BANDS_B.N2[0]);
  assert.equal(by("abaixo").gapMonthly, BANDS_B.N2[0] - 2000);
  assert.equal(by("dentro").status, "DENTRO");
  assert.equal(by("acima").status, "ACIMA");
  assert.equal(by("acima").excessMonthly, 5000 - BANDS_B.N5[1]);
  assert.equal(by("pj").status, "FORA_ESCOPO");
  assert.equal(by("conflito").status, "SEM_FAIXA");
  const imperial = r.byUnit.find((g) => g.key === "Imperial")!;
  assert.ok(imperial.counts.ABAIXO >= 1 && imperial.gapMonthly >= 100);
  const brisa = await adherenceReport(rhBrisa, planId);
  assert.ok(!brisa.rows.some((x) => Object.values(emp).includes(x.id)), "RH da Brisa não vê salários do Imperial");
  assert.ok(brisa.rows.every((x) => x.unitName === "Brisa Barra"));
  const xlsx = await adherenceWorkbook(rh, planId);
  assert.ok(xlsx.length > 1000);
  assert.ok(await prisma.auditLog.findFirst({ where: { entityType: "CareerPlanImport", entityId: planId, action: "UPDATE" } }), "exportação auditada");
});

test("Aplicação: só Admin; faixas com vigência, trilhas em rascunho, conflito de fora e nenhum salário alterado", async () => {
  await assert.rejects(applyCareerPlan(rh, planId, { effectiveFrom: "2099-01-01", levels: true, salaries: true, paths: true }), (e) => status(e) === 403);
  const before = await prisma.employee.findMany({ where: { id: { in: Object.values(emp) } }, select: { id: true, baseSalary: true } });
  const salaryRows = await prisma.employeeSalary.count();
  const s = await applyCareerPlan(admin, planId, { effectiveFrom: "2099-01-01", levels: true, salaries: true, paths: true });

  const imperial = await prisma.unit.findUniqueOrThrow({ where: { name: "Imperial" } });
  const brisa = await prisma.unit.findUniqueOrThrow({ where: { name: "Brisa Barra" } });
  const row = (positionId: string, unitId: string) => prisma.positionSalary.findFirst({ where: { positionId, unitId, effectiveFrom: localToDate("2099-01-01") } });
  const g = await row(pos["Garçom"], imperial.id);
  assert.deepEqual([Number(g!.minSalary), Number(g!.maxSalary), Number(g!.baseSalary)], [BANDS_B.N2[0], BANDS_B.N2[1], BANDS_B.N2[0]]);
  assert.equal(Number((await row(pos["Garçom"], brisa.id))!.minSalary), BANDS_A.N2[0], "categoria A na Brisa");
  assert.equal(await row(pos["Auxiliar de Cozinha"], imperial.id), null, "cargo em conflito não recebe faixa");
  assert.ok(s.blocked.some((b) => /Auxiliar de Cozinha/.test(b)));

  const salao = await prisma.careerPath.findFirstOrThrow({ where: { name: "A&B — Salão — Plano de Carreira" }, include: { steps: { orderBy: { order: "asc" }, include: { position: true } } } });
  assert.equal(salao.status, "RASCUNHO");
  assert.deepEqual(salao.steps.map((x) => x.position.title), ["Garçom", "Chefe de Fila", "Maître"]);
  assert.deepEqual(salao.steps.map((x) => x.minMonths), [null, 18, 18]);
  assert.ok(salao.steps[1].requirements.some((x) => /Tempo mínimo: 18 meses em N2/.test(x)));
  const rec = s.paths.find((p) => p.name.startsWith("Recepção"))!;
  assert.equal(rec.steps, 2);
  assert.ok(rec.skipped.some((x) => /ainda não existe/.test(x)));
  assert.ok(s.paths.some((p) => p.name === "A&B — Cozinha" && p.steps === 0), "trilha com um degrau só não é criada");

  const after = await prisma.employee.findMany({ where: { id: { in: Object.values(emp) } }, select: { id: true, baseSalary: true } });
  assert.deepEqual(after.map((x) => [x.id, Number(x.baseSalary)]).sort(), before.map((x) => [x.id, Number(x.baseSalary)]).sort());
  assert.equal(await prisma.employeeSalary.count(), salaryRows, "nenhum registro de salário criado");
  assert.ok(await prisma.auditLog.findFirst({ where: { entityType: "CareerPlanImport", entityId: planId, action: "APPROVE" } }));
  await assert.rejects(applyCareerPlan(admin, planId, { effectiveFrom: "2099-01-01", levels: true, salaries: true, paths: true }), /encerrada/);
});
