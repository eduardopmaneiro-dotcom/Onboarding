/**
 * Importação das vagas do ATS da Sólides (planilha exportada pelo RH).
 *  1. Envio: a planilha é lida e as linhas ficam guardadas no lote (nada é gravado nas vagas).
 *  2. Correspondências: unidade, departamento, cargo e tipo de contrato — sugeridas pelas regras e
 *     confirmadas pelo RH. O que não tiver correspondência fica pendente (a linha não entra).
 *  3. Prévia linha a linha: criar, vincular a uma vaga já cadastrada, atualizar (reimportação),
 *     sem mudança, pendente ou erro.
 *  4. Aplicar: grava, liga cada vaga ao código da Sólides (ExternalLink SOLIDES_ATS) e audita.
 * Reimportar a mesma planilha (ou uma exportação mais nova) não duplica: a vaga é achada pelo código.
 */
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import type { ContractType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { localToDate } from "@/lib/datetime";
import { assertCan, type CurrentUser } from "@/lib/session";
import { NotFoundError, ValidationError } from "@/modules/shared/errors";
import { nextJobCode } from "@/modules/recruitment/jobs";
import { positionKey } from "@/modules/quality/service";
import {
  ATS_CONTRACT, ATS_DEPARTMENT, ATS_SHIFT, ATS_STATUS, ATS_SYSTEM, importedDescription, mapHeaders, parseRow, plain, suggestPosition, type AtsRow,
} from "./ats-rules";

const MAX_BYTES = 5 * 1024 * 1024;
const OPEN = ["RASCUNHO", "AGUARDANDO_APROVACAO", "ABERTA", "PAUSADA"] as const;

/** Escolhas do RH. Chaves: texto da planilha (unidade, contrato, cargo) e "unidadeId|texto" (departamento). */
export type AtsDecisions = {
  units: Record<string, string>;
  departments: Record<string, string>;
  positions: Record<string, string>; // positionId | "NEW" | ""
  newTitles: Record<string, string>;
  contracts: Record<string, string>; // ContractType | ""
  rows: Record<string, string>; // código → "auto" | "criar" | "ignorar" | "vincular:<jobId>"
};
const emptyDecisions = (): AtsDecisions => ({ units: {}, departments: {}, positions: {}, newTitles: {}, contracts: {}, rows: {} });

export type RowAction = "CRIAR" | "VINCULAR" | "ATUALIZAR" | "SEM_MUDANCA" | "PENDENTE" | "ERRO" | "IGNORAR";
export type RowPlan = {
  row: AtsRow;
  action: RowAction;
  reasons: string[];
  unitId: string | null;
  departmentId: string | null;
  positionId: string | null; // "NEW" quando o RH pediu cargo novo
  contract: ContractType | null;
  managerId: string | null;
  linkedJob: { id: string; code: string; status: string } | null; // já vinculada à Sólides
  duplicates: Array<{ id: string; code: string; status: string; openedAt: Date | null }>;
  changes: string[];
};

// ───────────────────────── leitura ─────────────────────────

export async function readAtsWorkbook(buf: Buffer): Promise<AtsRow[]> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw new ValidationError("Arquivo não é uma planilha Excel (.xlsx) válida"); }
  const ws = wb.worksheets.find((w) => w.rowCount > 1) ?? wb.worksheets[0];
  if (!ws) throw new ValidationError("Planilha vazia");
  const header = (ws.getRow(1).values as unknown[]).slice(1);
  const { index, missing } = mapHeaders(header);
  if (missing.length) throw new ValidationError(`A planilha não está no formato da exportação de vagas da Sólides. Colunas ausentes: ${missing.join(", ")}`);
  const rows: AtsRow[] = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const cells = (r.values as unknown[]).slice(1);
    if (cells.every((c) => c === null || c === undefined || String(c).trim() === "")) return;
    rows.push(parseRow(n, cells, index));
  });
  if (!rows.length) throw new ValidationError("Nenhuma vaga na planilha");
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (!r.code) continue;
    if (seen.has(r.code)) r.errors.push(`Código ${r.code} repetido na planilha (linha ${seen.get(r.code)})`);
    else seen.set(r.code, r.line);
  }
  return rows;
}

export async function uploadAtsJobs(user: CurrentUser, file: File) {
  assertCan(user, "importacao.executar");
  if (!file || file.size === 0) throw new ValidationError("Selecione a planilha exportada da Sólides");
  if (file.size > MAX_BYTES) throw new ValidationError("Arquivo maior que 5 MB");
  if (!/\.xlsx$/i.test(file.name)) throw new ValidationError("Envie o arquivo .xlsx exportado da Sólides");
  const buf = Buffer.from(await file.arrayBuffer());
  const rows = await readAtsWorkbook(buf);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const batch = await prisma.jobImport.create({ data: { fileName: file.name.slice(0, 200), sha256, rows: rows as unknown as Prisma.InputJsonValue, createdById: user.id } });
  await prisma.jobImport.update({ where: { id: batch.id }, data: { decisions: (await suggestDecisions(rows)) as unknown as Prisma.InputJsonValue } });
  await recordAudit({ entityType: "JobImport", entityId: batch.id, action: "CREATE", actorId: user.id, actorRole: user.role, newValue: { fileName: batch.fileName, sha256, linhas: rows.length } });
  return batch;
}

// ───────────────────────── correspondências ─────────────────────────

async function structure() {
  const [units, departments, positions, managers] = await Promise.all([
    prisma.unit.findMany({ where: { active: true }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
    prisma.department.findMany({ where: { active: true }, select: { id: true, name: true, unitId: true }, orderBy: { name: "asc" } }),
    prisma.position.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, title: true, aliases: true }, orderBy: { title: "asc" } }),
    prisma.manager.findMany({ where: { active: true }, select: { id: true, name: true, departmentId: true } }),
  ]);
  return { units, departments, positions, managers };
}
type Structure = Awaited<ReturnType<typeof structure>>;

const deptKey = (unitId: string, text: string) => `${unitId}|${plain(text)}`;

/** Sugestões iniciais (o RH confere e ajusta na tela). */
export async function suggestDecisions(rows: AtsRow[], s?: Structure): Promise<AtsDecisions> {
  const st = s ?? (await structure());
  const d = emptyDecisions();
  // decisões já tomadas em importações anteriores valem como sugestão (mesmo texto → mesma escolha)
  const prev = await prisma.jobImport.findFirst({ where: { status: "IMPORTADO" }, orderBy: { committedAt: "desc" }, select: { decisions: true } });
  const pd = (prev?.decisions as AtsDecisions | null) ?? emptyDecisions();
  const validUnit = (id?: string) => (id && st.units.some((u) => u.id === id) ? id : undefined);
  const validDept = (id?: string) => (id && st.departments.some((x) => x.id === id) ? id : undefined);
  const validPos = (id?: string) => (id && st.positions.some((x) => x.id === id) ? id : undefined);

  for (const r of rows) {
    const uk = plain(r.unit);
    if (!(uk in d.units)) d.units[uk] = validUnit(pd.units[uk]) ?? st.units.find((u) => plain(u.name) === uk || plain(u.code) === uk)?.id ?? "";
    const ck = plain(r.contractText);
    if (!(ck in d.contracts)) d.contracts[ck] = pd.contracts[ck] ?? ATS_CONTRACT[ck] ?? "";
    const pk = r.title;
    if (!(pk in d.positions)) d.positions[pk] = validPos(pd.positions[pk]) ?? suggestPosition(r.title, st.positions) ?? "";
  }
  for (const r of rows) {
    const unitId = d.units[plain(r.unit)];
    if (!unitId) continue;
    const k = deptKey(unitId, r.department);
    if (k in d.departments) continue;
    const target = ATS_DEPARTMENT[plain(r.department)];
    const inUnit = st.departments.filter((x) => x.unitId === unitId);
    d.departments[k] = validDept(pd.departments[k])
      ?? (target ? inUnit.find((x) => x.name === target)?.id : undefined)
      ?? (r.department ? inUnit.find((x) => plain(x.name) === plain(r.department))?.id : undefined)
      ?? "";
  }
  return d;
}

// ───────────────────────── prévia ─────────────────────────

function managerFor(r: AtsRow, departmentId: string, st: Structure, open: boolean): string | null {
  const inDept = st.managers.filter((m) => m.departmentId === departmentId);
  // gestor citado na Sólides que é gestor cadastrado deste departamento
  const named = inDept.filter((m) => r.managers.some((n) => plain(n) === plain(m.name)));
  if (named.length === 1) return named[0].id;
  // vaga aberta sem gestor identificado: mesma regra do cadastro manual (departamento com um único gestor)
  if (open && inDept.length === 1) return inDept[0].id;
  return null;
}

export async function planBatch(rows: AtsRow[], d: AtsDecisions): Promise<RowPlan[]> {
  const st = await structure();
  const codes = rows.map((r) => r.code).filter(Boolean);
  const links = await prisma.externalLink.findMany({ where: { system: ATS_SYSTEM, entityType: "JobOpening", externalId: { in: codes } } });
  const linkedJobs = await prisma.jobOpening.findMany({ where: { id: { in: links.map((l) => l.entityId) } }, select: { id: true, code: true, status: true, headcount: true, expectedSalary: true, isHistorical: true } });
  const linkedByCode = new Map(links.map((l) => [l.externalId!, linkedJobs.find((j) => j.id === l.entityId)]));
  const alreadyLinked = new Set((await prisma.externalLink.findMany({ where: { system: ATS_SYSTEM, entityType: "JobOpening" }, select: { entityId: true } })).map((l) => l.entityId));
  const openJobs = await prisma.jobOpening.findMany({ where: { status: { in: [...OPEN] }, isHistorical: false }, select: { id: true, code: true, status: true, positionId: true, departmentId: true, openedAt: true }, orderBy: { openedAt: "asc" } });

  return rows.map((row): RowPlan => {
    const plan: RowPlan = { row, action: "CRIAR", reasons: [], unitId: null, departmentId: null, positionId: null, contract: null, managerId: null, linkedJob: null, duplicates: [], changes: [] };
    if (row.errors.length) return { ...plan, action: "ERRO", reasons: row.errors };
    const st0 = ATS_STATUS[plain(row.statusText)];
    plan.unitId = d.units[plain(row.unit)] || null;
    if (!plan.unitId) plan.reasons.push(row.unit ? `Unidade “${row.unit}” sem correspondência` : "Unidade em branco — escolha a unidade");
    if (plan.unitId) {
      plan.departmentId = d.departments[deptKey(plan.unitId, row.department)] || null;
      if (!plan.departmentId) plan.reasons.push(row.department ? `Departamento “${row.department}” sem correspondência` : "Departamento em branco — escolha o departamento");
      else if (!st.departments.some((x) => x.id === plan.departmentId && x.unitId === plan.unitId)) { plan.departmentId = null; plan.reasons.push("Departamento escolhido é de outra unidade"); }
    }
    const pos = d.positions[row.title] ?? "";
    plan.positionId = pos === "NEW" ? (d.newTitles[row.title]?.trim() ? "NEW" : null) : st.positions.some((p) => p.id === pos) ? pos : null;
    if (!plan.positionId) plan.reasons.push(pos === "NEW" ? "Informe o nome do cargo novo" : `Cargo “${row.title}” sem correspondência no catálogo`);
    const c = d.contracts[plain(row.contractText)] ?? "";
    plan.contract = (["CLT", "PJ", "ESTAGIO", "TEMPORARIO", "APRENDIZ"] as const).find((x) => x === c) ?? null;
    if (!plan.contract) plan.reasons.push(row.contractText ? `Contrato “${row.contractText}” sem correspondência` : "Tipo de contrato em branco — escolha o contrato");

    const linked = linkedByCode.get(row.code);
    const choice = d.rows[row.code] ?? "auto";
    if (choice === "ignorar") return { ...plan, action: "IGNORAR", reasons: ["Ignorada por decisão do RH"] };
    if (linked) {
      plan.linkedJob = { id: linked.id, code: linked.code, status: linked.status };
      // reimportação: só acompanha o que a Sólides mudou e nunca reabre/regride o que a plataforma já fechou
      if (!linked.isHistorical && (OPEN as readonly string[]).includes(linked.status) && st0.status !== "ABERTA" && st0.status !== linked.status) plan.changes.push(`status: ${linked.status} → ${st0.status}`);
      if ((OPEN as readonly string[]).includes(linked.status) && linked.headcount !== row.headcount) plan.changes.push(`posições: ${linked.headcount} → ${row.headcount}`);
      if ((OPEN as readonly string[]).includes(linked.status) && row.salary !== null && Number(linked.expectedSalary ?? 0) !== row.salary) plan.changes.push(`salário previsto: ${linked.expectedSalary ?? "—"} → ${row.salary}`);
      return { ...plan, action: plan.changes.length ? "ATUALIZAR" : "SEM_MUDANCA", reasons: [] };
    }
    if (plan.reasons.length) return { ...plan, action: "PENDENTE" };
    plan.managerId = managerFor(row, plan.departmentId!, st, !st0.historical);
    if (!st0.historical && plan.positionId !== "NEW") {
      plan.duplicates = openJobs.filter((j) => j.positionId === plan.positionId && j.departmentId === plan.departmentId && !alreadyLinked.has(j.id));
    }
    if (choice.startsWith("vincular:")) {
      const id = choice.slice(9);
      const j = plan.duplicates.find((x) => x.id === id);
      return j ? { ...plan, action: "VINCULAR", linkedJob: { id: j.id, code: j.code, status: j.status } } : { ...plan, action: "PENDENTE", reasons: ["A vaga escolhida para vincular não está mais disponível"] };
    }
    if (choice === "auto" && plan.duplicates.length) {
      return { ...plan, action: "PENDENTE", reasons: [`Já existe vaga aberta do mesmo cargo e departamento (${plan.duplicates.map((x) => x.code).join(", ")}) — vincule ou confirme a criação`] };
    }
    return plan;
  });
}

export async function getAtsBatch(user: CurrentUser, id: string) {
  assertCan(user, "importacao.executar");
  const b = await prisma.jobImport.findUnique({ where: { id } });
  if (!b) throw new NotFoundError("Importação não encontrada");
  const rows = b.rows as unknown as AtsRow[];
  const decisions = { ...emptyDecisions(), ...((b.decisions as AtsDecisions | null) ?? {}) };
  const plans = b.status === "CARREGADO" ? await planBatch(rows, decisions) : [];
  return { batch: b, rows, decisions, plans, structure: await structure() };
}

export async function listAtsBatches(user: CurrentUser) {
  assertCan(user, "importacao.executar");
  return prisma.jobImport.findMany({ orderBy: { createdAt: "desc" }, take: 20, select: { id: true, fileName: true, status: true, createdAt: true, committedAt: true, summary: true, rows: true } });
}

export async function saveAtsDecisions(user: CurrentUser, id: string, patch: Partial<AtsDecisions>) {
  assertCan(user, "importacao.executar");
  const b = await prisma.jobImport.findUnique({ where: { id } });
  if (!b) throw new NotFoundError("Importação não encontrada");
  if (b.status !== "CARREGADO") throw new ValidationError("Esta importação já foi encerrada");
  const cur = { ...emptyDecisions(), ...((b.decisions as AtsDecisions | null) ?? {}) };
  const next: AtsDecisions = {
    units: { ...cur.units, ...patch.units }, departments: { ...cur.departments, ...patch.departments }, positions: { ...cur.positions, ...patch.positions },
    newTitles: { ...cur.newTitles, ...patch.newTitles }, contracts: { ...cur.contracts, ...patch.contracts }, rows: { ...cur.rows, ...patch.rows },
  };
  await prisma.jobImport.update({ where: { id }, data: { decisions: next as unknown as Prisma.InputJsonValue } });
}

export async function discardAtsBatch(user: CurrentUser, id: string) {
  assertCan(user, "importacao.executar");
  const r = await prisma.jobImport.updateMany({ where: { id, status: "CARREGADO" }, data: { status: "DESCARTADO" } });
  if (!r.count) throw new ValidationError("Importação já encerrada");
  await recordAudit({ entityType: "JobImport", entityId: id, action: "DELETE", actorId: user.id, actorRole: user.role });
}

// ───────────────────────── aplicar ─────────────────────────

export async function commitAtsBatch(user: CurrentUser, id: string) {
  assertCan(user, "importacao.executar");
  assertCan(user, "recrutamento.manage");
  const b = await prisma.jobImport.findUnique({ where: { id } });
  if (!b) throw new NotFoundError("Importação não encontrada");
  if (b.status !== "CARREGADO") throw new ValidationError("Esta importação já foi encerrada");
  const rows = b.rows as unknown as AtsRow[];
  const d = { ...emptyDecisions(), ...((b.decisions as AtsDecisions | null) ?? {}) };
  const plans = await planBatch(rows, d);
  const todo = plans.filter((p) => ["CRIAR", "VINCULAR", "ATUALIZAR"].includes(p.action));
  if (!todo.length) throw new ValidationError("Nada a importar: resolva as pendências ou confira se as vagas já foram importadas");
  const count: Record<RowAction, number> = { CRIAR: 0, VINCULAR: 0, ATUALIZAR: 0, SEM_MUDANCA: 0, PENDENTE: 0, ERRO: 0, IGNORAR: 0 };
  for (const p of plans) count[p.action]++;
  const created: string[] = [];
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    // cargos novos pedidos pelo RH (um por título)
    const newPos = new Map<string, string>();
    for (const p of todo.filter((x) => x.positionId === "NEW" && x.action === "CRIAR")) {
      const title = d.newTitles[p.row.title].trim().replace(/\s+/g, " ");
      if (newPos.has(title)) continue;
      const existing = await tx.position.findUnique({ where: { title } });
      const pos = existing ?? (await tx.position.create({ data: { title, level: "N1", levelConfirmed: false, aliases: [p.row.title], description: "Criado na importação das vagas da Sólides — revisar nível, CBO e descritivo." } }));
      newPos.set(title, pos.id);
    }
    for (const p of todo) {
      const st = ATS_STATUS[plain(p.row.statusText)];
      if (p.action === "CRIAR") {
        const positionId = p.positionId === "NEW" ? newPos.get(d.newTitles[p.row.title].trim().replace(/\s+/g, " "))! : p.positionId!;
        if (p.positionId !== "NEW") {
          const pos = await tx.position.findUniqueOrThrow({ where: { id: positionId }, select: { title: true, aliases: true } });
          if (positionKey(pos.title) !== positionKey(p.row.title) && !pos.aliases.includes(p.row.title)) await tx.position.update({ where: { id: positionId }, data: { aliases: { push: p.row.title } } });
        }
        const job = await tx.jobOpening.create({
          data: {
            code: await nextJobCode(tx, Number(p.row.openedAt!.slice(0, 4))),
            positionId, departmentId: p.departmentId!, requestingManagerId: p.managerId,
            headcount: p.row.headcount!, status: st.status, isHistorical: st.historical,
            contractType: p.contract!, expectedSalary: p.row.salary, shift: ATS_SHIFT[plain(p.row.shiftText)] ?? null,
            openedAt: localToDate(p.row.openedAt!), description: importedDescription(p.row), createdById: user.id,
          },
        });
        await tx.externalLink.create({ data: { system: ATS_SYSTEM, entityType: "JobOpening", entityId: job.id, externalId: p.row.code, origin: "VINCULADO", lastSyncedAt: now } });
        created.push(job.id);
      } else if (p.action === "VINCULAR") {
        await tx.externalLink.create({ data: { system: ATS_SYSTEM, entityType: "JobOpening", entityId: p.linkedJob!.id, externalId: p.row.code, origin: "VINCULADO", lastSyncedAt: now } });
      } else {
        const data: Prisma.JobOpeningUpdateInput = {};
        for (const c of p.changes) {
          if (c.startsWith("status")) { data.status = st.status; data.closedAt = now; }
          if (c.startsWith("posições")) data.headcount = p.row.headcount!;
          if (c.startsWith("salário")) data.expectedSalary = p.row.salary;
        }
        await tx.jobOpening.update({ where: { id: p.linkedJob!.id }, data });
        await tx.externalLink.updateMany({ where: { system: ATS_SYSTEM, entityType: "JobOpening", entityId: p.linkedJob!.id }, data: { lastSyncedAt: now } });
      }
    }
    const summary = { ...count, abertas: todo.filter((p) => p.action === "CRIAR" && !ATS_STATUS[plain(p.row.statusText)].historical).length };
    await tx.jobImport.update({ where: { id }, data: { status: "IMPORTADO", committedAt: now, summary } });
  }, { timeout: 120_000, maxWait: 10_000 });

  await recordAudit({
    entityType: "JobImport", entityId: id, action: "UPDATE", actorId: user.id, actorRole: user.role,
    newValue: { kind: "importacao_vagas_solides", criadas: count.CRIAR, vinculadas: count.VINCULAR, atualizadas: count.ATUALIZAR, semMudanca: count.SEM_MUDANCA, pendentes: count.PENDENTE, erros: count.ERRO, ignoradas: count.IGNORAR, vagas: created.length },
  });
  return count;
}
