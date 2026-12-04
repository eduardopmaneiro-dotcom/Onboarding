/**
 * Qualidade dos dados: duplicidades, validação de cadastros, histórico de alterações e
 * unificação de cargos duplicados. Nada é corrigido automaticamente — a plataforma aponta,
 * a pessoa decide (com auditoria).
 */
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { assertCan, can, type CurrentUser } from "@/lib/session";
import { NotFoundError, ValidationError } from "@/modules/shared/errors";
import { unitScope } from "@/modules/shared/scope";
import { enqueue } from "@/modules/integrations/solides/service";
import { getSetting } from "@/modules/settings/service";

export function plain(s: string | null | undefined) {
  return (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const ABBR: Array<[RegExp, string]> = [
  [/\bass\b/g, "assistente"], [/\baux\b/g, "auxiliar"], [/\bsup\b/g, "supervisor"], [/\bger\b/g, "gerente"],
  [/\bcoord\b/g, "coordenador"], [/\brecep\b/g, "recepcionista"], [/\bgov\b/g, "governanca"], [/\badm\b/g, "administrativo"],
  [/\bgarconete\b/g, "garcom"], [/\bcamareira\b/g, "camareiro"], [/\bcozinheira\b/g, "cozinheiro"],
];

/**
 * Chave de comparação de cargos: sem acento/caixa, abreviações expandidas, flexão de gênero
 * neutralizada ("Recepcionista"/"Garçom"/"Garçonete", "Auxiliar de Cozinha"/"Aux. Cozinha").
 */
export function positionKey(title: string) {
  let s = plain(title.replace(/\(\s*(a|o|as|os)\s*\)/gi, " "));
  for (const [re, to] of ABBR) s = s.replace(re, to);
  return s
    .split(" ")
    .filter((w) => w && !["de", "da", "do", "das", "dos", "e"].includes(w))
    .map((w) => (w.length > 4 && /[ao]$/.test(w) ? w.slice(0, -1) : w).replace(/(ora|or)$/, "or"))
    .join(" ");
}

function groupBy<T>(xs: T[], key: (x: T) => string | null) {
  const m = new Map<string, T[]>();
  for (const x of xs) { const k = key(x); if (!k) continue; m.set(k, [...(m.get(k) ?? []), x]); }
  return [...m.values()].filter((g) => g.length > 1);
}

// ───────────────────────── duplicidades ─────────────────────────

export async function duplicates(user: CurrentUser) {
  assertCan(user, "consistencia.view");
  const scope = unitScope(user);
  const [positions, emps, managers, cands] = await Promise.all([
    prisma.position.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, title: true, cbo: true, level: true, aliases: true, _count: { select: { employees: { where: { status: { not: "DESLIGADO" } } }, jobOpenings: true } } } }),
    prisma.employee.findMany({ where: { status: { not: "DESLIGADO" }, ...(scope ? { department: { unitId: scope } } : {}) }, select: { id: true, fullName: true, email: true, internalId: true, admissionDate: true, department: { select: { name: true, unit: { select: { name: true } } } }, position: { select: { title: true } } } }),
    prisma.manager.findMany({ where: { active: true, ...(scope ? { department: { unitId: scope } } : {}) }, select: { id: true, name: true, email: true, department: { select: { name: true, unit: { select: { name: true } } } } } }),
    prisma.candidate.findMany({ where: { anonymizedAt: null, ...(scope ? { applications: { some: { jobOpening: { department: { unitId: scope } } } } } : {}) }, select: { id: true, fullName: true, nameNormalized: true, email: true, phoneNormalized: true, createdAt: true } }),
  ]);
  const posGroups = groupBy(positions, (p) => positionKey(p.title)).map((g) => ({ key: positionKey(g[0].title), items: g.map((p) => ({ id: p.id, title: p.title, cbo: p.cbo, level: p.level, employees: p._count.employees, openings: p._count.jobOpenings })) }));
  const empByName = groupBy(emps, (e) => plain(e.fullName));
  const empByEmail = groupBy(emps, (e) => (e.email ? e.email.toLowerCase() : null));
  const empGroups = [...empByName.map((g) => ({ rule: "mesmo nome", g })), ...empByEmail.map((g) => ({ rule: "mesmo e-mail", g }))]
    .map(({ rule, g }) => ({ rule, items: g.map((e) => ({ id: e.id, name: e.fullName, internalId: e.internalId, where: `${e.position.title} · ${e.department.name} — ${e.department.unit.name}`, admission: e.admissionDate })) }));
  // gestor com mais de um cadastro: mesmo nome com e-mails diferentes (o mesmo e-mail é bloqueado pelo banco)
  const mgrGroups = groupBy(managers, (m) => plain(m.name)).filter((g) => new Set(g.map((m) => m.email.toLowerCase())).size > 1)
    .map((g) => ({ items: g.map((m) => ({ id: m.id, name: m.name, email: m.email, where: `${m.department.name} — ${m.department.unit.name}` })) }));
  const candGroups = [
    ...groupBy(cands, (c) => c.phoneNormalized).map((g) => ({ rule: "mesmo telefone", g })),
    ...groupBy(cands, (c) => (c.email ? c.email.toLowerCase() : null)).map((g) => ({ rule: "mesmo e-mail", g })),
    ...groupBy(cands, (c) => c.nameNormalized || null).map((g) => ({ rule: "mesmo nome", g })),
  ].map(({ rule, g }) => ({ rule, items: g.map((c) => ({ id: c.id, name: c.fullName, createdAt: c.createdAt })) }));
  return { positions: posGroups, employees: empGroups, managers: mgrGroups, candidates: candGroups };
}

// ───────────────────────── validação de cadastros ─────────────────────────

export type Issue = { entity: "Colaborador" | "Cargo" | "Departamento" | "Gestor"; id: string; label: string; href: string; problem: string; severity: "erro" | "alerta" };

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function validation(user: CurrentUser) {
  assertCan(user, "consistencia.view");
  const scope = unitScope(user);
  const showSalary = can(user, "colaboradores.salario");
  const today = new Date();
  const [emps, positions, depts, managers, portal] = await Promise.all([
    prisma.employee.findMany({
      where: { status: { not: "DESLIGADO" }, ...(scope ? { department: { unitId: scope } } : {}) },
      select: { id: true, fullName: true, cpfHash: true, email: true, internalId: true, managerId: true, baseSalary: true, contractType: true, probationEndDate: true, admissionDate: true, status: true, _count: { select: { salaries: true } }, department: { select: { active: true, name: true } }, position: { select: { active: true, title: true, mergedIntoId: true } } },
    }),
    prisma.position.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, title: true, cbo: true, levelConfirmed: true, _count: { select: { employees: { where: { status: { not: "DESLIGADO" } } }, salaryTable: true, descriptions: { where: { status: "VIGENTE" } } } } } }),
    prisma.department.findMany({ where: { active: true, ...(scope ? { unitId: scope } : {}) }, select: { id: true, name: true, unit: { select: { name: true } }, _count: { select: { managers: { where: { active: true } }, employees: { where: { status: { not: "DESLIGADO" } } } } } } }),
    prisma.manager.findMany({ where: { active: true, ...(scope ? { department: { unitId: scope } } : {}) }, select: { id: true, name: true, email: true, cpfHash: true, userId: true } }),
    getSetting("integracao.solides.envio_automatico"),
  ]);
  const issues: Issue[] = [];
  const add = (i: Issue) => issues.push(i);
  for (const e of emps) {
    const base = { entity: "Colaborador" as const, id: e.id, label: e.fullName, href: `/colaboradores/${e.id}` };
    if (!e.cpfHash) add({ ...base, problem: "Sem CPF", severity: "erro" });
    if (!e.email) add({ ...base, problem: `Sem e-mail${portal ? " (obrigatório na Sólides)" : ""} — necessário para o portal e para a Sólides`, severity: "alerta" });
    else if (!EMAIL.test(e.email)) add({ ...base, problem: `E-mail inválido: ${e.email}`, severity: "erro" });
    if (!e.internalId) add({ ...base, problem: "Sem matrícula", severity: "alerta" });
    if (!e.managerId) add({ ...base, problem: "Sem gestor direto", severity: "alerta" });
    if (!e.department.active) add({ ...base, problem: `Departamento inativo (${e.department.name})`, severity: "erro" });
    if (!e.position.active || e.position.mergedIntoId) add({ ...base, problem: `Cargo inativo ou unificado (${e.position.title})`, severity: "erro" });
    if (e.status === "ATIVO" && e.admissionDate > today) add({ ...base, problem: "Ativo com admissão futura", severity: "erro" });
    if (e.contractType === "CLT" && !e.probationEndDate) add({ ...base, problem: "CLT sem fim de experiência calculado", severity: "alerta" });
    if (showSalary && !e.baseSalary && e._count.salaries === 0) add({ ...base, problem: "Sem salário-base registrado", severity: "alerta" });
  }
  for (const p of positions) {
    const base = { entity: "Cargo" as const, id: p.id, label: p.title, href: `/cargos/${p.id}` };
    if (!p.levelConfirmed) add({ ...base, problem: "Nível de carreira a definir", severity: "alerta" });
    if (!p.cbo && p._count.employees > 0) add({ ...base, problem: "Sem CBO (cargo com colaboradores)", severity: "alerta" });
    if (p._count.descriptions === 0 && p._count.employees > 0) add({ ...base, problem: "Sem descritivo vigente", severity: "alerta" });
    if (p._count.salaryTable === 0 && p._count.employees > 0) add({ ...base, problem: "Sem faixa na tabela salarial", severity: "alerta" });
  }
  for (const d of depts) {
    if (d._count.managers === 0 && d._count.employees > 0) add({ entity: "Departamento", id: d.id, label: `${d.name} — ${d.unit.name}`, href: "/configuracoes/gestores", problem: `Sem gestor ativo (${d._count.employees} colaborador(es))`, severity: "alerta" });
  }
  for (const m of managers) {
    const base = { entity: "Gestor" as const, id: m.id, label: m.name, href: "/configuracoes/gestores" };
    if (!EMAIL.test(m.email)) add({ ...base, problem: `E-mail inválido: ${m.email}`, severity: "erro" });
    if (!m.cpfHash) add({ ...base, problem: "Sem CPF — não liga o gestor ao seu cadastro de colaborador (Sólides: gestor do departamento)", severity: "alerta" });
  }
  const order = { erro: 0, alerta: 1 };
  issues.sort((a, b) => order[a.severity] - order[b.severity] || a.entity.localeCompare(b.entity) || a.label.localeCompare(b.label));
  const summary = { erros: issues.filter((i) => i.severity === "erro").length, alertas: issues.filter((i) => i.severity === "alerta").length, colaboradores: emps.length };
  return { issues, summary };
}

// ───────────────────────── unificação de cargos ─────────────────────────

/**
 * Unifica o cargo `fromId` em `toId`: colaboradores, gestores, candidatos e vagas em aberto passam
 * para o cargo correto; o histórico (movimentações, vagas encerradas, tabela salarial, descritivos)
 * continua apontando para o cargo antigo, que fica inativo e marcado como unificado.
 */
export async function mergePositions(user: CurrentUser, fromId: string, toId: string, justification: string) {
  assertCan(user, "consistencia.manage");
  if (fromId === toId) throw new ValidationError("Escolha dois cargos diferentes");
  if (!justification || justification.trim().length < 5) throw new ValidationError("Justifique a unificação", { justification: ["Obrigatório"] });
  const [from, to] = await Promise.all([prisma.position.findUnique({ where: { id: fromId } }), prisma.position.findUnique({ where: { id: toId } })]);
  if (!from || !to) throw new NotFoundError("Cargo não encontrado");
  if (from.mergedIntoId) throw new ValidationError("Este cargo já foi unificado");
  if (!to.active || to.mergedIntoId) throw new ValidationError("O cargo de destino está inativo");
  const affected = await prisma.employee.findMany({ where: { positionId: fromId, status: { not: "DESLIGADO" } }, select: { id: true } });
  const counts = await prisma.$transaction(async (tx) => {
    const employees = await tx.employee.updateMany({ where: { positionId: fromId }, data: { positionId: toId } });
    const managers = await tx.manager.updateMany({ where: { positionId: fromId }, data: { positionId: toId } });
    const candidates = await tx.candidate.updateMany({ where: { desiredPositionId: fromId }, data: { desiredPositionId: toId } });
    const jobs = await tx.jobOpening.updateMany({ where: { positionId: fromId, status: { in: ["RASCUNHO", "AGUARDANDO_APROVACAO", "ABERTA", "PAUSADA"] } }, data: { positionId: toId } });
    const aliases = [...new Set([...to.aliases, from.title, ...from.aliases].filter((a) => plain(a) !== plain(to.title)))];
    await tx.position.update({ where: { id: toId }, data: { aliases } });
    await tx.position.update({ where: { id: fromId }, data: { active: false, mergedIntoId: toId } });
    return { employees: employees.count, managers: managers.count, candidates: candidates.count, jobs: jobs.count };
  });
  await recordAudit({ entityType: "Position", entityId: fromId, action: "UPDATE", actorId: user.id, actorRole: user.role, previousValue: { title: from.title, active: from.active }, newValue: { mergedInto: { id: toId, title: to.title }, ...counts }, justification });
  if (await getSetting("integracao.solides.envio_automatico")) for (const e of affected) await enqueue("COLABORADOR", e.id, user.id);
  return counts;
}

// ───────────────────────── histórico de alterações ─────────────────────────

const ACTION_LABEL: Record<string, string> = { CREATE: "Cadastro", UPDATE: "Alteração", DELETE: "Exclusão/descarte", STATUS_CHANGE: "Mudança de situação", APPROVE: "Aprovação", REJECT: "Reprovação", REOPEN: "Reabertura", PII_ACCESS: "Consulta de dado pessoal", DOCUMENT_UPLOAD: "Envio de documento", DOCUMENT_DOWNLOAD: "Download de documento", EXPORT: "Exportação" };

/** Alterações de um registro (trilha de auditoria imutável), com o que mudou campo a campo. */
export async function entityHistory(user: CurrentUser, entityType: string, entityId: string, take = 100) {
  if (!can(user, "audit.view")) return null;
  const rows = await prisma.auditLog.findMany({
    where: { AND: [{ OR: [{ entityType, entityId }, ...(entityType === "Employee" ? [{ impactedEmployeeId: entityId }] : [])] }, ...(user.role !== "ADMIN" ? [{ OR: [{ actorRole: null }, { actorRole: { not: "ADMIN" as const } }] }] : [])] },
    orderBy: { createdAt: "desc" }, take, include: { actor: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, at: r.createdAt, action: ACTION_LABEL[r.action] ?? r.action, actor: r.actor?.name ?? "Sistema", changes: diff(r.previousValue, r.newValue), justification: r.justification }));
}

const HIDE = new Set(["updatedAt", "createdAt", "id", "passwordHash", "cpfHash", "cpfEnc", "nameNormalized", "phoneNormalized"]);

export function diff(prev: unknown, next: unknown): Array<{ field: string; from: string; to: string }> {
  const p = (prev && typeof prev === "object" ? prev : {}) as Record<string, unknown>;
  const n = (next && typeof next === "object" ? next : {}) as Record<string, unknown>;
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return [...new Set([...Object.keys(p), ...Object.keys(n)])]
    .filter((k) => !HIDE.has(k) && JSON.stringify(p[k]) !== JSON.stringify(n[k]))
    .map((k) => ({ field: k, from: k in p ? show(p[k]) : "", to: k in n ? show(n[k]) : "" }))
    .slice(0, 20);
}
