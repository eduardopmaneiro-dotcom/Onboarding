import { requirePermission } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { employeeScopeWhere } from "@/modules/people/scope";
import { portalView } from "@/modules/career/people";
import { PageHeader } from "@/components/ui";
import { PortalContent } from "@/components/portal-content";

export const metadata = { title: "Portal do colaborador (prévia)" };
export const dynamic = "force-dynamic";

/** Prévia, para o RH, do que o colaborador verá no portal . */
export default async function PortalPreview({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("carreira.view");
  const { id } = await params;
  await prisma.employee.findFirstOrThrow({ where: { id, ...employeeScopeWhere(user) }, select: { id: true } });
  const v = await portalView(id);
  return (
    <>
      <PageHeader title={`Olá, ${v.employee.name.split(" ")[0]}`} subtitle="Prévia do Portal do Colaborador — é exatamente o que o colaborador vê no portal." breadcrumb={{ href: `/carreira/colaborador/${id}`, label: "Carreira do colaborador" }} />
      <PortalContent v={v} />
      <p className="mt-4 text-xs text-stone-400">Política atual de exibição de faixa: {v.policy === "NAO_EXIBIR" ? "não exibir" : v.policy === "REFERENCIA" ? "só referência" : "faixa completa"} (Carreira › Política). Nenhum salário individual aparece no portal.</p>
    </>
  );
}
