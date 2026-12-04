import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { fmtDate, fmtDateTime } from "@/lib/datetime";
import { listCareerPlans } from "@/modules/career/plan-import/service";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, Empty, PageHeader, TableWrap } from "@/components/ui";
import { uploadCareerPlanAction } from "./actions";

export const metadata = { title: "Importar Plano de Carreira" };

const STATUS: Record<string, { l: string; t: "gold" | "green" | "gray" }> = {
  CARREGADO: { l: "Em revisão", t: "gold" }, APLICADO: { l: "Aplicado", t: "green" }, DESCARTADO: { l: "Descartado", t: "gray" },
};

export default async function CareerPlansPage() {
  const user = await requirePermission("carreira.planos");
  const plans = await listCareerPlans(user);
  return (
    <>
      <PageHeader title="Importar Plano de Carreira" breadcrumb={{ href: "/carreira", label: "Trilhas de carreira" }}
        subtitle="Bandas, faixas salariais por unidade e trilhas por área, lidas dos exemplares do plano. Nada muda em cargos, tabela salarial ou trilhas antes da aplicação pelo Admin — e nenhum salário de colaborador é alterado." />
      <div className="grid gap-6 xl:grid-cols-[420px_minmax(0,1fr)]">
        <Card title="1. Envie os exemplares">
          <ActionForm action={uploadCareerPlanAction} className="space-y-4">
            <input type="file" name="files" multiple accept=".zip,.html,.htm" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-riale-800 file:px-4 file:py-2 file:text-sm file:text-white hover:file:bg-riale-700" />
            <Submit className="btn-gold w-full" pendingText="Lendo os planos…">Carregar e analisar</Submit>
          </ActionForm>
          <ol className="mt-6 space-y-2 border-t border-stone-100 pt-4 text-sm text-stone-600">
            <li><strong className="text-riale-900">Arquivo:</strong> o .zip com as pastas das unidades (Plano_Carreira_&lt;Unidade&gt;_&lt;Área&gt;.html) ou os .html avulsos. Os .docx são ignorados — o texto é o mesmo do .html.</li>
            <li><strong className="text-riale-900">Leitura:</strong> categoria e faixas de cada unidade (seção 4), trilha de cada área (seção 7) e a situação dos degraus em cada unidade.</li>
            <li><strong className="text-riale-900">Conferência:</strong> divergências entre exemplares e requisitos impossíveis de cumprir (tempo exigido numa banda que não existe) são apontados.</li>
            <li><strong className="text-riale-900">Aderência:</strong> salário-base vigente de cada colaborador × faixa do cargo na unidade, com o custo para levar ao piso.</li>
            <li><strong className="text-riale-900">Aplicação (Admin):</strong> com data de vigência — nível e família dos cargos, faixas da tabela salarial e trilhas em rascunho para revisão.</li>
          </ol>
        </Card>
        <Card title="Importações">
          {plans.length === 0 ? <Empty>Nenhum plano importado ainda.</Empty> : (
            <TableWrap>
              <table className="table">
                <thead><tr><th>Arquivo</th><th>Vigência</th><th>Status</th></tr></thead>
                <tbody>
                  {plans.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/carreira/planos/${p.id}`} className="font-medium text-riale-900 hover:underline">{p.fileName}</Link><p className="text-xs text-stone-400">{fmtDateTime(p.createdAt)}</p></td>
                      <td className="text-sm">{p.effectiveFrom ? fmtDate(p.effectiveFrom) : "—"}</td>
                      <td><Badge tone={STATUS[p.status]?.t ?? "gray"}>{STATUS[p.status]?.l ?? p.status}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      </div>
    </>
  );
}
