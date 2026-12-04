/**
 * Portal do colaborador. O RH concede o acesso a partir do cadastro do colaborador:
 * cria-se um login de perfil COLABORADOR (CPF + senha, como todos) sem senha utilizável e um
 * convite para definir a senha (link de uso único, 72 h). O colaborador só vê os próprios dados.
 */
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/crypto";
import { hashPassword } from "@/lib/password";
import { assertCan, type CurrentUser } from "@/lib/session";
import { appUrl, enqueueNotification } from "@/modules/notifications/service";
import { employeeScopeWhere } from "@/modules/people/scope";
import { NotFoundError, ValidationError } from "@/modules/shared/errors";
import { maskedFromEnc } from "@/lib/cpf";
import { dateKey } from "@/lib/datetime";

export const INVITE_HOURS = 72;

async function scopedEmployee(actor: CurrentUser, employeeId: string) {
  const e = await prisma.employee.findFirst({ where: { id: employeeId, ...employeeScopeWhere(actor) } });
  if (!e) throw new NotFoundError("Colaborador não encontrado");
  return e;
}

async function issueInvite(user: { id: string; name: string; email: string }) {
  const token = randomToken();
  await prisma.$transaction([
    prisma.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_HOURS * 3600_000) } }),
  ]);
  const link = `${appUrl()}/redefinir-senha?token=${token}`;
  await enqueueNotification({
    recipientUserId: user.id, recipientEmail: user.email, template: "portal.convite",
    subject: "Riale Hotéis — seu acesso ao Portal do Colaborador",
    body: `Olá, ${user.name.split(" ")[0]}.\n\nO RH liberou o seu acesso ao Portal do Colaborador, onde você acompanha o seu cargo, a trilha de carreira e o seu PDI.\n\nDefina sua senha em até ${INVITE_HOURS} horas pelo link abaixo (o login é o seu CPF):\n\n${link}\n\nSe você não esperava este e-mail, avise o RH.`,
    relatedEntity: "User", relatedId: user.id,
  });
  return link;
}

/** Concede o acesso. Retorna o link do convite (exibido uma única vez ao RH, para entrega em mãos). */
export async function grantPortal(actor: CurrentUser, employeeId: string) {
  assertCan(actor, "portal.manage");
  const e = await scopedEmployee(actor, employeeId);
  if (e.status === "DESLIGADO") throw new ValidationError("Colaborador desligado");
  if (!e.cpfHash || !e.cpfEnc) throw new ValidationError("Cadastre o CPF do colaborador — é o login do portal");
  if (!e.email) throw new ValidationError("Cadastre o e-mail do colaborador — é por ele que chega o convite e a recuperação de senha");
  if (e.portalUserId) {
    const u = await prisma.user.findUnique({ where: { id: e.portalUserId } });
    if (u?.active) throw new ValidationError("O colaborador já tem acesso ao portal — use “reenviar convite”");
  }
  const existing = await prisma.user.findUnique({ where: { cpfHash: e.cpfHash } });
  let user;
  if (existing) {
    // mesma pessoa já tem login (ex.: gestor): o portal fica ligado ao login existente
    if (!existing.active && existing.role !== "COLABORADOR") throw new ValidationError("Este CPF tem um login inativo de outro perfil — reative-o em Usuários");
    user = existing.role === "COLABORADOR" ? await prisma.user.update({ where: { id: existing.id }, data: { active: true, email: e.email, name: e.fullName } }) : existing;
  } else {
    if (await prisma.user.findUnique({ where: { email: e.email } })) throw new ValidationError("Este e-mail já é usado por outro login — corrija o e-mail do colaborador");
    user = await prisma.user.create({
      data: { name: e.fullName, email: e.email, cpfHash: e.cpfHash, cpfEnc: e.cpfEnc, role: "COLABORADOR", passwordHash: await hashPassword(randomToken()), mustChangePassword: false, createdById: actor.id },
    });
  }
  await prisma.employee.update({ where: { id: e.id }, data: { portalUserId: user.id } });
  const link = user.role === "COLABORADOR" ? await issueInvite(user) : null;
  await recordAudit({ entityType: "Employee", entityId: e.id, action: "UPDATE", actorId: actor.id, actorRole: actor.role, impactedEmployeeId: e.id, newValue: { portal: "concedido", userId: user.id, role: user.role } });
  return { link, existingRole: user.role === "COLABORADOR" ? null : user.role };
}

export async function resendInvite(actor: CurrentUser, employeeId: string) {
  assertCan(actor, "portal.manage");
  const e = await scopedEmployee(actor, employeeId);
  const u = e.portalUserId ? await prisma.user.findUnique({ where: { id: e.portalUserId } }) : null;
  if (!u || !u.active || u.role !== "COLABORADOR") throw new ValidationError("O colaborador não tem acesso ativo ao portal");
  const link = await issueInvite(u);
  await recordAudit({ entityType: "Employee", entityId: e.id, action: "UPDATE", actorId: actor.id, actorRole: actor.role, impactedEmployeeId: e.id, newValue: { portal: "convite reenviado" } });
  return link;
}

/** Revoga (ou encerra no desligamento). Login exclusivo do portal é desativado; login de outro perfil só é desligado do portal. */
export async function revokePortal(actor: CurrentUser | null, employeeId: string, reason: string) {
  if (actor) assertCan(actor, "portal.manage");
  const e = actor ? await scopedEmployee(actor, employeeId) : await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e?.portalUserId) return false;
  const u = await prisma.user.findUnique({ where: { id: e.portalUserId } });
  await prisma.$transaction(async (tx) => {
    if (u?.role === "COLABORADOR") {
      await tx.user.update({ where: { id: u.id }, data: { active: false } });
      await tx.passwordResetToken.updateMany({ where: { userId: u.id, usedAt: null }, data: { usedAt: new Date() } });
    }
    await tx.employee.update({ where: { id: e.id }, data: { portalUserId: null } });
  });
  await recordAudit({ entityType: "Employee", entityId: e.id, action: "UPDATE", actorId: actor?.id ?? null, actorRole: actor?.role ?? null, impactedEmployeeId: e.id, newValue: { portal: "revogado" }, justification: reason });
  return true;
}

export async function portalStatus(employeeId: string) {
  const e = await prisma.employee.findUnique({ where: { id: employeeId }, select: { portalUserId: true } });
  if (!e?.portalUserId) return { active: false as const };
  const u = await prisma.user.findUnique({ where: { id: e.portalUserId }, select: { active: true, role: true, lastLoginAt: true, passwordResetTokens: { where: { usedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } } } });
  return { active: !!u?.active, role: u?.role ?? null, lastLoginAt: u?.lastLoginAt ?? null, invitePending: (u?.passwordResetTokens.length ?? 0) > 0 };
}

/** Colaborador do usuário logado (portal). */
export async function myEmployee(user: CurrentUser) {
  const e = await prisma.employee.findFirst({
    where: { portalUserId: user.id, status: { not: "DESLIGADO" } },
    include: { department: { include: { unit: true } }, position: true, manager: { select: { name: true, email: true } }, milestones: { orderBy: { dueDate: "asc" }, select: { id: true, days: true, dueDate: true, status: true } } },
  });
  if (!e) return null;
  await recordAudit({ entityType: "Employee", entityId: e.id, action: "PII_ACCESS", actorId: user.id, actorRole: user.role, impactedEmployeeId: e.id, newValue: { portal: "consulta própria" } });
  return {
    id: e.id, name: e.fullName, internalId: e.internalId, cpf: maskedFromEnc(e.cpfEnc), email: e.email, phone: e.phone,
    position: e.position.title, department: e.department.name, unit: e.department.unit.name, manager: e.manager?.name ?? null,
    admission: dateKey(e.admissionDate), contractType: e.contractType, status: e.status,
    milestones: e.milestones.map((m) => ({ days: m.days, due: dateKey(m.dueDate), status: m.status })),
  };
}
