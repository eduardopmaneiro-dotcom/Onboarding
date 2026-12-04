import { requireUser } from "@/lib/session";
import { myEmployee } from "@/modules/portal/service";
import { portalView } from "@/modules/career/people";
import { PortalContent } from "@/components/portal-content";
import { Badge, Card, PageHeader } from "@/components/ui";

const fmt = (k: string) => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
const CONTRACT: Record<string, string> = { CLT: "CLT", PJ: "PJ", ESTAGIO: "Estágio", TEMPORARIO: "Temporário", APRENDIZ: "Aprendiz" };
const MS: Record<string, string> = { PENDENTE: "a acontecer", REALIZADO: "avaliação realizada", ENCERRADO_DESLIGAMENTO: "encerrada" };

export default async function PortalHome() {
  const user = await requireUser();
  const me = await myEmployee(user);
  if (!me) {
    return (
      <Card title="Portal do colaborador">
        <p className="text-sm text-stone-600">Seu login não está ligado a um cadastro de colaborador ativo. Procure o RH da sua unidade.</p>
      </Card>
    );
  }
  const v = await portalView(me.id);
  return (
    <>
      <PageHeader title={`Olá, ${me.name.split(" ")[0]}`} subtitle="Seu cargo, sua trilha de carreira e seu desenvolvimento." />
      <Card title="Meus dados" className="mb-6">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-xs text-stone-500">Nome</dt><dd>{me.name}</dd></div>
          <div><dt className="text-xs text-stone-500">Matrícula</dt><dd>{me.internalId ?? "—"}</dd></div>
          <div><dt className="text-xs text-stone-500">CPF</dt><dd>{me.cpf}</dd></div>
          <div><dt className="text-xs text-stone-500">Cargo</dt><dd>{me.position}</dd></div>
          <div><dt className="text-xs text-stone-500">Departamento</dt><dd>{me.department} · {me.unit}</dd></div>
          <div><dt className="text-xs text-stone-500">Gestor</dt><dd>{me.manager ?? "—"}</dd></div>
          <div><dt className="text-xs text-stone-500">Admissão</dt><dd>{fmt(me.admission)} · {CONTRACT[me.contractType] ?? me.contractType}</dd></div>
          <div><dt className="text-xs text-stone-500">E-mail</dt><dd>{me.email ?? "—"}</dd></div>
        </dl>
        {me.milestones.length > 0 && (
          <p className="mt-4 text-sm text-stone-600">Período de experiência: {me.milestones.map((m) => <Badge key={m.days} tone={m.status === "PENDENTE" ? "gold" : "green"}>{m.days} dias · {fmt(m.due)} · {MS[m.status] ?? m.status}</Badge>)}</p>
        )}
        <p className="mt-4 text-xs text-stone-400">Algum dado errado? Fale com o RH — a correção é feita por ele, com registro. Seus dados são tratados conforme a LGPD.</p>
      </Card>
      <PortalContent v={v} />
    </>
  );
}
