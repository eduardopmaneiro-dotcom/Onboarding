/**
 * Exportação estruturada (Excel) no vocabulário da Sólides — contingência quando a API não estiver
 * ativa e base para conferência. Uma aba por cadastro: Unidades, Departamentos (com gestor), Cargos,
 * Gestores, Colaboradores, Admissões e Desligamentos do período. O identificador da plataforma vai
 * em "externo_id", o mesmo usado pela API — reimportações não duplicam.
 */
import ExcelJS from "exceljs";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { maskedFromEnc, normalizeCpf, revealCpf } from "@/lib/cpf";
import { assertCan, type CurrentUser } from "@/lib/session";
import { getSetting } from "@/modules/settings/service";
import { ValidationError } from "@/modules/shared/errors";
import { CONTRACT_MAP, SHIFT_MAP, TERMINATION_MAP, brDate, departmentName } from "./mapping";

const BROWN = "FF5C3D1E", BEIGE = "FFF5EFE6";

function sheet(wb: ExcelJS.Workbook, name: string, cols: Array<[string, number]>, rows: unknown[][]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = cols.map(([header, width]) => ({ header, width }));
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BROWN } }; });
  for (const r of rows) ws.addRow(r);
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

export async function solidesExport(user: CurrentUser, opts: { from: string; to: string; fullCpf: boolean }) {
  assertCan(user, "integracoes.manage");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.from) || !/^\d{4}-\d{2}-\d{2}$/.test(opts.to) || opts.from > opts.to) throw new ValidationError("Período inválido");
  const sendSalary = await getSetting("integracao.solides.enviar_salario");
  const from = new Date(`${opts.from}T00:00:00-03:00`), to = new Date(`${opts.to}T23:59:59-03:00`);
  const [units, depts, positions, managers, emps, admissions, terminations] = await Promise.all([
    prisma.unit.findMany({ orderBy: { name: "asc" } }),
    prisma.department.findMany({ include: { unit: true, managers: { where: { active: true }, select: { name: true, email: true } } }, orderBy: [{ unit: { name: "asc" } }, { name: "asc" }] }),
    prisma.position.findMany({ where: { mergedIntoId: null }, include: { descriptions: { where: { status: "VIGENTE" }, take: 1 } }, orderBy: { title: "asc" } }),
    prisma.manager.findMany({ include: { department: { include: { unit: true } }, position: true, directSuperior: { select: { name: true } } }, orderBy: { name: "asc" } }),
    prisma.employee.findMany({ where: { status: { notIn: ["DESLIGADO", "PRE_ADMISSAO"] } }, include: { department: { include: { unit: true } }, position: true, manager: { select: { name: true } }, salaries: { orderBy: { effectiveFrom: "desc" }, take: 1 } }, orderBy: { fullName: "asc" } }),
    prisma.employee.findMany({ where: { admissionDate: { gte: from, lte: to } }, include: { department: { include: { unit: true } }, position: true }, orderBy: { admissionDate: "asc" } }),
    prisma.employee.findMany({ where: { status: "DESLIGADO", terminationDate: { gte: from, lte: to } }, include: { department: { include: { unit: true } }, position: true }, orderBy: { terminationDate: "asc" } }),
  ]);
  const cpf = (enc: string | null) => (!enc ? "" : opts.fullCpf ? normalizeCpf(revealCpf(enc)) : maskedFromEnc(enc));
  const d = (x: Date | null) => (x ? brDate(x) : "");

  const wb = new ExcelJS.Workbook();
  wb.creator = "Plataforma de RH Riale";
  wb.created = new Date();
  const info = wb.addWorksheet("Leia-me", { views: [{ showGridLines: false }] });
  info.columns = [{ width: 110 }];
  [
    "Exportação estruturada para a Sólides Gestão — Plataforma de RH Riale",
    `Gerado em ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} por ${user.name}. Admissões e desligamentos de ${brDate(opts.from)} a ${brDate(opts.to)}.`,
    "externo_id = identificador do registro na plataforma (o mesmo enviado pela API /externos). Use-o para vincular, nunca o altere.",
    "Colunas com nomes da API oficial (typeContract, workShift, formDismissal, decisionDismissal) já estão no vocabulário aceito pela Sólides.",
    opts.fullCpf ? "ATENÇÃO: este arquivo contém CPF completo — dado pessoal. Guarde em local restrito e apague após o uso (LGPD)." : "CPF mascarado. Para importar na Sólides, gere novamente com CPF completo.",
    sendSalary ? "Salário incluído (configuração integracao.solides.enviar_salario = sim)." : "Salário não incluído (configuração integracao.solides.enviar_salario = não).",
  ].forEach((t, i) => { const r = info.addRow([t]); if (i === 0) r.font = { bold: true, size: 14, color: { argb: BROWN } }; else r.alignment = { wrapText: true }; });
  info.getRow(5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: BEIGE } };

  sheet(wb, "Unidades", [["externo_id", 28], ["name", 30], ["ativa", 8]], units.map((u) => [u.id, u.name, u.active ? "sim" : "não"]));
  sheet(wb, "Departamentos", [["externo_id", 28], ["name", 40], ["unidade", 20], ["gestor(es)", 40], ["e-mail do gestor", 36], ["ativo", 8]],
    depts.map((x) => [x.id, departmentName({ name: x.name, unitName: x.unit.name }), x.unit.name, x.managers.map((m) => m.name).join(", "), x.managers.map((m) => m.email).join(", "), x.active ? "sim" : "não"]));
  sheet(wb, "Cargos", [["externo_id", 28], ["nome", 40], ["cbo", 12], ["nível", 8], ["descricao", 60], ["atividade", 80], ["ativo", 8]],
    positions.map((p) => [p.id, p.title, p.cbo ?? "", p.levelConfirmed ? p.level : "a definir", p.descriptions[0]?.objective ?? p.description ?? "", p.descriptions[0]?.responsibilities.join("; ") ?? "", p.active ? "sim" : "não"]));
  sheet(wb, "Gestores", [["nome", 32], ["e-mail", 34], ["cargo", 30], ["departamento (externo_id)", 28], ["departamento", 40], ["superior direto", 30], ["ativo", 8]],
    managers.map((m) => [m.name, m.email, m.position.title, m.departmentId, departmentName({ name: m.department.name, unitName: m.department.unit.name }), m.directSuperior?.name ?? "", m.active ? "sim" : "não"]));
  sheet(wb, "Colaboradores", [["externo_id", 28], ["name", 34], ["cpf", 16], ["email", 32], ["cellPhone", 16], ["registration", 12], ["typeContract", 16], ["workShift", 14], ["dateAdmission", 14], ["positionId", 28], ["cargo", 30], ["departamentId", 28], ["departamento", 36], ["unityId", 28], ["gestor", 28], ...(sendSalary ? [["salary", 12] as [string, number]] : [])],
    emps.map((e) => [e.id, e.fullName, cpf(e.cpfEnc), e.email ?? "", e.phone ?? "", e.internalId ?? "", CONTRACT_MAP[e.contractType] ?? "", e.shift ? SHIFT_MAP[e.shift] : "", d(e.admissionDate), e.positionId, e.position.title, e.departmentId, departmentName({ name: e.department.name, unitName: e.department.unit.name }), e.department.unitId, e.manager?.name ?? "", ...(sendSalary ? [Number(e.salaries[0]?.amount ?? e.baseSalary ?? 0) || ""] : [])]));
  sheet(wb, "Admissões", [["externo_id", 28], ["name", 34], ["cpf", 16], ["dateAdmission", 14], ["typeContract", 16], ["cargo", 30], ["departamento", 36], ["origem", 16]],
    admissions.map((e) => [e.id, e.fullName, cpf(e.cpfEnc), d(e.admissionDate), CONTRACT_MAP[e.contractType] ?? "", e.position.title, departmentName({ name: e.department.name, unitName: e.department.unit.name }), e.origin === "RECRUTAMENTO" ? "recrutamento" : "cadastro direto"]));
  sheet(wb, "Desligamentos", [["externo_id", 28], ["name", 34], ["cpf", 16], ["dateDismissal", 14], ["formDismissal", 30], ["decisionDismissal", 16], ["cargo", 30], ["departamento", 36], ["pendência", 40]],
    terminations.map((e) => {
      const m = e.terminationType ? TERMINATION_MAP[e.terminationType] : null;
      return [e.id, e.fullName, cpf(e.cpfEnc), d(e.terminationDate), m?.form ?? "", m?.decision ?? "", e.position.title, departmentName({ name: e.department.name, unitName: e.department.unit.name }), m ? "" : "Tipo \"Outro\": classificar antes de enviar"];
    }));

  await recordAudit({ entityType: "Integration", entityId: "SOLIDES", action: "EXPORT", actorId: user.id, actorRole: user.role, newValue: { kind: "exportacao_estruturada", from: opts.from, to: opts.to, fullCpf: opts.fullCpf, colaboradores: emps.length } });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
