/** Revisão periódica de acessos (quem pode ver dado pessoal, salário e documentos). */
import { prisma } from "@/lib/prisma";
import { assertCan, type CurrentUser } from "@/lib/session";
import { PERMISSION_CATALOG, type PermissionCode } from "@/lib/permissions";

export const SENSITIVE: PermissionCode[] = ["pii.reveal", "documents.read", "admissoes.documentos", "colaboradores.salario", "remuneracao.view", "recrutamento.salarios", "dados.importar", "integracoes.manage", "lgpd.manage", "audit.view", "permissions.manage"];

export async function accessReview(user: CurrentUser) {
  assertCan(user, "lgpd.manage");
  const now = Date.now();
  const [grants, users] = await Promise.all([
    prisma.rolePermission.findMany({ where: { permission: { code: { in: SENSITIVE } } }, select: { role: true, permission: { select: { code: true } } } }),
    prisma.user.findMany({ where: { active: true }, select: { id: true, name: true, role: true, lastLoginAt: true, createdAt: true, unit: { select: { name: true } }, manager: { select: { active: true } } }, orderBy: [{ role: "asc" }, { name: "asc" }] }),
  ]);
  const byRole = new Map<string, string[]>();
  for (const g of grants) byRole.set(g.role, [...(byRole.get(g.role) ?? []), g.permission.code]);
  const portalLinks = await prisma.employee.findMany({ where: { portalUserId: { in: users.map((u) => u.id) } }, select: { portalUserId: true, status: true } });
  const portalStatus = new Map(portalLinks.map((e) => [e.portalUserId!, e.status]));
  const rows = users.map((u) => {
    const flags: string[] = [];
    const last = u.lastLoginAt?.getTime() ?? null;
    if (!last && now - u.createdAt.getTime() > 30 * 86400_000) flags.push("nunca acessou (criado há mais de 30 dias)");
    if (last && now - last > 90 * 86400_000) flags.push("sem acesso há mais de 90 dias");
    if (u.role === "GESTOR" && u.manager && !u.manager.active) flags.push("cadastro de gestor inativo");
    if (u.role === "COLABORADOR" && portalStatus.get(u.id) === "DESLIGADO") flags.push("colaborador desligado com login ativo");
    if (u.role === "COLABORADOR" && !portalStatus.has(u.id)) flags.push("login de colaborador sem cadastro ligado");
    return { ...u, sensitive: (byRole.get(u.role) ?? []).length, flags };
  });
  const matrix = (["ADMIN", "RH", "GESTOR", "COLABORADOR"] as const).map((role) => ({ role, perms: (byRole.get(role) ?? []).map((c) => ({ code: c, description: PERMISSION_CATALOG[c as PermissionCode]?.description ?? c })) }));
  return { rows, matrix, admins: users.filter((u) => u.role === "ADMIN").length };
}
