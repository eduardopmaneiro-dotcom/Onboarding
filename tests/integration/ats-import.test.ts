/**
 * Importação das vagas do ATS da Sólides contra o PostgreSQL real (requer `npm run db:seed:demo`).
 * Planilha sintética no formato da exportação (nenhum dado real): sugestões, pendências, decisões
 * do RH, vínculo com vaga já aberta, histórico, reimportação sem duplicar e permissões.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { prisma } from "../../src/lib/prisma";
import { asUser } from "../../prisma/demo-recruitment";
import { addDays, localToDate, todayKey } from "../../src/lib/datetime";
import { commitAtsBatch, getAtsBatch, saveAtsDecisions, uploadAtsJobs } from "../../src/modules/integrations/solides/ats-import";
import { ATS_SYSTEM } from "../../src/modules/integrations/solides/ats-rules";
import { toPublicError } from "../../src/modules/shared/errors";

const HEAD = ["Código Sólides", "Título/Cargo", "Unidade", "Departamento", "Gestor responsável", "Quantidade de posições", "Status", "Data de abertura", "Salário previsto", "Escala/turno", "Tipo de contrato", "URL da vaga"];
const BASE = 900000000 + Math.floor(Math.random() * 90000000);
const C = (i: number) => String(BASE + i);
const status = (e: unknown) => toPublicError(e).status;
type U = Awaited<ReturnType<typeof asUser>>;
let rh: U, gestor: U;
let unitId = "", deptRecepcao = "", posMensageiro = "";

async function xlsx(rows: unknown[][], head = HEAD) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Vagas");
  ws.addRow(head);
  for (const r of rows) ws.addRow(r);
  return new File([Buffer.from(await wb.xlsx.writeBuffer())], "Vagas_Solides.xlsx");
}
const row = (i: number, title: string, unit: string, dept: string, st: string, extra: Partial<{ contract: string; salary: string; hc: number; shift: string; managers: string }> = {}) =>
  [Number(C(i)), title, unit, dept, extra.managers ?? "", extra.hc ?? 1, st, "13/11/2025", extra.salary ?? "R$ 2.098,15", extra.shift ?? "Integral", extra.contract ?? "CLT", `https://exemplo.vagas.solides.com.br/vaga/${C(i)}`];

before(async () => {
  [rh, gestor] = await Promise.all([asUser(prisma, "rh@rialehoteis.com.br"), asUser(prisma, "marina.souza@rialehoteis.com.br")]);
  unitId = (await prisma.unit.findFirstOrThrow({ where: { name: "Vilamar" } })).id;
  deptRecepcao = (await prisma.department.findFirstOrThrow({ where: { unitId, name: "Recepção" } })).id;
  posMensageiro = (await prisma.position.findUniqueOrThrow({ where: { title: "Mensageiro" } })).id;
});
after(() => prisma.$disconnect());

test("Planilha fora do formato é recusada; gestor não importa", async () => {
  await assert.rejects(uploadAtsJobs(rh, await xlsx([[1, "x"]], HEAD.slice(0, 5))), /Colunas ausentes/);
  await assert.rejects(uploadAtsJobs(gestor, await xlsx([row(0, "Mensageiro", "Vilamar", "Recepcao", "Atrasado")])), (e) => status(e) === 403);
});

let batchId = "";
let existingJob = "";

test("Prévia: sugere correspondências, deixa pendente o que não tem equivalente e acusa vaga já aberta", async () => {
  // vaga aberta já cadastrada na plataforma (mesmo cargo e departamento de uma linha aberta)
  existingJob = (await prisma.jobOpening.create({ data: { code: `ATS-${BASE}`, positionId: posMensageiro, departmentId: deptRecepcao, status: "ABERTA", openedAt: localToDate(addDays(todayKey(), -10)) } })).id;
  const file = await xlsx([
    row(1, "Mensageiro", "Vilamar", "Recepcao", "Atrasado", { managers: "Pessoa Fictícia" }),           // duplicata → pendente
    row(2, "Garçom - Restaurante Fictício", "Vilamar", "Restaurante", "Em andamento", { shift: "Noite", hc: 2 }),
    row(3, "Assistente de Hospedagem (Auditoria)", "Vilamar", "hospedagem", "Concluída", { salary: "R$ 2.709,69 até R$ 3.030,50" }),
    row(4, "Cozinheiro (a)", "Vilamar", "Cozinha", "Cancelada", { contract: "" }),                       // contrato em branco
    row(5, "Cargo Inexistente Zeta", "Vilamar", "Eventos", "Em andamento"),                              // cargo + depto pendentes
    row(6, "Barman", "", "Restaurante", "Em andamento"),                                                 // unidade em branco
    [Number(C(7)), "Barman", "Vilamar", "Restaurante", "", 1, "Rascunho", "31/02/2025", "", "", "CLT", ""], // erros
  ]);
  batchId = (await uploadAtsJobs(rh, file)).id;
  const { plans, decisions } = await getAtsBatch(rh, batchId);
  const by = Object.fromEntries(plans.map((p) => [p.row.code, p]));
  assert.equal(by[C(1)].action, "PENDENTE");
  assert.match(by[C(1)].reasons[0], /Já existe vaga aberta/);
  assert.equal(by[C(2)].action, "CRIAR");
  assert.equal(by[C(3)].action, "CRIAR");
  assert.equal(by[C(4)].action, "PENDENTE");
  assert.ok(by[C(4)].reasons.some((r) => /contrato/i.test(r)));
  assert.ok(by[C(5)].reasons.some((r) => /Cargo/.test(r)) && by[C(5)].reasons.some((r) => /Eventos/.test(r)));
  assert.ok(by[C(6)].reasons.some((r) => /Unidade em branco/.test(r)));
  assert.equal(by[C(7)].action, "ERRO");
  assert.equal(decisions.contracts[""], "", "contrato em branco não é adivinhado");
});

test("Decisões do RH resolvem pendências; importação grava vagas abertas e históricas ligadas ao código da Sólides", async () => {
  const cozinha = await prisma.department.findFirstOrThrow({ where: { unitId, name: "A&B — Cozinha" } });
  await saveAtsDecisions(rh, batchId, {
    contracts: { "": "CLT" },
    rows: { [C(1)]: `vincular:${existingJob}`, [C(5)]: "ignorar", [C(6)]: "ignorar" },
  });
  const before = await prisma.jobOpening.count();
  const c = await commitAtsBatch(rh, batchId);
  assert.equal(c.CRIAR, 3);
  assert.equal(c.VINCULAR, 1);
  assert.equal(c.IGNORAR, 2);
  assert.equal(c.ERRO, 1);
  assert.equal(await prisma.jobOpening.count(), before + 3);

  const link = async (i: number) => prisma.externalLink.findFirstOrThrow({ where: { system: ATS_SYSTEM, entityType: "JobOpening", externalId: C(i) } });
  assert.equal((await link(1)).entityId, existingJob, "vinculada à vaga que já existia, sem duplicar");
  const garcom = await prisma.jobOpening.findUniqueOrThrow({ where: { id: (await link(2)).entityId }, include: { position: true } });
  assert.equal(garcom.status, "ABERTA");
  assert.equal(garcom.isHistorical, false);
  assert.equal(garcom.headcount, 2);
  assert.equal(garcom.shift, "NOTURNO");
  assert.equal(Number(garcom.expectedSalary), 2098.15);
  assert.equal(garcom.position.title, "Garçom");
  assert.ok(garcom.position.aliases.includes("Garçom - Restaurante Fictício"), "título da Sólides vira apelido do cargo");
  assert.match(garcom.description ?? "", new RegExp(`vaga ${C(2)}`));
  const hosp = await prisma.jobOpening.findUniqueOrThrow({ where: { id: (await link(3)).entityId } });
  assert.equal(hosp.status, "ENCERRADA");
  assert.equal(hosp.isHistorical, true);
  assert.equal(hosp.expectedSalary, null, "faixa salarial não vira valor único");
  assert.equal(hosp.closedAt, null, "data de fechamento não informada não é inventada");
  assert.equal(hosp.shift, null, "'Integral' não é turno");
  const coz = await prisma.jobOpening.findUniqueOrThrow({ where: { id: (await link(4)).entityId } });
  assert.equal(coz.status, "CANCELADA");
  assert.equal(coz.departmentId, cozinha.id);
  assert.ok(await prisma.auditLog.findFirst({ where: { entityType: "JobImport", entityId: batchId, action: "UPDATE" } }));
  await assert.rejects(commitAtsBatch(rh, batchId), /encerrada/);
});

test("Reimportação não duplica e acompanha a Sólides (vaga concluída lá é fechada aqui)", async () => {
  const file = await xlsx([
    row(2, "Garçom - Restaurante Fictício", "Vilamar", "Restaurante", "Concluída", { shift: "Noite", hc: 2 }),
    row(3, "Assistente de Hospedagem (Auditoria)", "Vilamar", "hospedagem", "Concluída", { salary: "R$ 2.709,69 até R$ 3.030,50" }),
  ]);
  const id = (await uploadAtsJobs(rh, file)).id;
  const { plans } = await getAtsBatch(rh, id);
  assert.deepEqual(plans.map((p) => p.action), ["ATUALIZAR", "SEM_MUDANCA"]);
  const before = await prisma.jobOpening.count();
  await commitAtsBatch(rh, id);
  assert.equal(await prisma.jobOpening.count(), before);
  const garcom = await prisma.jobOpening.findUniqueOrThrow({ where: { id: (await prisma.externalLink.findFirstOrThrow({ where: { system: ATS_SYSTEM, externalId: C(2) } })).entityId } });
  assert.equal(garcom.status, "ENCERRADA");
  assert.ok(garcom.closedAt);
});
