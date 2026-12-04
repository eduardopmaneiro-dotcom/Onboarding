import { redirect } from "next/navigation";
import { signOut } from "@/lib/auth";
import { requireUser } from "@/lib/session";
import { NAVIGATION, NAV_GROUP_LABEL } from "@/lib/navigation";
import { can } from "@/lib/session";
import { pendingResults, pendingReviewCount } from "@/modules/recruitment/workflow";
import { ROLE_LABEL } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { admissionScopeWhere } from "@/modules/people/scope";
import { countMilestonesNeedingAction } from "@/modules/people/service";
import { recordAudit } from "@/lib/audit";
import { Sidebar } from "@/components/sidebar";
import { AutoDispatch } from "@/components/auto-dispatch";
import { runTick } from "@/modules/email/digests";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (user.mustChangePassword) redirect("/trocar-senha");
  if (user.role === "COLABORADOR") redirect("/portal");

  const unit = user.unitId ? await prisma.unit.findUnique({ where: { id: user.unitId }, select: { name: true } }) : null;
  const [reviews, results, comms, admissoes, experiencia] = await Promise.all([
    pendingReviewCount(user),
    pendingResults(user).then((r) => r.length),
    can(user, "comunicacoes.view")
      ? Promise.all([prisma.managerDigest.count({ where: { status: { in: ["AGUARDANDO_REVISAO", "SEM_DESTINATARIO"] } } }), prisma.notification.count({ where: { channel: "EMAIL", status: "FALHOU" } })]).then(([a, b]) => a + b)
      : Promise.resolve(0),
    can(user, "admissoes.view")
      ? Promise.all([prisma.admission.count({ where: { ...admissionScopeWhere(user), status: "EM_ANDAMENTO" } }), prisma.application.count({ where: { status: "APROVADO", admissions: { none: { status: { not: "CANCELADA" } } }, jobOpening: user.role === "RH" && user.unitId ? { department: { unitId: user.unitId } } : {} } })]).then(([a, b]) => a + b)
      : Promise.resolve(0),
    countMilestonesNeedingAction(user),
  ]);
  const badges = { aprovacoes: reviews, resultados: results, comunicacoes: comms, admissoes, experiencia };
  const items = NAVIGATION.filter((n) => user.permissions.has(n.permission)).map(({ href, label, icon, ready, group, badge }) => ({
    href, label, icon, ready, group, groupLabel: NAV_GROUP_LABEL[group], badge: badge ? badges[badge] : undefined,
  }));
  const quickActions = can(user, "recrutamento.manage")
    ? [{ href: "/candidatos/novo", label: "+ Candidato" }, { href: "/entrevistas/agendar", label: "+ Entrevista" }]
    : [];

  async function tick() {
    "use server";
    await runTick().catch((e) => console.error("tick", e));
  }

  async function logout() {
    "use server";
    await recordAudit({ entityType: "User", entityId: user.id, action: "LOGOUT", actorId: user.id, actorRole: user.role });
    await signOut({ redirectTo: "/login" });
  }

  return (
    <div className="min-h-screen lg:flex">
      {can(user, "comunicacoes.manage") && <AutoDispatch tick={tick} />}
      <Sidebar items={items} quickActions={quickActions} logout={logout} user={{ name: user.name, roleLabel: ROLE_LABEL[user.role], scope: unit?.name ?? "Todas as unidades" }} />
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8"><div className="mx-auto max-w-[1400px]">{children}</div></main>
    </div>
  );
}
