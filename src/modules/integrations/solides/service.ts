/**
 * Integração com a Sólides Gestão (API oficial). Fluxo:
 *  1. Testar conexão (GET /cargos — somente leitura).
 *  2. Conciliar (somente leitura): lê unidades/departamentos/cargos/colaboradores da Sólides e
 *     encontra os registros que já existem lá (por nome; colaboradores por CPF via /colaboradores/existe).
 *  3. Vincular: grava o externo_id da plataforma nos registros já existentes (POST /externos/vinculo_externo),
 *     evitando duplicá-los.
 *  4. Enviar: fila (IntegrationJob) com POST /externos/{unidades|departamentos|cargos|colaboradores}
 *     ("cria ou atualiza" pelo externo_id) e POST /externos/colaboradores/demitir.
 * Nada é enviado automaticamente enquanto o Admin não ligar "integracao.solides.envio_automatico".
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { normalizeCpf, revealCpf } from "@/lib/cpf";
import { assertCan, type CurrentUser } from "@/lib/session";
import { getSetting } from "@/modules/settings/service";
import { ValidationError } from "@/modules/shared/errors";
import { SolidesError, solidesConfig, solidesList, solidesRequest } from "./client";
import { SOLIDES, departmentName, departmentPayload, dismissalPayload, employeeBlockers, employeePayload, norm, payloadKey, positionPayload, unitPayload, type EmployeeForSolides } from "./mapping";

export type Operation = "UNIDADE" | "DEPARTAMENTO" | "CARGO" | "COLABORADOR" | "DESLIGAMENTO";
const ENTITY: Record<Operation, string> = { UNIDADE: "Unit", DEPARTAMENTO: "Department", CARGO: "Position", COLABORADOR: "Employee", DESLIGAMENTO: "Employee" };
const ORDER: Operation[] = ["UNIDADE", "CARGO", "DEPARTAMENTO", "COLABORADOR", "DESLIGAMENTO"];
const MAX_ATTEMPTS = 5;
/** Resultado da última conciliação (guardado em Setting interno, fora da lista de parâmetros). */
export const RECON_KEY = "integracao.solides._conciliacao";

// ───────────────────────── status ─────────────────────────

export async function integrationStatus(user: CurrentUser) {
  assertCan(user, "integracoes.view");
  const cfg = solidesConfig();
  const [auto, salary, lastTest, counts, links, recent] = await Promise.all([
    getSetting("integracao.solides.envio_automatico"),
    getSetting("integracao.solides.enviar_salario"),
    prisma.auditLog.findFirst({ where: { entityType: "Integration", entityId: SOLIDES, action: "UPDATE", newValue: { path: ["kind"], equals: "teste_conexao" } }, orderBy: { createdAt: "desc" } }),
    prisma.integrationJob.groupBy({ by: ["status"], where: { system: SOLIDES }, _count: true }),
    prisma.externalLink.groupBy({ by: ["entityType", "origin"], where: { system: SOLIDES }, _count: true }),
    prisma.integrationJob.findMany({ where: { system: SOLIDES }, orderBy: { createdAt: "desc" }, take: 40 }),
  ]);
  const lt = lastTest?.newValue as { ok?: boolean; message?: string } | null;
  return {
    config: cfg,
    autoSend: auto, sendSalary: salary,
    lastTest: lastTest ? { at: lastTest.createdAt, ok: !!lt?.ok, message: lt?.message ?? "" } : null,
    /** Só é "homologada" depois de um teste de conexão bem-sucedido com o token atual. */
    state: !cfg.configured ? "NAO_CONFIGURADA" : lt?.ok ? "CONECTADA" : lastTest ? "FALHA" : "NAO_TESTADA",
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Record<string, number>,
    links: links.map((l) => ({ entityType: l.entityType, origin: l.origin, n: l._count })),
    recent: await describeJobs(recent),
  };
}

async function describeJobs(jobs: Array<{ id: string; operation: string; entityType: string; entityId: string; status: string; attempts: number; httpStatus: number | null; lastError: string | null; createdAt: Date; sentAt: Date | null }>) {
  const ids = (t: string) => jobs.filter((j) => j.entityType === t).map((j) => j.entityId);
  const [units, depts, poss, emps] = await Promise.all([
    prisma.unit.findMany({ where: { id: { in: ids("Unit") } }, select: { id: true, name: true } }),
    prisma.department.findMany({ where: { id: { in: ids("Department") } }, select: { id: true, name: true, unit: { select: { name: true } } } }),
    prisma.position.findMany({ where: { id: { in: ids("Position") } }, select: { id: true, title: true } }),
    prisma.employee.findMany({ where: { id: { in: ids("Employee") } }, select: { id: true, fullName: true } }),
  ]);
  const name = new Map<string, string>([...units.map((u) => [u.id, u.name] as const), ...depts.map((d) => [d.id, `${d.name} — ${d.unit.name}`] as const), ...poss.map((p) => [p.id, p.title] as const), ...emps.map((e) => [e.id, e.fullName] as const)]);
  return jobs.map((j) => ({ ...j, label: name.get(j.entityId) ?? j.entityId }));
}

// ───────────────────────── teste de conexão ─────────────────────────

export async function testConnection(user: CurrentUser) {
  assertCan(user, "integracoes.manage");
  let ok = false, message: string;
  try {
    const r = await solidesRequest<unknown[]>("GET", "/cargos");
    ok = true;
    message = `Conexão estabelecida (HTTP ${r.status}).`;
  } catch (e) {
    message = e instanceof SolidesError ? e.message : (e as Error).message;
  }
  await recordAudit({ entityType: "Integration", entityId: SOLIDES, action: "UPDATE", actorId: user.id, actorRole: user.role, newValue: { kind: "teste_conexao", ok, message } });
  return { ok, message };
}

// ───────────────────────── conciliação (somente leitura) ─────────────────────────

type Remote = { id: string | number; name?: string; nome?: string; email?: string; registration?: string; vinculo_externos?: Array<{ sistema?: string; externo_id?: string }> };
const remoteName = (r: Remote) => String(r.name ?? r.nome ?? "");
const linkedHere = (r: Remote, target: string) => (r.vinculo_externos ?? []).find((v) => v.sistema === target)?.externo_id ?? null;

export type ReconcileItem = { entityType: string; entityId: string; label: string; remoteId: string | null; remoteName: string | null; how: string; alreadyLinked: boolean };

/** Lê a Sólides e propõe vínculos. Não grava nada na Sólides. */
export async function reconcile(user: CurrentUser) {
  assertCan(user, "integracoes.manage");
  const cfg = solidesConfig();
  const [rPositions, rDepts, rEmps] = await Promise.all([
    solidesList<Remote>("/cargos"),
    solidesList<Remote>("/departamentos"),
    solidesList<Remote>("/colaboradores", { status: "todos" }, true),
  ]);
  const [positions, depts, emps, links] = await Promise.all([
    prisma.position.findMany({ where: { active: true }, select: { id: true, title: true, aliases: true } }),
    prisma.department.findMany({ where: { active: true }, select: { id: true, name: true, unit: { select: { name: true } } } }),
    prisma.employee.findMany({ where: { status: { not: "DESLIGADO" } }, select: { id: true, fullName: true, email: true, internalId: true, cpfEnc: true } }),
    prisma.externalLink.findMany({ where: { system: SOLIDES } }),
  ]);
  const linkOf = new Map(links.map((l) => [`${l.entityType}:${l.entityId}`, l]));
  const items: ReconcileItem[] = [];

  const byName = new Map<string, Remote>();
  for (const r of rPositions) byName.set(norm(remoteName(r)), r);
  for (const p of positions) {
    const hit = [p.title, ...p.aliases].map((n) => byName.get(norm(n))).find(Boolean) ?? null;
    items.push({ entityType: "Position", entityId: p.id, label: p.title, remoteId: hit ? String(hit.id) : null, remoteName: hit ? remoteName(hit) : null, how: hit ? "nome do cargo" : "não encontrado (será criado)", alreadyLinked: !!(hit && linkedHere(hit, cfg.targetSystem) === p.id) || !!linkOf.get(`Position:${p.id}`)?.externalId });
  }

  const deptByName = new Map<string, Remote>();
  for (const r of rDepts) deptByName.set(norm(remoteName(r)), r);
  const deptCount = new Map<string, number>();
  for (const d of depts) deptCount.set(norm(d.name), (deptCount.get(norm(d.name)) ?? 0) + 1);
  for (const d of depts) {
    // "Recepção — Brisa Barra"; o nome simples só vale quando o departamento existe em uma única unidade
    const full = deptByName.get(norm(departmentName({ name: d.name, unitName: d.unit.name })));
    const simple = deptCount.get(norm(d.name)) === 1 ? deptByName.get(norm(d.name)) : undefined;
    const hit = full ?? simple ?? null;
    items.push({ entityType: "Department", entityId: d.id, label: `${d.name} — ${d.unit.name}`, remoteId: hit ? String(hit.id) : null, remoteName: hit ? remoteName(hit) : null, how: full ? "nome + unidade" : simple ? "nome (único no grupo)" : "não encontrado (será criado)", alreadyLinked: !!linkOf.get(`Department:${d.id}`)?.externalId });
  }

  // Colaboradores: CPF é a chave segura (endpoint oficial /colaboradores/existe/{cpf}); matrícula/e-mail como apoio
  const byReg = new Map(rEmps.filter((r) => r.registration).map((r) => [String(r.registration).trim(), r]));
  const byEmail = new Map(rEmps.filter((r) => r.email).map((r) => [String(r.email).toLowerCase(), r]));
  for (const e of emps) {
    let hit: Remote | null = null, how = "não encontrado (será criado)";
    if (e.cpfEnc) {
      try {
        const r = await solidesRequest<{ id?: number; status?: number }>("GET", `/colaboradores/existe/${normalizeCpf(revealCpf(e.cpfEnc))}`);
        if (r.data?.id) { hit = rEmps.find((x) => String(x.id) === String(r.data.id)) ?? { id: r.data.id }; how = "CPF"; }
      } catch (err) { if (!(err instanceof SolidesError && err.status === 404)) throw err; }
    }
    if (!hit && e.internalId && byReg.get(e.internalId)) { hit = byReg.get(e.internalId)!; how = "matrícula (confirmar)"; }
    if (!hit && e.email && byEmail.get(e.email.toLowerCase())) { hit = byEmail.get(e.email.toLowerCase())!; how = "e-mail (confirmar)"; }
    items.push({ entityType: "Employee", entityId: e.id, label: e.fullName, remoteId: hit ? String(hit.id) : null, remoteName: hit ? remoteName(hit) || null : null, how, alreadyLinked: !!linkOf.get(`Employee:${e.id}`)?.externalId });
  }

  await recordAudit({ entityType: "Integration", entityId: SOLIDES, action: "UPDATE", actorId: user.id, actorRole: user.role, newValue: { kind: "conciliacao", remoto: { cargos: rPositions.length, departamentos: rDepts.length, colaboradores: rEmps.length }, encontrados: items.filter((i) => i.remoteId).length } });
  return { remote: { positions: rPositions.length, departments: rDepts.length, employees: rEmps.length }, items };
}

const TIPO: Record<string, string> = { Position: "Cargo", Department: "Departamento", Employee: "Colaborador", Unit: "Unidade" };

/** Grava o vínculo (externo_id) nos registros que já existem na Sólides. Só vínculos confirmados por CPF ou nome. */
export async function linkExisting(user: CurrentUser, pairs: Array<{ entityType: string; entityId: string; remoteId: string }>) {
  assertCan(user, "integracoes.manage");
  if (!pairs.length) throw new ValidationError("Nenhum vínculo selecionado");
  const cfg = solidesConfig();
  for (let i = 0; i < pairs.length; i += 50) {
    const chunk = pairs.slice(i, i + 50);
    await solidesRequest("POST", "/externos/vinculo_externo", { external: true, body: { vinculo_externos: chunk.map((p) => ({ id: Number(p.remoteId), tipo: TIPO[p.entityType], sistema: cfg.targetSystem, externo_id: p.entityId })) } });
    for (const p of chunk) {
      await prisma.externalLink.upsert({
        where: { system_entityType_entityId: { system: SOLIDES, entityType: p.entityType, entityId: p.entityId } },
        update: { externalId: p.remoteId, origin: "VINCULADO", lastSyncedAt: new Date() },
        create: { system: SOLIDES, entityType: p.entityType, entityId: p.entityId, externalId: p.remoteId, origin: "VINCULADO", lastSyncedAt: new Date() },
      });
    }
  }
  await recordAudit({ entityType: "Integration", entityId: SOLIDES, action: "UPDATE", actorId: user.id, actorRole: user.role, newValue: { kind: "vinculo", n: pairs.length } });
  return pairs.length;
}

// ───────────────────────── fila de envio ─────────────────────────

/** Enfileira um envio (sem duplicar pendências da mesma entidade/operação). */
export async function enqueue(operation: Operation, entityId: string, actorId?: string | null, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  const entityType = ENTITY[operation];
  const exists = await tx.integrationJob.findFirst({ where: { system: SOLIDES, operation, entityId, status: { in: ["PENDENTE", "FALHOU"] } } });
  if (exists) {
    if (exists.status === "FALHOU") await tx.integrationJob.update({ where: { id: exists.id }, data: { status: "PENDENTE", nextAttemptAt: new Date() } });
    return exists.id;
  }
  return (await tx.integrationJob.create({ data: { system: SOLIDES, operation, entityType, entityId, createdById: actorId ?? null } })).id;
}

/** Gatilho dos módulos (admissão, desligamento, cadastros): só enfileira com o envio automático ligado. */
export async function notifyChange(operation: Operation, entityId: string, actorId?: string | null) {
  try {
    if (!(await getSetting("integracao.solides.envio_automatico"))) return;
    await enqueue(operation, entityId, actorId);
  } catch (e) {
    console.error("[solides] falha ao enfileirar", operation, entityId, e);
  }
}

/** Carga inicial: enfileira toda a estrutura e os colaboradores ativos (ordem: unidades → cargos → departamentos → colaboradores). */
export async function enqueueFullLoad(user: CurrentUser) {
  assertCan(user, "integracoes.manage");
  if (!solidesConfig().configured) throw new ValidationError("Configure SOLIDES_API_TOKEN antes de enviar dados à Sólides");
  const [units, positions, depts, emps] = await Promise.all([
    prisma.unit.findMany({ where: { active: true }, select: { id: true } }),
    prisma.position.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true } }),
    prisma.department.findMany({ where: { active: true }, select: { id: true } }),
    prisma.employee.findMany({ where: { status: { notIn: ["DESLIGADO", "PRE_ADMISSAO"] } }, select: { id: true } }),
  ]);
  for (const u of units) await enqueue("UNIDADE", u.id, user.id);
  for (const p of positions) await enqueue("CARGO", p.id, user.id);
  for (const d of depts) await enqueue("DEPARTAMENTO", d.id, user.id);
  for (const e of emps) await enqueue("COLABORADOR", e.id, user.id);
  const n = units.length + positions.length + depts.length + emps.length;
  await recordAudit({ entityType: "Integration", entityId: SOLIDES, action: "UPDATE", actorId: user.id, actorRole: user.role, newValue: { kind: "carga_inicial", n } });
  return n;
}

export async function retryJob(user: CurrentUser, id: string) {
  assertCan(user, "integracoes.manage");
  await prisma.integrationJob.update({ where: { id }, data: { status: "PENDENTE", nextAttemptAt: new Date(), attempts: 0 } });
}

export async function cancelJob(user: CurrentUser, id: string) {
  assertCan(user, "integracoes.manage");
  await prisma.integrationJob.update({ where: { id }, data: { status: "CANCELADO" } });
}

async function externalIdOf(entityType: string, entityId: string) {
  return (await prisma.externalLink.findUnique({ where: { system_entityType_entityId: { system: SOLIDES, entityType, entityId } } }))?.externalId ?? null;
}

/** Monta o corpo do envio a partir do estado ATUAL do registro (não de um retrato antigo). */
async function buildRequest(op: Operation, entityId: string): Promise<{ path: string; body: Record<string, unknown> } | { skip: string }> {
  const sendSalary = await getSetting("integracao.solides.enviar_salario");
  switch (op) {
    case "UNIDADE": {
      const u = await prisma.unit.findUnique({ where: { id: entityId } });
      return u ? { path: "/externos/unidades", body: unitPayload(u) } : { skip: "Unidade não encontrada" };
    }
    case "CARGO": {
      const p = await prisma.position.findUnique({ where: { id: entityId } });
      if (!p) return { skip: "Cargo não encontrado" };
      if (p.mergedIntoId) return { skip: "Cargo unificado em outro — não é enviado" };
      const d = await prisma.jobDescription.findFirst({ where: { positionId: p.id, status: "VIGENTE" } });
      const floor = sendSalary ? await prisma.positionSalary.findFirst({ where: { positionId: p.id, unitId: null }, orderBy: { effectiveFrom: "desc" } }) : null;
      return { path: "/externos/cargos", body: positionPayload({ id: p.id, title: p.title, cbo: p.cbo, description: d?.objective ?? p.description, activities: d?.responsibilities.length ? d.responsibilities.join("\n") : null, floorSalary: floor ? Number(floor.minSalary ?? floor.baseSalary) : null }) };
    }
    case "DEPARTAMENTO": {
      const d = await prisma.department.findUnique({ where: { id: entityId }, include: { unit: true, managers: { where: { active: true }, orderBy: { createdAt: "asc" }, select: { cpfHash: true } } } });
      if (!d) return { skip: "Departamento não encontrado" };
      // gestor responsável: colaborador (mesmo CPF do cadastro de gestor) já vinculado na Sólides
      let managerRemote: string | null = null;
      for (const m of d.managers) {
        if (!m.cpfHash) continue;
        const emp = await prisma.employee.findFirst({ where: { cpfHash: m.cpfHash, status: { not: "DESLIGADO" } }, select: { id: true } });
        if (emp) managerRemote = await externalIdOf("Employee", emp.id);
        if (managerRemote) break;
      }
      const body = departmentPayload({ id: d.id, name: d.name, unitName: d.unit.name }, managerRemote);
      if (body.employee_id) body.employee_id = Number(body.employee_id) as unknown as string;
      return { path: "/externos/departamentos", body };
    }
    case "COLABORADOR": {
      const e = await prisma.employee.findUnique({ where: { id: entityId }, include: { department: { select: { unitId: true } }, salaries: { orderBy: { effectiveFrom: "desc" }, take: 1 } } });
      if (!e) return { skip: "Colaborador não encontrado" };
      const rec: EmployeeForSolides = {
        id: e.id, fullName: e.fullName, email: e.email, // CPF só com dígitos (exemplo oficial da API: 01234567890)
        cpf: e.cpfEnc ? normalizeCpf(revealCpf(e.cpfEnc)) : null, phone: e.phone, internalId: e.internalId,
        contractType: e.contractType, shift: e.shift, admissionDate: e.admissionDate, terminationDate: e.terminationDate,
        departmentId: e.departmentId, positionId: e.positionId, unitId: e.department.unitId,
        salary: sendSalary ? Number(e.salaries[0]?.amount ?? e.baseSalary ?? 0) || null : null,
      };
      const blockers = employeeBlockers(rec);
      if (blockers.length) return { skip: `Pendência de cadastro: ${blockers.join("; ")}` };
      return { path: "/externos/colaboradores", body: employeePayload(rec) };
    }
    case "DESLIGAMENTO": {
      const e = await prisma.employee.findUnique({ where: { id: entityId } });
      if (!e) return { skip: "Colaborador não encontrado" };
      const r = dismissalPayload(e);
      return "error" in r ? { skip: r.error! } : { path: "/externos/colaboradores/demitir", body: r.body };
    }
  }
}

/** Dependências: departamento/cargo/unidade precisam existir na Sólides antes do colaborador. */
async function dependencies(op: Operation, entityId: string): Promise<Array<[Operation, string]>> {
  if (op !== "COLABORADOR") return [];
  const e = await prisma.employee.findUnique({ where: { id: entityId }, select: { positionId: true, departmentId: true, department: { select: { unitId: true } } } });
  if (!e) return [];
  return [["UNIDADE", e.department.unitId], ["CARGO", e.positionId], ["DEPARTAMENTO", e.departmentId]];
}

/** Processa a fila (cron/tick). Sem token configurado não faz nada — os itens ficam pendentes. */
export async function processQueue(limit = 25) {
  if (!solidesConfig().configured) return { processed: 0, skipped: "não configurada" };
  const jobs = await prisma.integrationJob.findMany({ where: { system: SOLIDES, status: "PENDENTE", nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: "asc" }, take: limit * 3 });
  jobs.sort((a, b) => ORDER.indexOf(a.operation as Operation) - ORDER.indexOf(b.operation as Operation) || +a.createdAt - +b.createdAt);
  let processed = 0;
  for (const job of jobs.slice(0, limit)) {
    const op = job.operation as Operation;
    // garante a estrutura antes do colaborador: enquanto faltar unidade/cargo/departamento na Sólides, ele espera
    let waiting = false, blocked: string | null = null;
    for (const [depOp, depId] of await dependencies(op, job.entityId)) {
      const linked = await prisma.externalLink.findUnique({ where: { system_entityType_entityId: { system: SOLIDES, entityType: ENTITY[depOp], entityId: depId } } });
      if (linked) continue;
      const failed = await prisma.integrationJob.findFirst({ where: { system: SOLIDES, operation: depOp, entityId: depId, status: "FALHOU" } });
      if (failed) { blocked = `Aguardando ${depOp.toLowerCase()} que falhou no envio: ${failed.lastError ?? ""}`; break; }
      await enqueue(depOp, depId, job.createdById);
      waiting = true;
    }
    if (blocked) {
      await prisma.integrationJob.update({ where: { id: job.id }, data: { status: "FALHOU", attempts: job.attempts + 1, lastError: blocked } });
      continue;
    }
    if (waiting) continue; // as dependências entram antes na próxima rodada
    const req = await buildRequest(op, job.entityId);
    if ("skip" in req) {
      await prisma.integrationJob.update({ where: { id: job.id }, data: { status: "FALHOU", attempts: job.attempts + 1, lastError: req.skip, nextAttemptAt: new Date(Date.now() + 365 * 86400_000) } });
      continue;
    }
    const link = await prisma.externalLink.findUnique({ where: { system_entityType_entityId: { system: SOLIDES, entityType: job.entityType, entityId: job.entityId } } });
    const key = payloadKey({ op, ...req });
    if (op !== "DESLIGAMENTO" && link?.lastPayloadHash === key) {
      await prisma.integrationJob.update({ where: { id: job.id }, data: { status: "ENVIADO", sentAt: new Date(), lastError: "Sem alterações desde o último envio", attempts: job.attempts + 1 } });
      continue;
    }
    try {
      const r = await solidesRequest<{ id?: number | string } | null>("POST", req.path, { body: req.body, external: true });
      const remoteId = r.data && typeof r.data === "object" && "id" in r.data && r.data.id ? String(r.data.id) : link?.externalId ?? null;
      await prisma.$transaction([
        prisma.integrationJob.update({ where: { id: job.id }, data: { status: "ENVIADO", sentAt: new Date(), httpStatus: r.status, attempts: job.attempts + 1, lastError: null, response: summarize(r.data) } }),
        prisma.externalLink.upsert({
          where: { system_entityType_entityId: { system: SOLIDES, entityType: job.entityType, entityId: job.entityId } },
          update: { externalId: remoteId, lastSyncedAt: new Date(), lastPayloadHash: op === "DESLIGAMENTO" ? link?.lastPayloadHash : key },
          create: { system: SOLIDES, entityType: job.entityType, entityId: job.entityId, externalId: remoteId, origin: "LOCAL", lastSyncedAt: new Date(), lastPayloadHash: op === "DESLIGAMENTO" ? null : key },
        }),
      ]);
      processed++;
    } catch (e) {
      const err = e as SolidesError;
      const attempts = job.attempts + 1;
      const permanent = err.status === 422 || err.status === 400 || attempts >= MAX_ATTEMPTS;
      await prisma.integrationJob.update({
        where: { id: job.id },
        data: { status: permanent ? "FALHOU" : "PENDENTE", attempts, httpStatus: err.status ?? null, lastError: err.message, response: summarize(err.body), nextAttemptAt: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000) },
      });
      if (err.status === 401) break; // token inválido: não adianta continuar
    }
  }
  return { processed };
}

/** Resposta resumida (sem ecoar dados pessoais enviados). */
function summarize(data: unknown): Prisma.InputJsonValue | undefined {
  if (data === null || data === undefined) return undefined;
  if (typeof data === "string") return data.slice(0, 500);
  const o = data as Record<string, unknown>;
  const keep = ["id", "message", "error", "errors", "status"];
  return JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => keep.includes(k))))) as Prisma.InputJsonValue;
}

export async function processQueueNow(user: CurrentUser) {
  assertCan(user, "integracoes.manage");
  if (!solidesConfig().configured) throw new ValidationError("Integração não configurada (SOLIDES_API_TOKEN)");
  return processQueue(50);
}
